"""
單元測試：問題回報與管理者處理（#91，core/problem_reports.py、api/problem_reports.py、migration 037）

  - 回報：學生只能指自己的內容；說明文字有個資就擋下；網址只留路徑；24 小時上限；課程要是自己的
  - 管理者（只限教授）：清單附內容預覽與可做的處理；遮蔽（不能復原、附檔一起刪、自動排除研究匯出）；
    排除／放回研究匯出；刪除只限聊天訊息；狀態與處理結果回報者看得到；每個操作寫操作紀錄
  - 研究用匯出跳過被排除的內容（作答連同它的評分訊息、表單填答）；教學用照常
  - 老師首頁儀表板：這門課還沒處理完的回報；還沒跑 037 時 available = false
  - AI 評分（ai_evaluations）不會被改
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main
from api import export
from api import problem_reports as api
from core import problem_reports as pr
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB
from tests.test_export_api import COURSE, chat_db, form_db, rows_of

STU = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"
STUDENT = CurrentUser(id=STU, role="student")
PROF = CurrentUser(id="33333333-3333-4333-8333-333333333333", role="owner")
ASSISTANT = CurrentUser(id="44444444-4444-4444-8444-444444444444", role="assistant")

MSG = "a0000000-0000-4000-8000-000000000001"
BOT_MSG = "a0000000-0000-4000-8000-000000000002"
OTHER_MSG = "a0000000-0000-4000-8000-000000000003"
ATTEMPT = "a0000000-0000-4000-8000-000000000010"
RESPONSE = "a0000000-0000-4000-8000-000000000020"
FORM = "a0000000-0000-4000-8000-000000000030"
FILE = "a0000000-0000-4000-8000-000000000040"
CID = "c0000000-0000-4000-8000-0000000000aa"


def make_db(**extra):
    return InMemoryDB(
        chat_messages=[
            {"id": MSG, "user_id": STU, "role": "student", "content": "我的個案叫王小明",
             "attachment": {"name": "王小明.docx", "type": "docx", "chars": 30, "text": "王小明的資料", "file_id": FILE}},
            {"id": BOT_MSG, "user_id": STU, "role": "bot", "content": "不恰當的回覆"},
            {"id": OTHER_MSG, "user_id": OTHER, "role": "student", "content": "別人的訊息"},
        ],
        step_attempts=[{"id": ATTEMPT, "user_id": STU, "user_input_content": "作答原文", "structured_data": {"a": 1},
                        "ai_evaluations": [{"total_score": 80}]}],
        ai_evaluations=[{"id": "e1", "attempt_id": ATTEMPT, "total_score": 80, "evidence_text": "作答原文"}],
        form_responses=[{"id": RESPONSE, "user_id": STU, "form_id": FORM, "course_id": CID,
                         "responses": {"answers": {"q1": 4, "q2": "opt-a", "q3": "長文字 王小明"}, "na": []}}],
        forms=[{"id": FORM, "schema_json": {"questions": [
            {"id": "q1", "type": "scale"}, {"id": "q2", "type": "single"}, {"id": "q3", "type": "long"}]}}],
        course_members=[{"course_id": CID, "user_id": STU, "status": "active"}],
        stored_files=[{"id": FILE, "user_id": STU, "storage_path": "chat/x.docx"}],
        **{"problem_reports": [], "content_flags": [], "audit_logs": [], **extra},
    )


def report(db, **body):
    return pr.create_report(db, reporter_id=STU, is_staff=False, **{"category": "privacy", "description": "這則有問題", **body})


@pytest.fixture
def client():
    yield TestClient(main.app, raise_server_exceptions=False)
    main.app.dependency_overrides.pop(get_current_user, None)


def call(client, db, who, method, path, json=None, params=None):
    main.app.dependency_overrides[get_current_user] = lambda: who
    with patch.object(api, "get_supabase", return_value=db):
        return client.request(method, path, json=json, params=params)


# ── 回報 ─────────────────────────────────────────────────────────────────────

class TestCreate:

    def test_student_reports_own_message(self, client):
        db = make_db()
        res = call(client, db, STUDENT, "POST", "/api/problem-reports", {
            "category": "ai_response", "description": "機器人回答不恰當", "target_type": "chat_message",
            "target_id": BOT_MSG, "page": "/student/modules/m1?token=abc#x"})
        assert res.status_code == 201, res.text
        row = db.rows("problem_reports")[0]
        assert (row["reporter_id"], row["status"], row["target_id"], row["page"]) == (STU, "open", BOT_MSG, "/student/modules/m1")

    def test_description_with_pii_is_rejected(self, client):
        db = make_db()
        res = call(client, db, STUDENT, "POST", "/api/problem-reports",
                   {"category": "privacy", "description": "家長電話 0912-345-678 被看到了"})
        assert res.status_code == 400 and res.json()["detail"]["code"] == "PII_DETECTED"
        assert db.rows("problem_reports") == []

    @pytest.mark.parametrize("target", [OTHER_MSG, "a0000000-0000-4000-8000-0000000000ff"])
    def test_cannot_point_at_others_or_missing_content(self, target):
        with pytest.raises(pr.ReportError) as e:
            report(make_db(), target_type="chat_message", target_id=target)
        assert e.value.code == "TARGET_NOT_FOUND"

    def test_staff_can_point_at_any_content(self):
        db = make_db()
        pr.create_report(db, reporter_id=PROF.id, is_staff=True, category="content", description="要處理",
                         target_type="chat_message", target_id=OTHER_MSG)
        assert db.rows("problem_reports")[0]["target_id"] == OTHER_MSG

    def test_target_type_and_id_go_together(self):
        with pytest.raises(pr.ReportError) as e:
            report(make_db(), target_type="attempt")
        assert e.value.code == "INVALID_TARGET"

    def test_course_comes_from_form_response(self):
        db = make_db()
        report(db, target_type="form_response", target_id=RESPONSE)
        assert db.rows("problem_reports")[0]["course_id"] == CID

    def test_course_must_be_mine(self):
        db = make_db()
        member = lambda uid, cid: cid == CID  # noqa: E731
        report(db, course_id=CID, is_member=member)
        with pytest.raises(pr.ReportError) as e:
            report(db, course_id="c0000000-0000-4000-8000-0000000000bb", is_member=member)
        assert e.value.code == "COURSE_NOT_FOUND"

    def test_daily_limit(self):
        now = datetime(2026, 12, 14, 12, tzinfo=timezone.utc)
        db = make_db(problem_reports=[
            {"id": f"r{i}", "reporter_id": STU, "created_at": (now - timedelta(hours=1)).isoformat()}
            for i in range(pr.DAILY_LIMIT)])
        with pytest.raises(pr.ReportError) as e:
            report(db, now=now)
        assert e.value.status_code == 429
        # 超過 24 小時的不算
        report(db, now=now + timedelta(hours=24))

    def test_mine_lists_only_my_reports_with_resolution(self, client):
        db = make_db(problem_reports=[
            {"id": "r1", "reporter_id": STU, "category": "technical", "description": "打不開", "status": "resolved",
             "resolution_note": "已修好", "handled_by": PROF.id, "created_at": "2026-12-01"},
            {"id": "r2", "reporter_id": OTHER, "category": "technical", "description": "別人的", "status": "open",
             "created_at": "2026-12-02"}])
        data = call(client, db, STUDENT, "GET", "/api/problem-reports/mine").json()["data"]
        assert [r["id"] for r in data] == ["r1"] and data[0]["resolution_note"] == "已修好"
        assert "handled_by" not in data[0]

    def test_migration_missing_is_503(self, client):
        db = make_db()
        err = Exception("relation does not exist")
        err.code = "42P01"
        db.errors[("problem_reports", "select")] = err
        res = call(client, db, STUDENT, "POST", "/api/problem-reports", {"category": "technical", "description": "壞了"})
        assert res.status_code == 503 and res.json()["detail"]["code"] == "MIGRATION_REQUIRED"


# ── 管理者 ───────────────────────────────────────────────────────────────────

def reported(db, target_type, target_id):
    return pr.create_report(db, reporter_id=PROF.id, is_staff=True, category="privacy", description="有個資",
                            target_type=target_type, target_id=target_id)["id"]


def act(client, db, rid, action, who=PROF):
    return call(client, db, who, "POST", f"/api/admin/problem-reports/{rid}/actions", {"action": action})


RID = "f0000000-0000-4000-8000-000000000001"


class TestAdmin:

    @pytest.mark.parametrize("who", [STUDENT, ASSISTANT])
    def test_only_owner(self, client, who):
        db = make_db()
        assert call(client, db, who, "GET", "/api/admin/problem-reports").status_code == 403
        assert act(client, db, RID, "mask", who).status_code == 403

    def test_list_shows_preview_and_actions(self, client):
        db = make_db()
        reported(db, "chat_message", MSG)
        pr.create_report(db, reporter_id=STU, is_staff=False, category="technical", description="頁面打不開")
        data = call(client, db, PROF, "GET", "/api/admin/problem-reports", params={"category": "privacy"}).json()["data"]
        assert len(data) == 1
        target = data[0]["target"]
        assert "王小明" in target["preview"] and "王小明.docx" in target["preview"]
        assert data[0]["actions"] == ["mask", "exclude_research", "delete"]

    def test_mask_chat_message(self, client):
        db = make_db()
        rid = reported(db, "chat_message", MSG)
        res = act(client, db, rid, "mask")
        assert res.status_code == 200, res.text
        msg = next(m for m in db.rows("chat_messages") if m["id"] == MSG)
        assert msg["content"] == pr.MASKED_TEXT
        assert "王小明" not in str(msg["attachment"]) and "file_id" not in msg["attachment"]
        assert db.rows("stored_files") == []  # 原始檔一起刪
        flag = db.rows("content_flags")[0]
        assert flag["masked_at"] and flag["research_excluded"] is True
        data = res.json()["data"]
        assert data["status"] == "in_progress" and data["actions"] == ["delete"]
        assert db.rows("audit_logs")[0]["action"] == "problem_report.mask"

    def test_mask_attempt_keeps_ai_evaluation(self, client):
        db = make_db()
        rid = reported(db, "attempt", ATTEMPT)
        assert act(client, db, rid, "mask").status_code == 200
        attempt = db.rows("step_attempts")[0]
        assert (attempt["user_input_content"], attempt["structured_data"]) == (pr.MASKED_TEXT, {})
        assert db.rows("ai_evaluations")[0]["total_score"] == 80

    def test_mask_form_response_only_text_answers(self, client):
        db = make_db()
        rid = reported(db, "form_response", RESPONSE)
        act(client, db, rid, "mask")
        answers = db.rows("form_responses")[0]["responses"]["answers"]
        assert answers == {"q1": 4, "q2": "opt-a", "q3": pr.MASKED_TEXT}

    def test_exclude_and_include_research(self, client):
        db = make_db()
        rid = reported(db, "attempt", ATTEMPT)
        act(client, db, rid, "exclude_research")
        assert pr.excluded_ids(db)["attempt"] == {ATTEMPT}
        res = act(client, db, rid, "include_research")
        assert res.json()["data"]["actions"][:2] == ["mask", "exclude_research"]
        assert pr.excluded_ids(db)["attempt"] == set()
        assert db.rows("step_attempts")[0]["user_input_content"] == "作答原文"  # 排除不改內容

    def test_masked_content_cannot_go_back_to_research(self, client):
        db = make_db()
        rid = reported(db, "attempt", ATTEMPT)
        act(client, db, rid, "mask")
        res = act(client, db, rid, "include_research")
        assert res.status_code == 409 and res.json()["detail"]["code"] == "CONTENT_MASKED"

    def test_delete_only_chat_messages(self, client):
        db = make_db()
        rid = reported(db, "chat_message", MSG)
        assert act(client, db, rid, "delete").status_code == 200
        assert MSG not in {m["id"] for m in db.rows("chat_messages")}
        assert db.rows("stored_files") == []
        rid2 = reported(db, "attempt", ATTEMPT)
        res = act(client, db, rid2, "delete")
        assert res.status_code == 400 and res.json()["detail"]["code"] == "DELETE_NOT_ALLOWED"
        assert db.rows("step_attempts")

    def test_actions_need_a_target(self, client):
        db = make_db()
        rid = pr.create_report(db, reporter_id=STU, is_staff=False, category="technical", description="壞了")["id"]
        assert act(client, db, rid, "mask").json()["detail"]["code"] == "NO_TARGET"
        assert act(client, db, RID, "mask").status_code == 404

    def test_resolve_with_note(self, client):
        db = make_db()
        rid = reported(db, "chat_message", MSG)
        res = call(client, db, PROF, "PATCH", f"/api/admin/problem-reports/{rid}",
                   {"status": "resolved", "resolution_note": "已遮蔽並通知老師"})
        assert res.status_code == 200
        row = db.rows("problem_reports")[0]
        assert (row["status"], row["resolution_note"], row["handled_by"]) == ("resolved", "已遮蔽並通知老師", PROF.id)
        assert row["handled_at"]
        assert db.rows("audit_logs")[0]["action"] == "problem_report.update"
        assert call(client, db, PROF, "PATCH", f"/api/admin/problem-reports/{rid}", {}).status_code == 400


# ── 研究匯出、儀表板 ──────────────────────────────────────────────────────────

def post_export(kind, db, **body):
    main.app.dependency_overrides[get_current_user] = lambda: PROF
    try:
        with patch.object(export, "get_supabase", return_value=db):
            return TestClient(main.app).post(f"/api/export/{kind}", json={"course_id": COURSE, **body})
    finally:
        main.app.dependency_overrides.pop(get_current_user, None)


class TestResearchExport:

    def test_excluded_attempt_and_its_evaluation_message_are_skipped(self):
        db = chat_db()
        db.tables["content_flags"] = [{"target_type": "attempt", "target_id": "a-u-agree-2-1", "research_excluded": True},
                                      {"target_type": "chat_message", "target_id": "m1", "research_excluded": True}]
        attempts = rows_of(post_export("research", db))
        assert len(attempts) == 2  # 原本 3 筆，排除 1 筆
        chat = rows_of(post_export("research", db, dataset="chat_messages"))
        assert [r["role"] for r in chat] == ["bot"]  # m1 排除、m3 是被排除作答的評分訊息
        # 教學用照常
        assert len(rows_of(post_export("teaching", db))) > len(attempts)

    def test_excluded_form_response_is_skipped(self):
        db = form_db()
        db.tables["content_flags"] = [{"target_type": "form_response", "target_id": "r1", "research_excluded": True}]
        rows = rows_of(post_export("research", db, dataset="form_responses"))
        assert all(r["form_skipped"] == "True" for r in rows)  # 只剩略過的 r2

    def test_flags_not_excluded_are_ignored(self):
        db = chat_db()
        db.tables["content_flags"] = [{"target_type": "attempt", "target_id": "a-u-agree-2-1", "research_excluded": False}]
        assert len(rows_of(post_export("research", db))) == 3


class TestDashboard:

    def test_course_summary_counts_unresolved(self):
        db = make_db(problem_reports=[
            {"id": "r1", "course_id": CID, "category": "privacy", "description": "x" * 200, "status": "open", "created_at": "2026-12-02"},
            {"id": "r2", "course_id": CID, "category": "technical", "description": "壞了", "status": "in_progress", "created_at": "2026-12-01"},
            {"id": "r3", "course_id": CID, "category": "technical", "description": "好了", "status": "resolved", "created_at": "2026-12-03"},
            {"id": "r4", "course_id": "other", "category": "content", "description": "別課", "status": "open", "created_at": "2026-12-03"},
        ])
        s = pr.course_summary(db, CID)
        assert (s["available"], s["count"]) == (True, 2)
        assert s["by_category"]["privacy"] == 1 and s["by_category"]["technical"] == 1
        assert [i["id"] for i in s["items"]] == ["r1", "r2"] and len(s["items"][0]["description"]) == 80

    def test_course_summary_without_migration(self):
        db = make_db()
        err = Exception("missing")
        err.code = "PGRST205"
        db.errors[("problem_reports", "select")] = err
        assert pr.course_summary(db, CID) == {"available": False}
