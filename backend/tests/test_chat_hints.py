"""
聊天室的分層提示（方案 C，2026-12-01）：api/chat.py

  - 送出評分沒過 → 下一層若是「自動給」就附在評分結果後面；「學生要了才給」的要學生自己按
  - 分數很低且這個階段沒過 3 次以上 → 建議找老師，不給提示
  - 學生按「我需要提示」→ 給下一層；要先送出評分一次；給完就沒有；不扣每日次數
  - 老師沒寫提示時由 AI 產生，最多 MAX_GENERATED_HINTS 層
  - 每則提示寫進 prompt_logs，也存成一則聊天訊息

全部 Mock：評分與提示產生都不呼叫 Gemini，資料庫用記憶體版。
"""

from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import main
from api import chat, practice
from core.ai.hint_engine import Hint
from core.chat_room import public_message
from tests.test_chat_api import MOD, SESSION, STEP, make_db, parse_sse
from tests.test_chat_api import student  # noqa: F401 — autouse fixture：學生、權限與次數都 Mock

HINTS = {"personalize": False, "hints": [
    {"level": 1, "trigger": "score_below_threshold", "content": "想想家長說的「不太願意」，能不能換成看得到的行為？"},
    {"level": 2, "trigger": "student_request", "content": "可以用「誰、在什麼情境、做了什麼、多常發生」來寫。"},
]}


def hint_db(strategy=HINTS, *, attempts=(), pass_mode="score"):
    db = make_db(pass_mode=pass_mode, messages=[
        {"id": "m1", "user_id": "student-1", "module_id": MOD, "step_id": STEP, "role": "student",
         "content": "小明早上不太願意自己吃飯", "created_at": "2026-12-01T10:00:00Z"}])
    db.tables["module_steps"][0]["ai_tools"]["teaching_strategy"] = strategy
    db.tables["step_attempts"] = [dict(a) for a in attempts]
    db.tables["prompt_logs"] = []
    return db


def score(percent, passed):
    async def stream(*a, **k):
        yield {"type": "score_complete", "data": {
            "total_score": percent, "percentage": percent, "passed": passed, "overall_feedback": "再具體一點",
            "dimension_scores": [{"dimension": "提問品質", "score": 1, "max_score": 4, "reason": "太籠統"}]}}
    return stream


def evaluate(db, percent=62, passed=False):
    client = TestClient(main.app)
    with patch.object(chat, "get_supabase", return_value=db), \
         patch.object(chat.practice.tutor_agent._evaluator, "evaluate_stream", score(percent, passed)), \
         patch.object(chat, "extract_and_save", AsyncMock(return_value=None)):
        res = client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/messages", json={"evaluate": True})
    return parse_sse(res.text)


def ask(db):
    client = TestClient(main.app)
    with patch.object(chat, "get_supabase", return_value=db), \
         patch.object(chat, "check_budget", lambda *a, **k: None):
        return client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/hint")


def failed_attempt(n, content="之前的對話"):
    return {"id": f"old-{n}", "user_id": "student-1", "module_id": MOD, "step_id": STEP, "attempt_number": n,
            "status": "revision_required", "user_input_content": content,
            "ai_evaluations": [{"dimension_scores": [{"dimension": "提問品質", "score": 1, "max_score": 4}]}]}


# ── 送出評分沒過時 ───────────────────────────────────────────────────────────


class TestAutoHintAfterEvaluation:

    def test_failed_evaluation_gets_first_auto_hint(self):
        db = hint_db()
        events = evaluate(db)
        assert [d["level"] for e, d in events if e == "hint"] == [1]
        log = db.rows("prompt_logs")[0]
        assert log["hint_level"] == 1 and log["hint_trigger"] == "score_below_threshold" and log["hint_source"] == "teacher"
        attempt = db.rows("step_attempts")[0]
        assert log["attempt_id"] == attempt["id"] and attempt["tutor_action"] == "give_hint"
        last = db.rows("chat_messages")[-1]
        assert last["routing"]["by"] == "hint" and "第 1 層" in last["content"]

    def test_student_request_level_waits_for_the_button(self):
        db = hint_db({"personalize": False, "hints": [HINTS["hints"][1]]})
        events = evaluate(db)
        assert not [d for e, d in events if e == "hint"] and db.rows("prompt_logs") == []
        status = [d for e, d in events if e == "hint_status"][-1]
        assert status["available"] is True and status["used"] == 0 and status["total"] == 1

    def test_passing_gets_no_hint(self):
        db = hint_db()
        events = evaluate(db, percent=90, passed=True)
        assert not [e for e, _ in events if e in ("hint", "escalate")] and db.rows("prompt_logs") == []

    def test_teacher_review_step_gets_no_auto_hint(self):
        db = hint_db(pass_mode="teacher_review")
        events = evaluate(db)
        assert not [e for e, _ in events if e == "hint"]

    def test_repeated_low_scores_suggest_teacher_instead(self):
        db = hint_db(attempts=[failed_attempt(1), failed_attempt(2)])
        events = evaluate(db, percent=40)
        assert [e for e, _ in events if e == "escalate"] and not [e for e, _ in events if e == "hint"]
        assert db.rows("prompt_logs") == []
        assert db.rows("chat_messages")[-1]["routing"]["by"] == "escalate"
        assert [a for a in db.rows("step_attempts") if a["attempt_number"] == 3][0]["tutor_action"] == "escalate"

    def test_low_score_before_three_fails_still_gets_hint(self):
        db = hint_db(attempts=[failed_attempt(1)])
        events = evaluate(db, percent=40)
        assert [d["level"] for e, d in events if e == "hint"] == [1]


# ── 學生按「我需要提示」 ─────────────────────────────────────────────────────


class TestRequestHint:

    def test_needs_an_evaluation_first(self):
        res = ask(hint_db())
        assert res.status_code == 400 and res.json()["detail"]["code"] == "NO_ATTEMPT_YET"

    def test_gives_next_level_without_charging(self, student):
        db = hint_db(attempts=[failed_attempt(1)])
        db.tables["prompt_logs"] = [{"id": "p1", "attempt_id": "old-1", "hint_level": 1}]
        res = ask(db)
        assert res.status_code == 200
        data = res.json()["data"]
        assert data["hint"]["level"] == 2 and data["hint"]["trigger"] == "student_request"
        assert data["message"]["hint"] == {"level": 2, "trigger": "student_request", "source": "teacher"}
        assert db.rows("prompt_logs")[-1]["attempt_id"] == "old-1"
        assert student == []  # 不扣每日次數
        assert data["status"]["available"] is False  # 兩層都給完了

    def test_button_can_take_auto_level_early(self):
        res = ask(hint_db(attempts=[failed_attempt(1)]))
        assert res.json()["data"]["hint"]["level"] == 1

    def test_no_more_hints_when_used_up(self):
        db = hint_db(attempts=[failed_attempt(1)])
        db.tables["prompt_logs"] = [{"id": "p1", "attempt_id": "old-1"}, {"id": "p2", "attempt_id": "old-1"}]
        data = ask(db).json()["data"]
        assert data["hint"] is None and "給完" in data["message"]

    def test_generated_hint_when_teacher_wrote_none(self):
        db = hint_db({}, attempts=[failed_attempt(1, "我問了作息")])
        generated = Hint(level=1, content="你有問到孩子能自己做到的事嗎？", trigger="student_request", source="generated",
                         dimension="提問品質")
        with patch.object(practice.hint_engine, "next_hint", AsyncMock(return_value=generated)) as engine:
            data = ask(db).json()["data"]
        assert data["hint"]["source"] == "generated"
        kwargs = engine.await_args.kwargs
        assert kwargs["requested_by_student"] is True and kwargs["student_answer"] == "我問了作息"
        assert kwargs["dimension_scores"][0]["dimension"] == "提問品質"

    def test_generated_hints_are_capped(self):
        db = hint_db({}, attempts=[failed_attempt(1)])
        db.tables["prompt_logs"] = [{"id": f"p{i}", "attempt_id": "old-1"} for i in range(chat.MAX_GENERATED_HINTS)]
        with patch.object(practice.hint_engine, "next_hint", AsyncMock()) as engine:
            data = ask(db).json()["data"]
        assert data["hint"] is None and engine.await_count == 0


# ── 聊天室顯示 ───────────────────────────────────────────────────────────────


class TestDisplay:

    def test_module_room_reports_hint_status(self):
        db = hint_db()
        db.tables["learning_modules"][0]["is_published"] = True
        client = TestClient(main.app)
        with patch.object(chat, "get_supabase", return_value=db):
            room = client.get(f"/api/chat/modules/{MOD}").json()["data"]["room"]
        assert room["hints"] == {"available": False, "used": 0, "total": 2, "needs_attempt": True}

    def test_public_message_marks_hint(self):
        msg = public_message({"role": "bot", "content": "💡", "routing": {
            "by": "hint", "hint_level": 2, "hint_trigger": "student_request", "hint_source": "teacher"}})
        assert msg["hint"] == {"level": 2, "trigger": "student_request", "source": "teacher"}
        assert public_message({"role": "bot", "content": "好", "routing": {"by": "router"}})["hint"] is None
