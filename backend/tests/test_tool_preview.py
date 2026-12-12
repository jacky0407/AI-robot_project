"""
單元測試：建立機器人時以測試學生身分即時預覽（api/preview.py，#92）

  - 只限教師端；學生 403
  - 用還沒儲存的設定評分：評分規準、量表、門檻都照 request 的
  - 什麼都不寫進資料庫（作答、評分、提示、聊天訊息），不扣次數
  - 前一次預覽的結果帶回來，模擬第幾次作答、已用幾則提示、上次分數
  - 沒有評分規準 → 只給文字回饋；個資 → 400；評分失敗 → error 事件，仍有 preview_done
  - AI 用量記成 access_mode = preview
  - 對話預覽：用還沒儲存的系統指令回覆，對話由前端帶回

全部 Mock：不呼叫 Gemini，資料庫用記憶體版。
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import main
from api import practice, preview
from core.ai.agents.tutor_agent import StudentContext
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB
from tests.test_practice_api import parse_sse

TEACHER = CurrentUser(id="teacher-1", role="assistant")
TOOL_ID = "a0000000-0000-4000-8000-000000000001"

TOOL = {
    "title": "觀察紀錄教練",
    "system_prompt": "你是評分助理",
    "rubric_criteria": [{"dimension": "客觀描述", "max_score": 50, "description": "寫出看得到的行為"},
                        {"dimension": "情境", "max_score": 50, "description": "交代情境"}],
    "scale_type": "4_point",
    "teaching_strategy": {"hints": [{"level": 1, "mode": "prompt", "content": "引導注意情境"}]},
    "error_taxonomy": [{"code": "diagnosis_only", "label": "僅列診斷"}],
}

SCORES = [{"dimension": "客觀描述", "score": 1, "max_score": 4, "reason": "只寫診斷"}]


@pytest.fixture(autouse=True)
def as_teacher():
    main.app.dependency_overrides[get_current_user] = lambda: TEACHER
    yield
    main.app.dependency_overrides.pop(get_current_user, None)


def scored(percent=50, passed=False, seen=None):
    async def stream(**kwargs):
        if seen is not None:
            seen.update(kwargs)
        yield {"type": "tutor_decision", "data": {"action": "evaluate"}}
        yield {"type": "score_complete", "data": {
            "total_score": percent, "passed": passed, "overall_feedback": "再具體一點", "dimension_scores": SCORES}}
    return stream


def submit(db, body, *, stream=None, detect=None, feedback=None):
    client = TestClient(main.app, raise_server_exceptions=False)
    with patch.object(preview, "get_supabase", return_value=db), \
         patch.object(practice.tutor_agent, "process_stream", stream or scored()), \
         patch.object(practice.error_detector, "detect", detect or AsyncMock(return_value=[])), \
         patch.object(practice.feedback_agent, "feedback", feedback or AsyncMock(return_value="寫得不錯")):
        return client.post("/api/teacher/tools/preview", json=body)


def body(**extra):
    return {"tool": TOOL, "content": "小明有自閉症。", **extra}


class TestPreviewSubmit:

    def test_student_cannot_preview(self):
        main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id="s", role="student")
        assert submit(InMemoryDB(), body()).status_code == 403

    def test_scores_with_unsaved_settings_and_writes_nothing(self):
        db = InMemoryDB()
        seen = {}
        detect = AsyncMock(return_value=[{"code": "diagnosis_only", "label": "僅列診斷"}])
        res = submit(db, body(pass_score=60), stream=scored(seen=seen), detect=detect)

        assert res.status_code == 200 and res.headers["content-type"].startswith("text/event-stream")
        events = parse_sse(res.text)
        names = [e for e, _ in events]
        assert names == ["score_start", "tutor_decision", "score_complete", "errors_detected", "pass_status",
                         "preview_done"]
        start = events[0][1]
        assert start["preview"] is True and start["attempt_number"] == 1 and start["scoring"] is True
        assert dict(events)["pass_status"]["status"] == "revision_required"
        assert dict(events)["preview_done"]["record"] == {"total_score": 50, "dimension_scores": SCORES,
                                                          "hint_level": None}

        # 用的是 request 裡還沒儲存的規準與門檻
        rubric = seen["rubric"]
        assert [d["name"] for d in rubric["dimensions"]] == ["客觀描述", "情境"]
        assert seen["teaching_strategy"] == TOOL["teaching_strategy"]
        assert seen["system_prompt"] == "你是評分助理"
        assert seen["student_context"].pass_threshold == 60
        assert detect.await_args.args[1] == TOOL["error_taxonomy"]

        assert db.calls == []          # 沒有讀寫任何資料表：不留作答、不扣次數

    def test_history_simulates_later_attempts(self):
        seen = {}
        history = [
            {"total_score": 40, "dimension_scores": SCORES},
            {"hint_level": 1},
        ]
        submit(InMemoryDB(), body(history=history, request_hint=True), stream=scored(seen=seen))
        ctx: StudentContext = seen["student_context"]
        assert ctx.attempt_number == 3
        assert ctx.hints_used_count == 1
        assert ctx.last_score_percent is None          # 上一次只拿到提示、沒評分（和正式作答一樣）
        assert ctx.last_dimension_scores == SCORES      # 最弱構面取最近一次有評分的
        assert ctx.evaluated_attempts == 1
        assert ctx.requested_hint is True

    def test_hint_level_goes_into_record(self):
        async def hint_stream(**kwargs):
            yield {"type": "tutor_decision", "data": {"action": "give_hint"}}
            yield {"type": "hint", "data": {"level": 1, "content": "想想情境", "source": "teacher"}}

        events = parse_sse(submit(InMemoryDB(), body(), stream=hint_stream).text)
        assert dict(events)["preview_done"]["record"]["hint_level"] == 1
        assert dict(events)["pass_status"]["status"] == "revision_required"

    def test_no_rubric_gives_feedback_only(self):
        feedback = AsyncMock(return_value="觀察得很仔細")
        events = parse_sse(submit(InMemoryDB(), body(tool={**TOOL, "rubric_criteria": []}), feedback=feedback).text)
        assert [e for e, _ in events] == ["score_start", "feedback_complete", "pass_status", "preview_done"]
        assert events[0][1]["scoring"] is False and events[0][1]["pass_mode"] == "complete"
        assert dict(events)["feedback_complete"]["feedback"] == "觀察得很仔細"
        assert dict(events)["pass_status"]["passed"] is True

    def test_blank_system_prompt_uses_default(self):
        seen = {}
        submit(InMemoryDB(), body(tool={**TOOL, "system_prompt": "  "}), stream=scored(seen=seen))
        assert seen["system_prompt"] == preview.DEFAULT_SYSTEM_PROMPT

    def test_teacher_review_mode(self):
        events = parse_sse(submit(InMemoryDB(), body(pass_mode="teacher_review"), stream=scored(90, True)).text)
        status = dict(events)["pass_status"]
        assert status["status"] == "submitted" and status["awaiting_teacher"] is True

    def test_pii_is_rejected_before_ai(self):
        stream = AsyncMock()
        res = submit(InMemoryDB(), body(content="家長電話 0912-345-678"), stream=stream)
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"

    def test_duplicate_dimensions_are_422(self):
        tool = {**TOOL, "rubric_criteria": [{"dimension": "情境", "max_score": 1}, {"dimension": "情境", "max_score": 1}]}
        assert submit(InMemoryDB(), body(tool=tool)).status_code == 422

    def test_ai_failure_sends_error_and_still_finishes(self):
        async def boom(**kwargs):
            raise RuntimeError("Gemini 掛了")
            yield  # noqa: unreachable — 讓它是 async generator

        events = parse_sse(submit(InMemoryDB(), body(), stream=boom).text)
        assert [e for e, _ in events] == ["score_start", "error", "preview_done"]

    def test_usage_is_recorded_as_preview(self):
        captured = {}

        async def stream(**kwargs):
            from core.ai_usage import _ctx
            captured["ctx"] = _ctx.get()
            yield {"type": "tutor_decision", "data": {"action": "evaluate"}}

        submit(InMemoryDB(), body(tool={**TOOL, "tool_id": TOOL_ID}), stream=stream)
        ctx = captured["ctx"]
        assert ctx.access_mode == "preview" and ctx.user_id == "teacher-1" and ctx.tool_id == TOOL_ID
        assert ctx.course_id is None       # 不算進任何課程的月預算


class TestPreviewChat:

    def call(self, db, payload, reply=None):
        client = TestClient(main.app, raise_server_exceptions=False)
        reply = reply or AsyncMock(return_value="你觀察到小明在做什麼呢？")
        with patch.object(preview, "get_supabase", return_value=db), \
             patch.object(preview.chat_bot_agent, "reply", reply):
            return client.post("/api/teacher/tools/preview/chat", json=payload), reply

    def test_replies_with_unsaved_prompt(self):
        db = InMemoryDB()
        payload = {
            "tool": {**TOOL, "role_instruction": "只用問句"},
            "message": "我不知道怎麼開始",
            "history": [{"role": "student", "content": "你好"}, {"role": "bot", "content": "你好，我是教練"}],
        }
        res, reply = self.call(db, payload)
        assert res.status_code == 200
        assert res.json()["data"] == {"reply": "你觀察到小明在做什麼呢？", "bot_name": "觀察紀錄教練"}

        bot, others, history, message = reply.await_args.args[:4]
        assert bot.system_prompt == "你是評分助理" and bot.role_instruction == "只用問句"
        assert [b.name for b in others] == ["觀察紀錄教練"]
        assert [(t.role, t.content, t.bot_name) for t in history] == [
            ("student", "你好", None), ("bot", "你好，我是教練", "觀察紀錄教練")]
        assert message == "我不知道怎麼開始"
        assert db.calls == []

    def test_untitled_bot_has_a_name(self):
        res, _ = self.call(InMemoryDB(), {"tool": {**TOOL, "title": ""}, "message": "嗨"})
        assert res.json()["data"]["bot_name"] == "測試機器人"

    def test_pii_is_rejected(self):
        res, reply = self.call(InMemoryDB(), {"tool": TOOL, "message": "我的信箱是 mom@example.com"})
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"
        assert reply.await_count == 0

    def test_ai_failure_is_502(self):
        res, _ = self.call(InMemoryDB(), {"tool": TOOL, "message": "嗨"}, reply=AsyncMock(side_effect=RuntimeError("掛了")))
        assert res.status_code == 502 and res.json()["detail"]["code"] == "PREVIEW_FAILED"

    def test_student_cannot_preview_chat(self):
        main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id="s", role="student")
        res, _ = self.call(InMemoryDB(), {"tool": TOOL, "message": "嗨"})
        assert res.status_code == 403
