"""
單元測試：上傳的原始檔（#112，core/files.py、api/files.py，migration 034）

用記憶體版 Supabase ＋ 假的 Storage，不連線。FilesDB 模擬 034 的觸發器：
刪 stored_files 的列（含課程教材刪除時的連帶刪除）會把路徑記進 storage_deletions。
"""

import asyncio
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import main
from api import accounts as accounts_api
from api import courses as courses_api
from api import files as files_api
from api import materials as materials_api
from core import files
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB, _Query

PROF = "00000000-0000-4000-8000-0000000000a1"
STU = "00000000-0000-4000-8000-0000000000c1"
OTHER = "00000000-0000-4000-8000-0000000000c2"
COURSE = "00000000-0000-4000-8000-0000000000d1"
COURSE_2 = "00000000-0000-4000-8000-0000000000d2"
TOOL = "00000000-0000-4000-8000-0000000000e1"
MODULE = "00000000-0000-4000-8000-0000000000f1"
STEP = "00000000-0000-4000-8000-0000000000f2"
MATERIAL = "00000000-0000-4000-8000-0000000000f3"
F_MATERIAL = "00000000-0000-4000-8000-000000000001"
F_PLAIN = "00000000-0000-4000-8000-000000000002"
F_TOOL = "00000000-0000-4000-8000-000000000003"
F_CHAT = "00000000-0000-4000-8000-000000000004"
F_CHAT_SOLO = "00000000-0000-4000-8000-000000000005"

PROFESSOR = CurrentUser(id=PROF, role="owner")
ASSISTANT = CurrentUser(id="assistant-1", role="assistant")
STUDENT = CurrentUser(id=STU, role="student")
CLASSMATE = CurrentUser(id=OTHER, role="student")

TEXT = "嫩芽班的小宇能在提示下完成兩步驟指令。"
DATA = TEXT.encode()


class MissingTable(Exception):
    code = "PGRST205"


class FakeStorage:
    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.fail: set[str] = set()
        self.signed: list[tuple] = []

    def from_(self, bucket):
        assert bucket == "uploads"
        return self

    def _check(self, op):
        if op in self.fail:
            raise RuntimeError(f"storage {op} down")

    def upload(self, path, data, options):
        self._check("upload")
        self.objects[path] = data

    def remove(self, paths):
        self._check("remove")
        for p in paths:
            self.objects.pop(p, None)

    def create_signed_url(self, path, seconds, options):
        self._check("sign")
        self.signed.append((path, seconds, options))
        return {"signedURL": f"https://storage.test/{path}?token=t", "signedUrl": ""}


class _FilesQuery(_Query):
    def execute(self):
        result = super().execute()
        if self.op == "delete" and self.table == "course_materials":
            for m in result.data:
                self.db.table("stored_files").delete().eq("material_id", m["id"]).execute()
        if self.op == "delete" and self.table == "stored_files":
            self.db.tables.setdefault("storage_deletions", []).extend(
                {"storage_path": r["storage_path"]} for r in result.data)
        return result


class FilesDB(InMemoryDB):
    def __init__(self, **tables):
        super().__init__(**tables)
        self.storage = FakeStorage()
        self.auth = MagicMock()
        for row in self.rows("stored_files"):
            self.storage.objects[row["storage_path"]] = DATA

    def table(self, name):
        return _FilesQuery(self, name)


def file_row(file_id, purpose, filename="講義.txt", **extra):
    return {"id": file_id, "purpose": purpose, "filename": filename, "file_type": "text", "size_bytes": len(DATA),
            "char_count": len(TEXT), "storage_path": f"x/{file_id}.txt", "for_bot": False, "downloadable": False,
            "created_at": "2026-12-07", **extra}


def make_db(*, visible=True, downloadable=True, member_status="active", **overrides) -> FilesDB:
    tables = dict(
        courses=[{"id": COURSE, "title": "課程", "is_archived": False},
                 {"id": COURSE_2, "title": "已結束", "is_archived": True}],
        course_members=[{"course_id": COURSE, "user_id": STU, "status": member_status}],
        course_materials=[{"id": MATERIAL, "course_id": COURSE, "title": "講義", "visible_to_students": visible}],
        ai_tools=[{"id": TOOL, "created_by": PROF}],
        stored_files=[
            file_row(F_MATERIAL, "course_material", course_id=COURSE, material_id=MATERIAL, for_bot=True,
                     downloadable=downloadable, course_materials={"visible_to_students": visible}),
            file_row(F_PLAIN, "course_material", course_id=COURSE, downloadable=downloadable),
            file_row(F_TOOL, "tool_reference", tool_id=TOOL),
            file_row(F_CHAT, "chat_attachment", "林小明的作業.txt", user_id=STU, module_id=MODULE, step_id=STEP, course_id=COURSE),
            file_row(F_CHAT_SOLO, "chat_attachment", user_id=STU, module_id=MODULE, step_id=STEP),
        ],
        storage_deletions=[],
        audit_logs=[],
    )
    tables.update(overrides)
    return FilesDB(**tables)


@pytest.fixture(autouse=True)
def reset_login():
    yield
    main.app.dependency_overrides.pop(get_current_user, None)


def call(method, path, db, user, json=None, api=files_api):
    main.app.dependency_overrides[get_current_user] = lambda: user
    with patch.object(api, "get_supabase", return_value=db):
        return TestClient(main.app, raise_server_exceptions=False).request(method, path, json=json)


def ids(db):
    return {r["id"] for r in db.rows("stored_files")}


def save(db, **overrides):
    args = dict(purpose="course_material", filename="講義.txt", data=DATA, text=TEXT, uploaded_by=PROF, course_id=COURSE)
    args.update(overrides)
    return files.save_upload(db, **args)


# ──────────────────────────────────────────
# 存檔
# ──────────────────────────────────────────

class TestSaveUpload:

    def test_course_material_is_stored_with_row(self):
        db = make_db()
        row = save(db, downloadable=True)
        assert row["storage_path"] == f"materials/{COURSE}/{row['id']}.txt"
        assert db.storage.objects[row["storage_path"]] == DATA
        assert (row["size_bytes"], row["char_count"], row["downloadable"]) == (len(DATA), len(TEXT), True)

    def test_path_never_contains_filename(self):
        row = save(make_db(), purpose="chat_attachment", filename="林小明的作業.txt", uploaded_by=STU,
                   user_id=STU, module_id=MODULE, step_id=STEP)
        assert row["storage_path"] == f"chat/{STU}/{MODULE}/{row['id']}.txt"
        assert row["filename"] == "林小明的作業.txt"

    @pytest.mark.parametrize("overrides, code", [
        ({"text": "家長電話 0912-345-678"}, "PII_DETECTED"),
        ({"filename": "0912-345-678.txt"}, "PII_DETECTED"),
        ({"text": "  "}, "EMPTY_TEXT"),
        ({"data": b""}, "EMPTY_FILE"),
        ({"data": b"a" * (files.MAX_FILE_BYTES + 1)}, "FILE_TOO_LARGE"),
        ({"filename": "假的.pdf", "data": b"\x89PNG"}, "UNSUPPORTED_FILE"),
    ])
    def test_rejected_file_stores_nothing(self, overrides, code):
        db = make_db(stored_files=[])
        with pytest.raises(files.StoredFileError) as exc:
            save(db, **overrides)
        assert (exc.value.status_code, exc.value.code) == (400, code)
        assert db.storage.objects == {} and db.rows("stored_files") == []

    def test_archived_course_is_rejected(self):
        with pytest.raises(files.StoredFileError) as exc:
            save(make_db(), course_id=COURSE_2)
        assert exc.value.code == "COURSE_ARCHIVED"

    def test_storage_failure_writes_no_row(self):
        db = make_db(stored_files=[])
        db.storage.fail.add("upload")
        with pytest.raises(files.StoredFileError) as exc:
            save(db)
        assert exc.value.status_code == 502
        assert db.rows("stored_files") == []

    def test_row_failure_removes_uploaded_object(self):
        db = make_db(stored_files=[])
        db.errors[("stored_files", "insert")] = MissingTable("no table")
        with pytest.raises(files.StoredFileError) as exc:
            save(db)
        assert exc.value.code == "MIGRATION_REQUIRED"
        assert db.storage.objects == {}

    @pytest.mark.parametrize("overrides", [
        {"course_id": None},
        {"user_id": STU},
        {"purpose": "tool_reference", "course_id": None, "tool_id": TOOL, "downloadable": True},
        {"purpose": "chat_attachment", "user_id": STU},
    ])
    def test_wrong_owner_is_a_programming_error(self, overrides):
        with pytest.raises(ValueError):
            save(make_db(), **overrides)

    def test_async_version_uses_its_own_client(self):
        db = make_db()
        with patch.object(files, "get_supabase", return_value=db):
            row = asyncio.run(files.store_upload(purpose="tool_reference", filename="a.txt", data=DATA, text=TEXT,
                                                 uploaded_by=PROF, tool_id=TOOL))
        assert row["storage_path"].startswith(f"tools/{TOOL}/")


# ──────────────────────────────────────────
# 下載權限
# ──────────────────────────────────────────

class TestDownload:

    def status(self, file_id, user, **db_args):
        return call("GET", f"/api/files/{file_id}/download", make_db(**db_args), user).status_code

    def test_link_is_short_lived_and_keeps_filename(self):
        db = make_db()
        res = call("GET", f"/api/files/{F_CHAT}/download", db, STUDENT)
        assert res.status_code == 200
        assert res.json()["data"]["filename"] == "林小明的作業.txt"
        assert db.storage.signed == [(f"x/{F_CHAT}.txt", 300, {"download": "林小明的作業.txt"})]

    @pytest.mark.parametrize("file_id", [F_MATERIAL, F_PLAIN, F_TOOL, F_CHAT])
    def test_staff_can_download_everything(self, file_id):
        assert self.status(file_id, ASSISTANT, downloadable=False, visible=False) == 200

    def test_other_student_cannot_download_attachment(self):
        assert self.status(F_CHAT, CLASSMATE) == 404

    def test_member_can_download_open_material(self):
        assert self.status(F_MATERIAL, STUDENT) == 200
        assert self.status(F_PLAIN, STUDENT) == 200

    def test_not_downloadable_is_404(self):
        assert self.status(F_MATERIAL, STUDENT, downloadable=False) == 404

    def test_material_taken_back_from_students_is_404(self):
        assert self.status(F_MATERIAL, STUDENT, visible=False) == 404

    def test_non_member_and_removed_member_are_404(self):
        assert self.status(F_MATERIAL, CLASSMATE) == 404
        assert self.status(F_MATERIAL, STUDENT, member_status="removed") == 404

    def test_student_cannot_download_tool_reference(self):
        assert self.status(F_TOOL, STUDENT) == 404

    def test_unknown_file_is_404(self):
        assert self.status(TOOL, PROFESSOR) == 404

    def test_storage_failure_is_502(self):
        db = make_db()
        db.storage.fail.add("sign")
        assert call("GET", f"/api/files/{F_PLAIN}/download", db, PROFESSOR).status_code == 502

    def test_before_migration_is_503(self):
        db = make_db()
        db.errors[("stored_files", "select")] = MissingTable("no table")
        res = call("GET", f"/api/files/{F_PLAIN}/download", db, PROFESSOR)
        assert res.json()["detail"]["code"] == "MIGRATION_REQUIRED"


class TestCourseFiles:

    def listed(self, user, **db_args):
        res = call("GET", f"/api/courses/{COURSE}/files", make_db(**db_args), user)
        return res.status_code, [f["id"] for f in res.json().get("data", [])]

    def test_teacher_sees_all_materials_but_not_student_files(self):
        assert self.listed(PROFESSOR, downloadable=False) == (200, [F_MATERIAL, F_PLAIN])

    def test_student_sees_only_downloadable(self):
        assert self.listed(STUDENT) == (200, [F_MATERIAL, F_PLAIN])
        assert self.listed(STUDENT, visible=False) == (200, [F_PLAIN])
        assert self.listed(STUDENT, downloadable=False) == (200, [])

    def test_non_member_is_403(self):
        assert self.listed(CLASSMATE)[0] == 403

    def test_storage_path_is_not_exposed(self):
        assert "storage_path" not in call("GET", f"/api/courses/{COURSE}/files", make_db(), PROFESSOR).text


class TestUpdateAndDelete:

    def test_teacher_can_open_and_close_download(self):
        db = make_db(downloadable=False)
        res = call("PATCH", f"/api/files/{F_PLAIN}", db, PROFESSOR, {"downloadable": True})
        assert res.json()["data"]["downloadable"] is True
        assert next(r for r in db.rows("stored_files") if r["id"] == F_PLAIN)["downloadable"] is True

    def test_opening_hidden_material_says_students_still_cannot(self):
        res = call("PATCH", f"/api/files/{F_MATERIAL}", make_db(visible=False), PROFESSOR, {"downloadable": True})
        assert "學生不能看" in res.json()["message"]

    def test_only_course_material_can_be_opened(self):
        res = call("PATCH", f"/api/files/{F_CHAT}", make_db(), PROFESSOR, {"downloadable": True})
        assert res.json()["detail"]["code"] == "NOT_COURSE_MATERIAL"

    def test_student_cannot_update_or_delete(self):
        db = make_db()
        assert call("PATCH", f"/api/files/{F_PLAIN}", db, STUDENT, {"downloadable": True}).status_code == 403
        assert call("DELETE", f"/api/files/{F_CHAT}", db, STUDENT).status_code == 403
        assert len(ids(db)) == 5

    def test_delete_removes_row_and_object(self):
        db = make_db()
        assert call("DELETE", f"/api/files/{F_PLAIN}", db, PROFESSOR).status_code == 200
        assert F_PLAIN not in ids(db)
        assert f"x/{F_PLAIN}.txt" not in db.storage.objects
        assert db.rows("storage_deletions") == []

    def test_student_attachment_cannot_be_deleted_alone(self):
        assert call("DELETE", f"/api/files/{F_CHAT}", make_db(), PROFESSOR).json()["detail"]["code"] == "STUDENT_FILE"

    def test_tool_reference_needs_tool_editor(self):
        db = make_db()
        assert call("DELETE", f"/api/files/{F_TOOL}", db, ASSISTANT).status_code == 403
        assert call("DELETE", f"/api/files/{F_TOOL}", db, PROFESSOR).status_code == 200


# ──────────────────────────────────────────
# 連帶刪除
# ──────────────────────────────────────────

class TestCleanup:

    def test_failed_storage_delete_is_retried_later(self):
        db = make_db()
        db.storage.fail.add("remove")
        assert files.delete_file(db, F_PLAIN) == 1
        assert db.rows("storage_deletions") == [{"storage_path": f"x/{F_PLAIN}.txt"}]

        db.storage.fail.clear()
        assert files.purge_storage(db) == 1
        assert f"x/{F_PLAIN}.txt" not in db.storage.objects and db.rows("storage_deletions") == []

    def test_more_than_one_batch_is_purged(self):
        db = make_db(storage_deletions=[{"storage_path": f"old/{i}"} for i in range(files.PURGE_BATCH + 5)])
        assert files.purge_storage(db) == files.PURGE_BATCH + 5

    def test_deleting_material_deletes_original(self):
        db = make_db()
        res = call("DELETE", f"/api/courses/{COURSE}/materials/{MATERIAL}", db, PROFESSOR, api=materials_api)
        assert res.status_code == 200
        assert f"x/{F_MATERIAL}.txt" not in db.storage.objects

    def archive(self, db, body=None):
        return call("PATCH", f"/api/courses/{COURSE}", db, PROFESSOR, body or {"is_archived": True}, api=courses_api)

    def test_archiving_course_deletes_its_files_only(self):
        db = make_db()
        res = self.archive(db)
        assert "3 個檔案" in res.json()["message"]
        assert ids(db) == {F_TOOL, F_CHAT_SOLO}
        assert set(db.storage.objects) == {f"x/{F_TOOL}.txt", f"x/{F_CHAT_SOLO}.txt"}
        assert len(db.rows("course_materials")) == 1  # 取出的文字保留
        assert [(l["action"], l["detail"]) for l in db.rows("audit_logs")] == [("course.delete_files", {"files": 3})]

    @pytest.mark.parametrize("body", [{"is_archived": False}, {"title": "新名稱"}])
    def test_other_course_changes_keep_files(self, body):
        db = make_db()
        assert self.archive(db, body).status_code == 200
        assert len(ids(db)) == 5

    def test_archive_before_migration_still_works(self):
        db = make_db()
        db.errors[("stored_files", "delete")] = MissingTable("no table")
        assert self.archive(db).json()["message"] == "課程已更新"

    def test_archive_reports_when_files_were_not_deleted(self):
        db = make_db()
        db.errors[("stored_files", "delete")] = RuntimeError("db down")
        res = self.archive(db)
        assert res.status_code == 200 and "沒有刪除成功" in res.json()["message"]


class TestDeidentify:

    def db(self):
        return make_db(
            profiles=[{"id": STU, "role": "student", "full_name": "林小明", "email": "ming@x.com",
                       "is_active": True, "account_status": "active"}],
            research_consents=[{"user_id": STU, "anonymous_research_id": "SPED-abc12345"}],
            user_api_keys=[],
            chat_messages=[
                {"id": "m1", "user_id": STU, "role": "student", "content": "（上傳檔案：林小明的作業.docx）",
                 "attachment": {"name": "林小明的作業.docx", "type": "docx", "chars": 5, "text": "作業內容"}},
                {"id": "m2", "user_id": STU, "role": "student", "content": "一般訊息", "attachment": None},
            ],
        )

    def deidentify(self, db):
        return call("POST", f"/api/admin/accounts/{STU}/deidentify", db, PROFESSOR,
                    {"reason": "學生畢業", "confirm": "去識別化"}, api=accounts_api)

    def test_files_deleted_and_names_replaced(self):
        db = self.db()
        assert self.deidentify(db).status_code == 200
        assert ids(db) == {F_MATERIAL, F_PLAIN, F_TOOL}
        first, second = db.rows("chat_messages")
        assert first["content"] == "（上傳檔案：學生附檔.docx）"
        assert first["attachment"] == {"name": "學生附檔.docx", "type": "docx", "chars": 5, "text": "作業內容"}
        assert second["content"] == "一般訊息"

    def test_cleanup_failure_stops_deidentify(self):
        db = self.db()
        db.errors[("stored_files", "delete")] = RuntimeError("db down")
        res = self.deidentify(db)
        assert (res.status_code, res.json()["detail"]["code"]) == (502, "FILE_CLEANUP_FAILED")
        assert db.rows("profiles")[0]["full_name"] == "林小明"
        db.auth.admin.update_user_by_id.assert_not_called()
