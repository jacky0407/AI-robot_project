"""
#112 上傳 API 接上原始檔保存（core/files.store_upload，migration 034）

  課程教材   POST /api/courses/{id}/materials/upload：for_bot（給機器人參考）、downloadable（學生可下載）
  參考檔     POST /api/teacher/tools/{id}/materials/upload；清單附 file
  聊天室附檔 POST /api/chat/sessions/{sid}/steps/{step}/attachments；attachment.file_id

全部 Mock：向量與 LLM 換成假的，資料庫與 Storage 用記憶體版（tests/inmemory_db.py）。
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import main
from api import chat
from api import materials as materials_api
from core import files, materials
from core.auth import CurrentUser, get_current_user
from core.chat_room import public_message
from tests.inmemory_db import InMemoryDB
from tests.test_chat_api import MOD, SESSION, STEP, make_db, parse_sse
from tests.test_chat_api import student  # noqa: F401 — autouse fixture：學生、權限與次數都 Mock

COURSE = "c0000000-0000-4000-8000-000000000001"
TOOL = "a0000000-0000-4000-8000-0000000000f1"
PROF = CurrentUser(id="prof-1", role="owner")
LESSON = "功能性現況要描述孩子在日常作息中的具體表現。\n\n長期目標要可觀察、可測量。"


def fake_vectors(texts, **kwargs):
    return [[0.1] * 768 for _ in texts]


def course_db(**course):
    return InMemoryDB(courses=[{"id": COURSE, **course}], course_materials=[], material_chunks=[], stored_files=[])


def tool_db():
    return InMemoryDB(ai_tools=[{"id": TOOL, "created_by": PROF.id}], course_materials=[], material_chunks=[],
                      stored_files=[])


def teacher_call(db, method, path, embed=None, **kw):
    main.app.dependency_overrides[get_current_user] = lambda: PROF
    client = TestClient(main.app, raise_server_exceptions=False)
    embed = embed or AsyncMock(side_effect=fake_vectors)
    try:
        with patch.object(materials_api, "get_supabase", return_value=db), \
             patch.object(files, "get_supabase", return_value=db), \
             patch.object(materials, "embed_texts", embed):
            return client.request(method, path, **kw)
    finally:
        main.app.dependency_overrides.pop(get_current_user, None)


def upload_material(db, filename="IEP 指引.txt", text=LESSON, embed=None, **form):
    data = {"title": "", "visible_to_students": "false", **{k: str(v).lower() for k, v in form.items()}}
    data = {k: v for k, v in data.items() if v != "none"}
    return teacher_call(db, "POST", f"/api/courses/{COURSE}/materials/upload", embed=embed,
                        files={"file": (filename, text.encode(), "text/plain")}, data=data)


def broken_storage(db):
    def fail(*a, **k):
        raise RuntimeError("storage down")
    db.storage.upload = fail
    return db


# ── 課程教材 ─────────────────────────────────────────────────────────────────


class TestCourseMaterialUpload:

    def test_default_keeps_original_for_the_bot(self):
        db = course_db()
        res = upload_material(db)
        assert res.status_code == 201
        body = res.json()["data"]
        material = db.rows("course_materials")[0]
        stored = db.rows("stored_files")[0]
        assert stored["purpose"] == "course_material" and stored["course_id"] == COURSE
        assert stored["material_id"] == material["id"] and stored["for_bot"] is True
        assert stored["downloadable"] is False
        assert db.storage.objects[stored["storage_path"]] == LESSON.encode()
        assert body["file"]["id"] == stored["id"] and "storage_path" not in body["file"]

    def test_downloadable_material_that_students_cannot_see_warns(self):
        db = course_db()
        res = upload_material(db, downloadable=True, visible_to_students=False)
        assert res.status_code == 201
        assert db.rows("stored_files")[0]["downloadable"] is True
        assert "學生不能看" in res.json()["message"]

    def test_download_only_file_skips_the_bot(self):
        db = course_db()
        embed = AsyncMock(side_effect=fake_vectors)
        res = upload_material(db, embed=embed, for_bot=False, downloadable=True, visible_to_students=None)
        assert res.status_code == 201
        assert db.rows("course_materials") == [] and embed.await_count == 0
        stored = db.rows("stored_files")[0]
        assert stored["downloadable"] is True and stored["for_bot"] is False and "material_id" not in stored
        assert res.json()["data"]["file"]["filename"] == "IEP 指引.txt"

    def test_must_choose_at_least_one_use(self):
        res = upload_material(course_db(), for_bot=False, downloadable=False)
        assert res.status_code == 400 and res.json()["detail"]["code"] == "NO_USE_SELECTED"

    def test_bot_material_still_needs_visibility_choice(self):
        res = upload_material(course_db(), visible_to_students=None)
        assert res.status_code == 422 and res.json()["detail"]["code"] == "VISIBILITY_REQUIRED"

    def test_personal_data_in_filename_is_blocked_before_embedding(self):
        db = course_db()
        embed = AsyncMock(side_effect=fake_vectors)
        res = upload_material(db, filename="0912-345-678.txt", embed=embed)
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"
        assert embed.await_count == 0
        assert db.rows("course_materials") == [] and db.storage.objects == {}

    def test_storage_failure_removes_the_new_material(self):
        db = broken_storage(course_db())
        res = upload_material(db)
        assert res.status_code == 502 and res.json()["detail"]["code"] == "STORAGE_FAILED"
        assert db.rows("course_materials") == [] and db.rows("stored_files") == []

    def test_archived_course_is_refused(self):
        db = course_db(is_archived=True)
        res = upload_material(db)
        assert res.status_code == 403 and res.json()["detail"]["code"] == "COURSE_ARCHIVED"
        assert db.rows("course_materials") == []


# ── 機器人的參考檔 ───────────────────────────────────────────────────────────


class TestToolReferenceUpload:

    def upload(self, db, filename="晤談指引.txt"):
        return teacher_call(db, "POST", f"/api/teacher/tools/{TOOL}/materials/upload",
                            files={"file": (filename, LESSON.encode(), "text/plain")})

    def test_upload_keeps_original_and_list_shows_it(self):
        db = tool_db()
        res = self.upload(db)
        assert res.status_code == 201
        stored = db.rows("stored_files")[0]
        assert stored["purpose"] == "tool_reference" and stored["tool_id"] == TOOL and stored["for_bot"] is True
        assert stored["material_id"] == res.json()["data"]["id"]

        listed = teacher_call(db, "GET", f"/api/teacher/tools/{TOOL}/materials").json()["data"]
        assert listed[0]["file"]["id"] == stored["id"]

    def test_pasted_text_reference_has_no_file(self):
        db = tool_db()
        teacher_call(db, "POST", f"/api/teacher/tools/{TOOL}/materials", json={"title": "貼上", "content": LESSON})
        listed = teacher_call(db, "GET", f"/api/teacher/tools/{TOOL}/materials").json()["data"]
        assert listed[0]["file"] is None

    def test_list_still_works_without_migration_034(self):
        db = tool_db()
        self.upload(db)

        class MissingTable(Exception):
            code = "PGRST205"

        db.errors[("stored_files", "select")] = MissingTable("no table")
        res = teacher_call(db, "GET", f"/api/teacher/tools/{TOOL}/materials")
        assert res.status_code == 200 and res.json()["data"][0]["file"] is None

    def test_storage_failure_removes_the_new_reference(self):
        db = broken_storage(tool_db())
        res = self.upload(db)
        assert res.status_code == 502
        assert db.rows("course_materials") == [] and db.rows("stored_files") == []


def test_files_by_material_only_maps_rows_with_material():
    db = InMemoryDB(stored_files=[
        {"id": "f1", "purpose": "tool_reference", "tool_id": TOOL, "material_id": "m1"},
        {"id": "f2", "purpose": "tool_reference", "tool_id": TOOL},
        {"id": "f3", "purpose": "tool_reference", "tool_id": "other", "material_id": "m3"},
    ])
    assert {k: v["id"] for k, v in files.files_by_material(db, tool_id=TOOL).items()} == {"m1": "f1"}


# ── 聊天室附檔 ───────────────────────────────────────────────────────────────


def send_file(db, filename="觀察紀錄.txt", text="小明早餐時需要成人協助餵食。"):
    client = TestClient(main.app, raise_server_exceptions=False)
    with patch.object(chat, "get_supabase", return_value=db), \
         patch.object(files, "get_supabase", return_value=db), \
         patch.object(chat.chat_bot_agent, "reply", AsyncMock(return_value="收到")), \
         patch.object(chat.router_agent, "route", AsyncMock(side_effect=lambda q, t, bots: (bots[0], "測試"))):
        res = client.post(f"/api/chat/sessions/{SESSION}/steps/{STEP}/attachments",
                          files={"file": (filename, text.encode(), "application/octet-stream")}, data={"content": ""})
    return res, (parse_sse(res.text) if res.status_code == 200 else [])


class TestChatAttachmentOriginal:

    def test_original_is_stored_and_message_points_to_it(self, student):
        db = make_db(bots=("a",))
        res, events = send_file(db)
        assert res.status_code == 200 and student == [1]
        stored = db.rows("stored_files")[0]
        assert stored["purpose"] == "chat_attachment" and stored["user_id"] == "student-1"
        assert stored["module_id"] == MOD and stored["step_id"] == STEP
        assert stored["storage_path"].startswith(f"chat/student-1/{MOD}/")
        saved = db.rows("chat_messages")[0]
        assert saved["attachment"]["file_id"] == stored["id"]
        sent = [d for e, d in events if e == "message_saved"][0]["message"]
        assert sent["attachment"]["file_id"] == stored["id"] and "text" not in sent["attachment"]

    def test_personal_data_in_filename_is_blocked_without_charge(self, student):
        db = make_db(bots=("a",))
        res, _ = send_file(db, filename="王小明 0912-345-678.txt")
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"
        assert student == [] and db.rows("chat_messages") == [] and db.rows("stored_files") == []

    def test_storage_failure_refunds_and_sends_nothing(self, monkeypatch):
        refunds = []
        monkeypatch.setattr(chat, "consume_quota", lambda db, access: {"used": 1})
        monkeypatch.setattr(chat, "refund_quota", lambda db, access: refunds.append(1))
        db = broken_storage(make_db(bots=("a",)))
        res, _ = send_file(db)
        assert res.status_code == 502 and res.json()["detail"]["code"] == "STORAGE_FAILED"
        assert refunds == [1] and db.rows("chat_messages") == []

    def test_message_failure_removes_the_stored_file(self):
        db = make_db(bots=("a",))
        db.errors[("chat_messages", "insert")] = RuntimeError("column chat_messages.attachment does not exist")
        res, _ = send_file(db)
        assert res.status_code == 503
        assert db.rows("stored_files") == []


def test_public_message_includes_file_id_only_when_stored():
    row = {"role": "student", "content": "見附檔",
           "attachment": {"name": "a.txt", "type": "text", "chars": 3, "text": "abc", "file_id": "f1"}}
    assert public_message(row)["attachment"] == {"name": "a.txt", "type": "text", "chars": 3, "file_id": "f1"}
