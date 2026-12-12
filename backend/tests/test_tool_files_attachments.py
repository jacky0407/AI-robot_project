"""
#112 機器人的參考檔、學生在聊天室附檔（不保存原始檔的部分，migration 031）

  core/materials.py：參考檔掛在機器人（tool_id）、只搜這支機器人的參考檔
  api/materials.py：/api/teacher/tools/{tool_id}/materials（建立者或教授才能改）
  api/chat.py：附檔傳訊息、機器人回覆與評分時讀參考檔與附檔內容
  api/export.py：聊天訊息多附檔名稱與字數

全部 Mock：向量與 LLM 換成假的，資料庫用記憶體版。
"""

import io
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import main
from api import chat, export
from api import materials as materials_api
from core import files, materials
from core.ai.agents.chat_agents import ATTACHMENT_MESSAGE_CHARS, MESSAGE_CHARS
from core.auth import CurrentUser, get_current_user
from core.chat_room import public_message, to_turns, transcript_for_evaluation
from tests.inmemory_db import InMemoryDB
from tests.test_chat_api import BOT_A, EVAL_TOOL, MOD, SESSION, STEP, make_db, parse_sse
from tests.test_chat_api import student  # noqa: F401 — autouse fixture：學生、權限與次數都 Mock

CREATOR = CurrentUser(id="t-1", role="assistant")
OTHER = CurrentUser(id="t-2", role="assistant")
PROF = CurrentUser(id="prof-1", role="owner")
STUDENT = CurrentUser(id="student-1", role="student")
TOOL = "a0000000-0000-4000-8000-0000000000f1"

NOTES = "家長晤談先問作息，再問孩子能自己做到的事。\n\n記錄時寫具體行為與頻率。"


def fake_vectors(texts, **kwargs):
    return [[0.1] * 768 for _ in texts]


def chunk_hits(title="晤談指引", content="先問作息，再問孩子能自己做到的事。", similarity=0.8):
    return lambda db, **p: [{"title": title, "chunk_index": 1, "content": content, "similarity": similarity}]


# ── 參考檔：資料層 ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
class TestToolMaterialsCore:

    async def test_tool_material_is_stored_under_tool(self):
        db = InMemoryDB(course_materials=[], material_chunks=[])
        with patch.object(materials, "embed_texts", AsyncMock(side_effect=fake_vectors)):
            m = await materials.add_material(db, tool_id=TOOL, title="晤談指引", text=NOTES, created_by="t-1")
        assert m["tool_id"] == TOOL and "course_id" not in m
        assert {c["tool_id"] for c in db.rows("material_chunks")} == {TOOL}

    async def test_owner_must_be_exactly_one(self):
        db = InMemoryDB()
        with pytest.raises(ValueError):
            await materials.add_material(db, title="x", text=NOTES, created_by="p")
        with pytest.raises(ValueError):
            await materials.add_material(db, course_id="c", tool_id=TOOL, title="x", text=NOTES, created_by="p")

    async def test_search_only_keeps_relevant_chunks(self):
        db = InMemoryDB()
        db.rpc_handlers["match_tool_chunks"] = lambda db, **p: [
            {"title": "指引", "chunk_index": 0, "content": "相關", "similarity": 0.9},
            {"title": "指引", "chunk_index": 1, "content": "不相關", "similarity": 0.2},
        ]
        with patch.object(materials, "embed_query", AsyncMock(return_value=[0.1] * 768)):
            chunks = await materials.search_tool_materials(db, TOOL, "怎麼問作息")
        assert [c.content for c in chunks] == ["相關"]
        assert db.rpc_calls[0][1]["p_tool_ids"] == [TOOL]

    async def test_search_failure_returns_nothing(self):
        db = InMemoryDB()
        db.errors[("rpc", "match_tool_chunks")] = RuntimeError("function does not exist")
        with patch.object(materials, "embed_query", AsyncMock(return_value=[0.1] * 768)):
            assert await materials.search_tool_materials(db, TOOL, "x") == []

    async def test_tools_with_materials_and_missing_column(self):
        db = InMemoryDB(course_materials=[{"id": "m1", "tool_id": TOOL}, {"id": "m2", "course_id": "c"}])
        assert materials.tools_with_materials(db, [TOOL, "other"]) == {TOOL}
        db.errors[("course_materials", "select")] = RuntimeError("column tool_id does not exist")
        assert materials.tools_with_materials(db, [TOOL]) == set()


def test_context_block_is_empty_without_chunks():
    assert materials.tool_context_block([]) == ""


# ── 參考檔：教師端 API ───────────────────────────────────────────────────────


def tool_db():
    return InMemoryDB(ai_tools=[{"id": TOOL, "title": "晤談評分", "created_by": CREATOR.id}],
                      course_materials=[], material_chunks=[])


def call(db, user, method, path, **kw):
    main.app.dependency_overrides[get_current_user] = lambda: user
    client = TestClient(main.app, raise_server_exceptions=False)
    with patch.object(materials_api, "get_supabase", return_value=db), \
         patch.object(files, "get_supabase", return_value=db), \
         patch.object(materials, "embed_texts", AsyncMock(side_effect=fake_vectors)):
        res = client.request(method, path, **kw)
    main.app.dependency_overrides[get_current_user] = lambda: STUDENT
    return res


class TestToolMaterialsApi:

    def test_creator_can_add_text_reference(self):
        db = tool_db()
        res = call(db, CREATOR, "POST", f"/api/teacher/tools/{TOOL}/materials", json={"title": "晤談指引", "content": NOTES})
        assert res.status_code == 201 and res.json()["data"]["tool_id"] == TOOL
        listed = call(db, OTHER, "GET", f"/api/teacher/tools/{TOOL}/materials").json()["data"]
        assert [m["title"] for m in listed] == ["晤談指引"]

    def test_upload_txt_reference(self):
        db = tool_db()
        res = call(db, PROF, "POST", f"/api/teacher/tools/{TOOL}/materials/upload",
                   files={"file": ("晤談指引.txt", NOTES.encode(), "text/plain")})
        assert res.status_code == 201 and res.json()["data"]["title"] == "晤談指引"

    def test_other_teacher_cannot_add_or_delete(self):
        db = tool_db()
        res = call(db, OTHER, "POST", f"/api/teacher/tools/{TOOL}/materials", json={"title": "x", "content": NOTES})
        assert res.status_code == 403
        material = call(db, CREATOR, "POST", f"/api/teacher/tools/{TOOL}/materials",
                        json={"title": "x", "content": NOTES}).json()["data"]
        assert call(db, OTHER, "DELETE", f"/api/teacher/tools/{TOOL}/materials/{material['id']}").status_code == 403
        assert call(db, CREATOR, "DELETE", f"/api/teacher/tools/{TOOL}/materials/{material['id']}").status_code == 200

    def test_personal_data_is_blocked(self):
        res = call(tool_db(), CREATOR, "POST", f"/api/teacher/tools/{TOOL}/materials",
                   json={"title": "x", "content": "家長電話 0912-345-678"})
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"

    def test_students_cannot_read(self):
        assert call(tool_db(), STUDENT, "GET", f"/api/teacher/tools/{TOOL}/materials").status_code == 403

    def test_unknown_tool_is_404(self):
        res = call(tool_db(), CREATOR, "POST", "/api/teacher/tools/a0000000-0000-4000-8000-0000000000ff/materials",
                   json={"title": "x", "content": NOTES})
        assert res.status_code == 404


# ── 附檔：對話與評分讀得到內容 ───────────────────────────────────────────────


class TestAttachmentText:

    ROW = {"role": "student", "content": "這是我的觀察紀錄", "step_id": STEP,
           "attachment": {"name": "觀察.docx", "type": "docx", "chars": 12, "text": "小明早餐時需要協助"}}

    def test_turns_include_attachment_text_with_larger_limit(self):
        turn = to_turns([self.ROW])[0]
        assert "〔學生附檔：觀察.docx〕" in turn.content and "小明早餐時需要協助" in turn.content
        assert turn.max_chars == ATTACHMENT_MESSAGE_CHARS
        assert to_turns([{"role": "student", "content": "hi"}])[0].max_chars == MESSAGE_CHARS

    def test_transcript_includes_attachment(self):
        assert "小明早餐時需要協助" in transcript_for_evaluation([self.ROW])

    def test_public_message_hides_file_text(self):
        att = public_message(self.ROW)["attachment"]
        assert att == {"name": "觀察.docx", "type": "docx", "chars": 12}


def send_file(db, filename, data, content="", *, reply="收到"):
    client = TestClient(main.app)
    reply_mock = AsyncMock(return_value=reply)
    with patch.object(chat, "get_supabase", return_value=db), \
         patch.object(files, "get_supabase", return_value=db), \
         patch.object(chat.chat_bot_agent, "reply", reply_mock), \
         patch.object(chat.router_agent, "route", AsyncMock(side_effect=lambda q, t, bots: (bots[0], "測試"))):
        res = client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/attachments",
                          files={"file": (filename, data, "application/octet-stream")}, data={"content": content})
    return res, (parse_sse(res.text) if res.status_code == 200 else []), reply_mock


class TestAttachmentUpload:

    def test_file_reaches_the_bot_and_is_saved(self, student):
        db = make_db(bots=("a",))
        res, events, reply = send_file(db, "觀察紀錄.txt", "小明早餐時需要成人協助餵食。".encode(), "請幫我看看")
        assert res.status_code == 200 and student == [1]  # 照樣扣一次
        saved = db.rows("chat_messages")[0]
        assert saved["content"] == "請幫我看看"
        assert saved["attachment"]["name"] == "觀察紀錄.txt" and saved["attachment"]["type"] == "text"
        message = reply.await_args.args[3]
        assert "小明早餐時需要成人協助餵食" in message
        assert reply.await_args.kwargs["message_chars"] == ATTACHMENT_MESSAGE_CHARS
        sent = [d for e, d in events if e == "message_saved"][0]["message"]
        assert sent["attachment"]["name"] == "觀察紀錄.txt" and "text" not in sent["attachment"]

    def test_file_without_text_gets_placeholder_content(self):
        db = make_db(bots=("a",))
        send_file(db, "觀察紀錄.txt", "孩子會自己拿湯匙。".encode())
        assert db.rows("chat_messages")[0]["content"] == "（上傳檔案：觀察紀錄.txt）"

    def test_personal_data_in_file_is_blocked_without_charge(self, student):
        db = make_db(bots=("a",))
        res, _, _ = send_file(db, "a.txt", "家長電話 0912-345-678".encode())
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"
        assert student == [] and db.rows("chat_messages") == []

    def test_unsupported_file_is_rejected(self, student):
        res, _, _ = send_file(make_db(), "photo.jpg", b"\xff\xd8\xff\xe0")
        assert res.status_code == 400 and student == []

    def test_file_without_text_is_rejected(self, student):
        res, _, _ = send_file(make_db(), "scan.txt", "   \n ".encode())
        assert res.status_code == 400 and res.json()["detail"]["code"] == "EMPTY_TEXT" and student == []

    def test_too_long_file_is_rejected(self):
        res, _, _ = send_file(make_db(), "long.txt", ("字" * (chat.MAX_ATTACHMENT_CHARS + 1)).encode())
        assert res.status_code == 400 and res.json()["detail"]["code"] == "ATTACHMENT_TOO_LONG"

    def test_missing_attachment_column_refunds_and_asks_for_migration(self, monkeypatch):
        refunds = []
        monkeypatch.setattr(chat, "consume_quota", lambda db, access: {"used": 1})
        monkeypatch.setattr(chat, "refund_quota", lambda db, access: refunds.append(1))
        db = make_db(bots=("a",))
        db.errors[("chat_messages", "insert")] = RuntimeError("column chat_messages.attachment does not exist")
        res, _, _ = send_file(db, "a.txt", "孩子會自己拿湯匙。".encode())
        assert res.status_code == 503 and refunds == [1]

    def test_evaluation_includes_attached_file(self):
        db = make_db(messages=[{"id": "m1", "user_id": "student-1", "module_id": MOD, "step_id": STEP,
                                "role": "student", "content": "我的現況描述", "created_at": "2026-11-29T10:00:00Z",
                                "attachment": {"name": "現況.docx", "type": "docx", "chars": 10,
                                               "text": "早餐時需要協助餵食，每週五天"}}])
        fake = {"type": "score_complete", "data": {"total_score": 80, "percentage": 80, "passed": False,
                                                   "dimension_scores": [], "overall_feedback": "好"}}

        async def stream(*a, **k):
            yield fake

        client = TestClient(main.app)
        with patch.object(chat, "get_supabase", return_value=db), \
             patch.object(chat.practice.tutor_agent._evaluator, "evaluate_stream", stream):
            client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/messages", json={"evaluate": True})
        assert "早餐時需要協助餵食" in db.rows("step_attempts")[0]["user_input_content"]


# ── 參考檔：機器人回覆與評分時用 ─────────────────────────────────────────────


class TestToolReferenceInChat:

    def test_bot_with_reference_gets_relevant_chunks(self):
        db = make_db(bots=("a",))
        db.tables["course_materials"] = [{"id": "m1", "tool_id": BOT_A, "title": "晤談指引"}]
        db.rpc_handlers["match_tool_chunks"] = chunk_hits()
        client = TestClient(main.app)
        reply = AsyncMock(return_value="好")
        with patch.object(chat, "get_supabase", return_value=db), \
             patch.object(chat.chat_bot_agent, "reply", reply), \
             patch.object(materials, "embed_query", AsyncMock(return_value=[0.1] * 768)):
            res = client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/messages", json={"content": "要先問什麼？"})
        events = parse_sse(res.text)
        context = reply.await_args.args[4]
        assert "【你的參考資料" in context and "先問作息" in context
        assert db.rows("chat_messages")[-1]["routing"]["sources"] == ["晤談指引・第 2 段"]
        assert any(e == "materials_used" for e, _ in events)

    def test_bot_without_reference_skips_search(self):
        db = make_db(bots=("a",))
        embed = AsyncMock(return_value=[0.1] * 768)
        client = TestClient(main.app)
        reply = AsyncMock(return_value="好")
        with patch.object(chat, "get_supabase", return_value=db), \
             patch.object(chat.chat_bot_agent, "reply", reply), \
             patch.object(materials, "embed_query", embed):
            client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/messages", json={"content": "你好"})
        assert embed.await_count == 0 and reply.await_args.args[4] == ""

    def test_evaluator_reference_goes_into_system_prompt(self):
        db = make_db(messages=[{"id": "m1", "user_id": "student-1", "module_id": MOD, "step_id": STEP, "role": "student",
                                "content": "我先問了作息", "created_at": "2026-11-29T10:00:00Z"}])
        db.tables["course_materials"] = [{"id": "m1", "tool_id": EVAL_TOOL, "title": "評分範例"}]
        db.rpc_handlers["match_tool_chunks"] = chunk_hits(title="評分範例", content="好的晤談會先問作息")
        seen = {}

        async def stream(answer, rubric, system_prompt, *a, **k):
            seen["prompt"] = system_prompt
            yield {"type": "score_complete", "data": {"total_score": 90, "percentage": 90, "passed": True,
                                                      "dimension_scores": [], "overall_feedback": "好"}}

        client = TestClient(main.app)
        with patch.object(chat, "get_supabase", return_value=db), \
             patch.object(chat.practice.tutor_agent._evaluator, "evaluate_stream", stream), \
             patch.object(chat, "extract_and_save", AsyncMock(return_value=None)), \
             patch.object(materials, "embed_query", AsyncMock(return_value=[0.1] * 768)):
            client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/messages", json={"evaluate": True})
        assert "【評分參考資料" in seen["prompt"] and "好的晤談會先問作息" in seen["prompt"]


# ── 匯出 ─────────────────────────────────────────────────────────────────────


class TestExport:

    def test_chat_row_has_attachment_columns(self):
        row = export._chat_row({"role": "student", "content": "見附檔", "module_id": MOD,
                                "attachment": {"name": "觀察.docx", "chars": 120, "text": "不會匯出"}}, {MOD: "模組"}, {})
        assert row["attachment_name"] == "觀察.docx" and row["attachment_chars"] == 120
        assert "不會匯出" not in str(row)

    def test_chat_row_without_attachment(self):
        row = export._chat_row({"role": "bot", "content": "好", "module_id": MOD}, {MOD: "模組"}, {})
        assert row["attachment_name"] == "" and row["attachment_chars"] == ""
