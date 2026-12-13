"""
單元測試：老師首頁儀表板統計 API (api/dashboard.py，#93)

用記憶體版資料庫（tests/inmemory_db.py），和學習監控、複核佇列共用同一份資料：
  - 權限：限教師端，學生 403；課程不存在 404
  - 待複核、低信心、未完成、最近完成、常見錯誤、待審核申請、本月 AI 費用
  - 老師自己試做的作答不算進全班統計
  - 只讀：不寫入任何資料表
  - 還沒跑 025／028 時，那一塊回 null，不擋整個儀表板
"""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main
from api import admin, dashboard, review
from api.dashboard import common_errors, incomplete_summary, pending_summary
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB
from tests.test_admin_api import (
    AMY, BEN, COURSE, MOD, PROFESSOR, S1, S2, STEP_1, STEP_2, STEP_OFF, STUDENT, attempt, make_db,
)

PROF_ID = "prof-1"


def with_review_fields(row: dict, *, name: str, role: str = "student", errors=None) -> dict:
    """複核佇列需要的巢狀欄位（profiles、module_steps）與錯誤標記"""
    step = {s["id"]: s for s in (STEP_1, STEP_2, STEP_OFF)}[row["step_id"]]
    row["profiles"] = {"full_name": name, "role": role}
    row["module_steps"] = dict(step)
    if errors is not None and row["ai_evaluations"]:
        row["ai_evaluations"][0]["detected_errors"] = errors
    return row


ERR_GOAL = {"code": "goal_vague", "label": "目標不具體"}
ERR_DATA = {"code": "no_baseline", "label": "缺少起點資料"}


def sample_db() -> InMemoryDB:
    attempts = [
        # 王小美：步驟1 通過（最近完成）、步驟2 AI 信心不足待複核
        with_review_fields(attempt(AMY, S1, 1, score=85, status="passed", at="2026-12-10T09:00:00Z"),
                           name="王小美", errors=[ERR_GOAL]),
        with_review_fields(attempt(AMY, S2, 1, score=60, low_confidence=True, at="2026-12-11T09:00:00Z"),
                           name="王小美", errors=[ERR_GOAL, ERR_DATA, ERR_GOAL]),
        # 李小斌：步驟1 沒過
        with_review_fields(attempt(BEN, S1, 1, score=50, at="2026-12-09T09:00:00Z"),
                           name="李小斌", errors=[ERR_DATA]),
        # 教授自己試做：不算進統計
        with_review_fields(attempt(PROF_ID, S1, 1, score=95, status="passed", at="2026-12-11T10:00:00Z"),
                           name="吳教授", role="owner", errors=[ERR_GOAL]),
    ]
    db = make_db(attempts=attempts)
    db.tables["tool_permissions"] = [{"id": "p1", "status": "pending"}, {"id": "p2", "status": "approved"}]
    db.tables["courses"][0]["monthly_ai_budget_usd"] = 10
    db.rpc_handlers["ai_usage_total"] = lambda _db, **params: 2.5
    return db


@pytest.fixture(autouse=True)
def logged_in_professor():
    main.app.dependency_overrides[get_current_user] = lambda: PROFESSOR
    yield
    main.app.dependency_overrides.pop(get_current_user, None)


def get_dashboard(db, course_id=COURSE):
    client = TestClient(main.app, raise_server_exceptions=False)
    with patch.object(admin, "get_supabase", return_value=db), \
         patch.object(review, "get_supabase", return_value=db), \
         patch.object(dashboard, "get_supabase", return_value=db):
        return client.get(f"/api/review/dashboard?course_id={course_id}")


class TestPermissions:

    def test_student_is_forbidden(self):
        main.app.dependency_overrides[get_current_user] = lambda: STUDENT
        res = get_dashboard(sample_db())
        assert res.status_code == 403

    def test_unknown_course_is_404(self):
        res = get_dashboard(sample_db(), course_id="c0000000-0000-4000-8000-0000000000ee")
        assert res.status_code == 404
        assert res.json()["detail"]["code"] == "COURSE_NOT_FOUND"

    def test_course_id_is_required(self):
        client = TestClient(main.app, raise_server_exceptions=False)
        assert client.get("/api/review/dashboard").status_code == 422


class TestDashboard:

    def test_full_payload(self):
        res = get_dashboard(sample_db())
        assert res.status_code == 200
        data = res.json()["data"]

        assert data["student_count"] == 2

        pending = data["pending_reviews"]
        # 學生有 AI 初評、還沒有教師判定的三筆（和 /api/review/pending 一致）；教授試做的不列
        assert pending["count"] == 3
        assert pending["low_confidence"] == 1
        assert pending["items"][0]["student_name"] == "王小美"
        assert "low_confidence" in pending["items"][0]["review_reasons"]

        low = data["low_confidence"]
        assert low["count"] == 1
        assert low["items"][0]["step_title"] == "步驟2 功能性現況"

        incomplete = data["incomplete_tasks"]
        assert incomplete["count"] == 2  # 兩位學生都還沒通過全部必修
        assert incomplete["students"] == 2
        assert incomplete["by_module"][0]["module_id"] == MOD

        recent = data["recent_completions"]
        assert len(recent) == 1  # 教授試做通過的不算
        assert recent[0]["student_name"] == "王小美"
        assert recent[0]["step_title"] == "步驟1 案例整理"

        errors = data["common_errors"]
        assert [e["code"] for e in errors] == ["goal_vague", "no_baseline"]
        goal = errors[0]
        assert goal["count"] == 2 and goal["students"] == 1  # 同一次作答標兩次只算一次
        assert goal["rate"] == round(2 / 3, 3)  # 3 次有評分的學生作答
        assert errors[1]["students"] == 2

        assert data["pending_requests"] == {"course_joins": 1, "module_requests": 1}
        assert data["ai_usage"]["month_cost_usd"] == 2.5
        assert data["ai_usage"]["budget"]["budget_usd"] == 10

        assert data["problem_reports"]["available"] is True and data["problem_reports"]["count"] == 0  # #91：沒有回報
        assert data["suspected_pii"] == {"available": False}

    def test_read_only(self):
        db = sample_db()
        get_dashboard(db)
        assert all(op == "select" for _, op, _ in db.calls)

    def test_missing_migrations_do_not_break_dashboard(self):
        db = sample_db()
        db.errors[("rpc", "ai_usage_total")] = Exception("function ai_usage_total does not exist")
        db.errors[("tool_permissions", "select")] = Exception("relation tool_permissions does not exist")
        res = get_dashboard(db)
        assert res.status_code == 200
        data = res.json()["data"]
        assert data["ai_usage"] is None
        assert data["pending_requests"]["module_requests"] is None
        assert data["pending_requests"]["course_joins"] == 1

    def test_empty_course(self):
        res = get_dashboard(make_db(attempts=[]))
        assert res.status_code == 200
        data = res.json()["data"]
        assert data["pending_reviews"]["count"] == 0
        assert data["recent_completions"] == []
        assert data["common_errors"] == []


class TestHelpers:

    def test_pending_summary_caps_items(self):
        items = [{"submission_id": str(i), "review_reasons": ["low_confidence"] if i % 2 else []}
                 for i in range(12)]
        pending, low = pending_summary(items)
        assert pending["count"] == 12 and len(pending["items"]) == 5
        assert low["count"] == 6 and len(low["items"]) == 5

    def test_incomplete_skips_unpublished_and_finished(self):
        modules = [
            {"module_id": "m1", "title": "A", "is_published": True, "students": [
                {"user_id": "u1", "required_passed": 2, "required_total": 2},
                {"user_id": "u2", "required_passed": 1, "required_total": 2},
            ]},
            {"module_id": "m2", "title": "草稿", "is_published": False, "students": [
                {"user_id": "u1", "required_passed": 0, "required_total": 3},
            ]},
        ]
        result = incomplete_summary(modules)
        assert result["count"] == 1 and result["students"] == 1
        assert [m["module_id"] for m in result["by_module"]] == ["m1"]

    def test_common_errors_ignores_unevaluated_and_blank(self):
        attempts = [
            {"user_id": "u1", "ai_evaluations": []},
            {"user_id": "u1", "ai_evaluations": [{"detected_errors": [{"code": ""}, {"label": "只有名稱"}]}]},
            {"user_id": "u2", "ai_evaluations": {"detected_errors": None}},
        ]
        result = common_errors(attempts)
        assert result == [{"code": "只有名稱", "label": "只有名稱", "count": 1, "students": 1, "rate": 0.5}]
