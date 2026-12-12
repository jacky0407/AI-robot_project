"""
學生看老師核准的課程教材（migration 033）：api/materials.py、core/materials.py

- 老師新增／上傳教材時一定要選學生可不可以看（visible_to_students 必填）
- 可以事後切換；舊教材打開給學生時，把切段拼回存成全文
- 學生只看得到自己 active 課程裡、老師開放的教材；教師都看得到
全部 Mock：向量換成假的，資料庫用記憶體版。
"""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

import main
from api import materials as materials_api
from core import files as files_core
from core import materials
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB

M_OPEN, M_HIDDEN, M_OLD, M_OTHER = "a0000000-0000-4000-8000-000000000001", "a0000000-0000-4000-8000-000000000002", "a0000000-0000-4000-8000-000000000003", "a0000000-0000-4000-8000-000000000004"
COURSE = "c0000000-0000-4000-8000-000000000001"
OTHER = "c0000000-0000-4000-8000-000000000002"
PROFESSOR = CurrentUser(id="prof-1", role="owner")
STUDENT = CurrentUser(id="stu-1", role="student")
LESSON = "功能性現況要描述孩子在日常作息中的具體表現。\n\n長期目標要可觀察、可測量，並寫出達成標準。"


def fake_vectors(texts, **kwargs):
    return [[0.1] * 768 for _ in texts]


def make_db(members=None):
    return InMemoryDB(
        courses=[{"id": COURSE}, {"id": OTHER}],
        course_members=members if members is not None else [{"course_id": COURSE, "user_id": "stu-1", "status": "active"}],
        course_materials=[
            {"id": M_OPEN, "course_id": COURSE, "title": "IEP 指引", "source_type": "docx", "char_count": 40,
             "chunk_count": 1, "created_at": "2026-12-01T00:00:00Z", "visible_to_students": True, "content": LESSON},
            {"id": M_HIDDEN, "course_id": COURSE, "title": "評分參考", "source_type": "text", "char_count": 10,
             "chunk_count": 1, "created_at": "2026-12-02T00:00:00Z", "visible_to_students": False, "content": "只給助教"},
            {"id": M_OLD, "course_id": COURSE, "title": "舊講義", "source_type": "pdf", "char_count": 20,
             "chunk_count": 2, "created_at": "2026-11-01T00:00:00Z", "visible_to_students": False, "content": None},
            {"id": M_OTHER, "course_id": OTHER, "title": "別班教材", "source_type": "text", "char_count": 5,
             "chunk_count": 1, "created_at": "2026-12-03T00:00:00Z", "visible_to_students": True, "content": "別班"},
        ],
        material_chunks=[
            {"material_id": M_OLD, "course_id": COURSE, "chunk_index": 1, "content": "第二段講義"},
            {"material_id": M_OLD, "course_id": COURSE, "chunk_index": 0, "content": "第一段講義"},
        ],
    )


def call(method, path, db, user, json=None, data=None, files=None):
    main.app.dependency_overrides[get_current_user] = lambda: user
    client = TestClient(main.app, raise_server_exceptions=False)
    with patch.object(materials_api, "get_supabase", return_value=db), \
         patch.object(files_core, "get_supabase", return_value=db), \
         patch.object(materials, "embed_texts", AsyncMock(side_effect=fake_vectors)):
        return client.request(method, f"/api/courses/{COURSE}{path}", json=json, data=data, files=files)


@pytest.fixture(autouse=True)
def reset_user():
    yield
    main.app.dependency_overrides.pop(get_current_user, None)


# ──────────────────────────────────────────
# 老師新增時要確認學生可不可以看
# ──────────────────────────────────────────

class TestTeacherConfirmsVisibility:

    def test_create_without_choice_is_rejected(self):
        db = make_db()
        res = call("POST", "/materials", db, PROFESSOR, json={"title": "新講義", "content": LESSON})
        assert res.status_code == 422
        assert len(db.rows("course_materials")) == 4  # 沒存

    def test_upload_without_choice_is_rejected(self):
        res = call("POST", "/materials/upload", make_db(), PROFESSOR,
                   data={"title": "x"}, files={"file": ("講義.txt", LESSON.encode(), "text/plain")})
        assert res.status_code == 422

    def test_visible_material_stores_full_text(self):
        db = make_db()
        res = call("POST", "/materials", db, PROFESSOR,
                   json={"title": "新講義", "content": LESSON, "visible_to_students": True})
        assert res.status_code == 201
        assert res.json()["data"]["visible_to_students"] is True
        saved = [m for m in db.rows("course_materials") if m["title"] == "新講義"][0]
        assert saved["visible_to_students"] is True
        assert saved["content"] == LESSON

    def test_hidden_upload_is_not_visible(self):
        db = make_db()
        res = call("POST", "/materials/upload", db, PROFESSOR,
                   data={"title": "內部講義", "visible_to_students": "false"},
                   files={"file": ("講義.txt", LESSON.encode(), "text/plain")})
        assert res.status_code == 201
        saved = [m for m in db.rows("course_materials") if m["title"] == "內部講義"][0]
        assert saved["visible_to_students"] is False

    def test_tool_reference_files_do_not_get_student_fields(self):
        db = InMemoryDB(course_materials=[], material_chunks=[])
        with patch.object(materials, "embed_texts", AsyncMock(side_effect=fake_vectors)):
            import asyncio
            m = asyncio.run(materials.add_material(db, tool_id="t1", title="參考", text=LESSON, created_by="p"))
        assert "visible_to_students" not in m and "content" not in m

    def test_teacher_can_toggle_and_old_material_gets_full_text(self):
        db = make_db()
        res = call("PATCH", f"/materials/{M_OLD}", db, PROFESSOR, json={"visible_to_students": True})
        assert res.status_code == 200
        old = [m for m in db.rows("course_materials") if m["id"] == M_OLD][0]
        assert old["visible_to_students"] is True
        assert old["content"] == "第一段講義\n\n第二段講義"

    def test_toggle_missing_material_is_404(self):
        res = call("PATCH", "/materials/a0000000-0000-4000-8000-0000000000ff", make_db(), PROFESSOR, json={"visible_to_students": True})
        assert res.status_code == 404

    def test_students_cannot_toggle(self):
        res = call("PATCH", f"/materials/{M_HIDDEN}", make_db(), STUDENT, json={"visible_to_students": True})
        assert res.status_code == 403

    def test_teacher_list_shows_visibility(self):
        res = call("GET", "/materials", make_db(), PROFESSOR)
        flags = {m["title"]: m["visible_to_students"] for m in res.json()["data"]}
        assert flags["IEP 指引"] is True and flags["評分參考"] is False

    def test_before_migration_033_says_which_migration(self):
        db = make_db()
        db.errors[("course_materials", "select")] = APIError(
            {"code": "42703", "message": "column course_materials.visible_to_students does not exist", "details": "", "hint": None})
        res = call("GET", "/materials", db, PROFESSOR)
        assert res.status_code == 503
        assert "033" in res.json()["detail"]["message"]


# ──────────────────────────────────────────
# 學生看教材
# ──────────────────────────────────────────

class TestStudentReadsMaterials:

    def test_student_only_sees_open_materials_of_this_course(self):
        res = call("GET", "/student-materials", make_db(), STUDENT)
        assert res.status_code == 200
        assert [m["title"] for m in res.json()["data"]] == ["IEP 指引"]
        assert "content" not in res.json()["data"][0]  # 清單不帶全文

    def test_student_reads_full_text(self):
        res = call("GET", f"/student-materials/{M_OPEN}", make_db(), STUDENT)
        assert res.status_code == 200
        assert res.json()["data"]["content"] == LESSON

    def test_hidden_material_is_not_found_for_student(self):
        res = call("GET", f"/student-materials/{M_HIDDEN}", make_db(), STUDENT)
        assert res.status_code == 404

    def test_non_member_is_forbidden(self):
        db = make_db(members=[])
        assert call("GET", "/student-materials", db, STUDENT).status_code == 403
        assert call("GET", f"/student-materials/{M_OPEN}", db, STUDENT).status_code == 403

    def test_pending_member_is_forbidden(self):
        db = make_db(members=[{"course_id": COURSE, "user_id": "stu-1", "status": "pending"}])
        assert call("GET", "/student-materials", db, STUDENT).status_code == 403

    def test_staff_can_read_without_membership(self):
        res = call("GET", "/student-materials", make_db(members=[]), PROFESSOR)
        assert res.status_code == 200
        assert [m["title"] for m in res.json()["data"]] == ["IEP 指引"]


# ──────────────────────────────────────────
# 舊教材沒有全文：由切段拼回
# ──────────────────────────────────────────

class TestFullText:

    def test_uses_stored_content(self):
        assert materials.material_full_text(make_db(), {"id": M_OPEN, "content": LESSON}) == LESSON

    def test_joins_chunks_in_order(self):
        assert materials.material_full_text(make_db(), {"id": M_OLD, "content": None}) == "第一段講義\n\n第二段講義"

    def test_removes_overlap_of_long_paragraph(self):
        text = "".join(f"第{i:03d}句。" for i in range(150))  # 一個很長的段落，切段時有重疊
        chunks = materials.chunk_text(text)
        assert len(chunks) > 1
        db = InMemoryDB(material_chunks=[{"material_id": "m", "chunk_index": i, "content": c} for i, c in enumerate(chunks)])
        assert materials.material_full_text(db, {"id": "m"}) == text
