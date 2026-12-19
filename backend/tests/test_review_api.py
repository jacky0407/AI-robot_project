"""
單元測試：教師複核 API (api/review.py)

測試策略：
  - 用 FakeSupabase 取代真實資料庫，不連線、不寫入
  - 重點：AI 初評的訊號（信心值、escalate、強制審核點）要讓老師看得到，
    且教師判定永遠不覆蓋 ai_evaluations
"""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

import main
from api import review
from core.auth import CurrentUser, get_current_user

# 預設以這位老師登入（dependency_overrides，不經過真正的 token 驗證，見 test_auth.py）
TEACHER = CurrentUser(id="teacher-1", role="owner")
STUDENT = CurrentUser(id="student-1", role="student")


@pytest.fixture(autouse=True)
def logged_in_teacher():
    main.app.dependency_overrides[get_current_user] = lambda: TEACHER
    yield
    main.app.dependency_overrides.pop(get_current_user, None)


class FakeResult:
    def __init__(self, data):
        self.data = data


class FakeQuery:
    def __init__(self, table: str, db: "FakeSupabase"):
        self.table = table
        self.db = db
        self.op = None
        self.payload = None
        self.selected = ""
        self.filters: list[tuple] = []

    def select(self, *args, **kwargs):
        self.op = "select"
        self.selected = args[0] if args else ""
        return self

    def insert(self, payload, **kwargs):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload, **kwargs):
        self.op, self.payload = "update", payload
        return self

    def eq(self, column, value):
        self.filters.append((column, value))
        return self

    def order(self, *args, **kwargs):
        return self

    def execute(self):
        self.db.calls.append({"table": self.table, "op": self.op, "selected": self.selected,
                              "payload": self.payload, "filters": self.filters})
        # 模擬還沒跑 migration 003 的資料庫：選 tutor_action 會被 PostgREST 拒絕
        if self.db.without_tutor_action and "tutor_action" in self.selected:
            raise APIError({"code": "42703", "details": None, "hint": None,
                            "message": "column step_attempts.tutor_action does not exist"})
        return FakeResult(self.db.responses.get((self.table, self.op), []))


class FakeSupabase:
    def __init__(self, responses: dict, *, without_tutor_action: bool = False):
        self.responses = responses
        self.without_tutor_action = without_tutor_action
        self.calls: list[dict] = []

    def table(self, name):
        return FakeQuery(name, self)

    def find(self, table, op):
        return [c for c in self.calls if c["table"] == table and c["op"] == op]


def attempt(attempt_id, *, evaluation=None, reviews=None, tutor_action="evaluate",
            require_review=False, status="revision_required", user_id="student-1", module_id="module-1"):
    return {
        "id": attempt_id,
        "created_at": "2026-10-01T00:00:00Z",
        "status": status,
        "attempt_number": 1,
        "user_id": user_id,
        "user_input_content": "作答",
        "tutor_action": tutor_action,
        "profiles": {"full_name": "測試學生", "email": "s@example.com"},
        "module_steps": {"module_id": module_id, "step_title": "步驟1", "tool_id": "tool-1",
                         "require_teacher_review": require_review,
                         "ai_tools": {"title": "教練"}},
        "ai_evaluations": [evaluation] if evaluation else [],
        "teacher_reviews": reviews or [],
    }


EVAL_OK = {"id": "e1", "total_score": 80, "feedback_text": "好",
           "confidence": 0.9, "needs_teacher_review": False}
EVAL_UNSURE = {"id": "e2", "total_score": 55, "feedback_text": "?",
               "confidence": 0.4, "needs_teacher_review": True}


def get(path, fake_db, **params):
    client = TestClient(main.app)
    with patch.object(review, "get_supabase", return_value=fake_db):
        return client.get(path, params=params)


def post(path, fake_db, body):
    client = TestClient(main.app)
    with patch.object(review, "get_supabase", return_value=fake_db):
        return client.post(path, json=body)


# ──────────────────────────────────────────
# GET /api/review/pending
# ──────────────────────────────────────────

class TestPendingQueue:

    def test_escalated_attempt_without_evaluation_is_listed(self):
        """
        回歸：TutorAgent 建議找老師時不評分，沒有 ai_evaluations，
        舊版佇列只列有 AI 初評的作答 → 最需要老師的學生反而看不到。
        """
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-esc", tutor_action="escalate"),
        ]})
        data = get("/api/review/pending", db).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-esc"]
        assert data[0]["review_reasons"] == ["escalated"]
        assert data[0]["ai_total_score"] is None

    def test_hint_only_attempt_is_not_listed(self):
        """只拿到提示、沒評分也沒轉介的作答不需要老師處理"""
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-hint", tutor_action="give_hint"),
        ]})
        assert get("/api/review/pending", db).json()["data"] == []

    def test_reviewed_attempt_is_not_listed(self):
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-done", evaluation=EVAL_OK, reviews=[{"id": "r1"}]),
            attempt("a-esc-done", tutor_action="escalate", reviews=[{"id": "r2"}]),
        ]})
        assert get("/api/review/pending", db).json()["data"] == []

    def test_low_confidence_and_required_step_are_flagged_and_sorted_first(self):
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-normal", evaluation=EVAL_OK),               # 最新，但沒有旗標
            attempt("a-unsure", evaluation=EVAL_UNSURE),
            attempt("a-required", evaluation=EVAL_OK, require_review=True),
        ]})
        data = get("/api/review/pending", db).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-unsure", "a-required", "a-normal"]
        assert data[0]["review_reasons"] == ["low_confidence"]
        assert data[0]["ai_confidence"] == 0.4
        assert data[1]["review_reasons"] == ["step_requires_review"]
        assert data[2]["review_reasons"] == []

    def test_works_before_migration_003(self):
        """
        回歸（實測發現）：資料庫還沒有 tutor_action 欄位時，整個待複核清單回 500。
        應退回不含 tutor_action 的查詢，佇列照常運作。
        """
        row = attempt("a-unsure", evaluation=EVAL_UNSURE)
        del row["tutor_action"]
        db = FakeSupabase({("step_attempts", "select"): [row]}, without_tutor_action=True)

        res = get("/api/review/pending", db)

        assert res.status_code == 200
        assert [d["submission_id"] for d in res.json()["data"]] == ["a-unsure"]
        assert "tutor_action" not in db.calls[-1]["selected"]

    def test_needs_attention_filter_still_works(self):
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-pass", evaluation=EVAL_OK, status="passed"),
            attempt("a-fail", evaluation=EVAL_UNSURE),
        ]})
        data = get("/api/review/pending", db, needs_attention=True).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-fail"]


    def test_course_filter_keeps_only_course_modules_and_active_members(self):
        """依課程篩選：模組要指派給這門課、作答者要是這門課 active 的成員"""
        db = FakeSupabase({
            ("step_attempts", "select"): [
                attempt("a-in", evaluation=EVAL_OK),
                attempt("a-other-module", evaluation=EVAL_OK, module_id="module-9"),
                attempt("a-other-student", evaluation=EVAL_OK, user_id="student-9"),
            ],
            ("course_modules", "select"): [{"module_id": "module-1"}],
            ("course_members", "select"): [{"user_id": "student-1"}],
        })
        data = get("/api/review/pending", db, course_id="course-1").json()["data"]

        assert [d["submission_id"] for d in data] == ["a-in"]
        members_call = db.find("course_members", "select")[0]
        assert ("course_id", "course-1") in members_call["filters"]
        assert ("status", "active") in members_call["filters"]

    def test_course_without_modules_returns_empty(self):
        db = FakeSupabase({
            ("step_attempts", "select"): [attempt("a-1", evaluation=EVAL_OK)],
            ("course_modules", "select"): [],
            ("course_members", "select"): [{"user_id": "student-1"}],
        })
        assert get("/api/review/pending", db, course_id="course-1").json()["data"] == []

    @pytest.mark.parametrize("role", ["owner", "assistant"])
    def test_staff_attempts_are_not_listed(self, role):
        """教師在學生端試做的作答（#118）不進待複核清單，學生的照常列出"""
        staff = attempt("a-staff", evaluation=EVAL_UNSURE, user_id="teacher-2")
        staff["profiles"]["role"] = role
        student = attempt("a-student", evaluation=EVAL_OK)
        student["profiles"]["role"] = "student"
        db = FakeSupabase({("step_attempts", "select"): [staff, student]})

        data = get("/api/review/pending", db).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-student"]
        assert "role" in db.find("step_attempts", "select")[0]["selected"]

    def test_staff_attempt_waiting_for_teacher_pass_is_listed(self):
        """「老師複核後才通過」的關卡要有人複核，試做的老師才能往下一關；標明是老師試做"""
        staff = attempt("a-staff", status="submitted", user_id="teacher-2")
        staff["profiles"]["role"] = "owner"
        staff["module_steps"]["pass_mode"] = "teacher_review"
        db = FakeSupabase({("step_attempts", "select"): [staff]})

        data = get("/api/review/pending", db).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-staff"]
        assert data[0]["student"]["is_staff"] is True
        assert data[0]["review_reasons"] == ["awaiting_teacher_pass"]

    def test_staff_attempts_are_not_listed_when_filtered_by_course(self):
        """教師用邀請碼加入課程後也是 active 成員，依課程篩選時一樣要排除"""
        staff = attempt("a-staff", tutor_action="escalate", user_id="teacher-2")
        staff["profiles"]["role"] = "owner"
        db = FakeSupabase({
            ("step_attempts", "select"): [staff],
            ("course_modules", "select"): [{"module_id": "module-1"}],
            ("course_members", "select"): [{"user_id": "teacher-2"}],
        })
        assert get("/api/review/pending", db, course_id="course-1").json()["data"] == []

    def test_without_course_id_does_not_query_courses(self):
        db = FakeSupabase({("step_attempts", "select"): [attempt("a-1", evaluation=EVAL_OK)]})
        data = get("/api/review/pending", db).json()["data"]

        assert [d["submission_id"] for d in data] == ["a-1"]
        assert db.find("course_modules", "select") == []


# ──────────────────────────────────────────
# GET /api/review/submissions/{id}
# ──────────────────────────────────────────

class TestSubmissionDetail:

    def test_detail_includes_ai_signals(self):
        evaluation = {**EVAL_UNSURE, "dimension_scores": [], "evidence_text": "",
                      "detected_errors": [{"code": "diagnosis_only"}]}
        row = attempt("a1", evaluation=evaluation, require_review=True)
        row["module_steps"]["pass_score"] = 70
        db = FakeSupabase({("step_attempts", "select"): [row]})

        data = get("/api/review/submissions/a1", db).json()["data"]

        assert data["ai_evaluation"]["confidence"] == 0.4
        assert data["ai_evaluation"]["needs_teacher_review"] is True
        assert data["ai_evaluation"]["detected_errors"] == [{"code": "diagnosis_only"}]
        assert data["step"]["require_teacher_review"] is True
        assert data["tutor_action"] == "evaluate"

    def test_detail_without_evaluation_has_safe_defaults(self):
        db = FakeSupabase({("step_attempts", "select"): [
            attempt("a-esc", tutor_action="escalate"),
        ]})
        data = get("/api/review/submissions/a-esc", db).json()["data"]

        assert data["ai_evaluation"]["total_score"] is None
        assert data["ai_evaluation"]["detected_errors"] == []
        assert data["ai_evaluation"]["needs_teacher_review"] is False

    def test_detail_lists_chat_attachments_before_submission(self):
        row = {**attempt("a1", evaluation=EVAL_OK), "step_id": "step-1"}
        db = FakeSupabase({
            ("step_attempts", "select"): [row],
            ("chat_messages", "select"): [
                {"id": "m1", "attachment": {"name": "觀察紀錄.docx", "chars": 1200, "file_id": "f1", "text": "全文"},
                 "created_at": "2026-09-30T23:00:00Z"},
                {"id": "m2", "attachment": None, "created_at": "2026-09-30T23:10:00Z"},
                {"id": "m3", "attachment": {"name": "之後才附.pdf", "file_id": "f3"}, "created_at": "2026-10-01T01:00:00Z"},
            ],
        })
        data = get("/api/review/submissions/a1", db).json()["data"]

        assert data["attachments"] == [{"message_id": "m1", "name": "觀察紀錄.docx", "chars": 1200,
                                        "file_id": "f1", "created_at": "2026-09-30T23:00:00Z"}]
        # 只查這位學生、這個關卡、學生自己的訊息；不回取出的文字
        call = db.find("chat_messages", "select")[0]
        assert ("user_id", "student-1") in call["filters"] and ("step_id", "step-1") in call["filters"]
        assert ("role", "student") in call["filters"]
        assert "text" not in data["attachments"][0]

    def test_detail_without_step_id_has_no_attachments(self):
        db = FakeSupabase({("step_attempts", "select"): [attempt("a1")]})
        data = get("/api/review/submissions/a1", db).json()["data"]
        assert data["attachments"] == []
        assert db.find("chat_messages", "select") == []

    def test_missing_submission_returns_404(self):
        db = FakeSupabase({("step_attempts", "select"): []})
        assert get("/api/review/submissions/nope", db).status_code == 404


# ──────────────────────────────────────────
# POST /api/review/submissions/{id}/judge
# ──────────────────────────────────────────

class TestJudge:

    BODY = {"decision": "override", "final_score": 85, "final_feedback": "寫得很具體"}

    def test_judge_writes_teacher_review_and_never_touches_ai_evaluations(self):
        db = FakeSupabase({
            ("step_attempts", "select"): [{"id": "a1"}],
            ("teacher_reviews", "insert"): [{"id": "r1", "decision": "override"}],
        })
        res = post("/api/review/submissions/a1/judge", db, self.BODY)

        assert res.status_code == 201
        assert db.find("teacher_reviews", "insert")[0]["payload"]["final_score"] == 85
        assert db.find("ai_evaluations", "update") == []
        assert db.find("ai_evaluations", "insert") == []

    def test_invalid_decision_is_rejected(self):
        db = FakeSupabase({})
        res = post("/api/review/submissions/a1/judge", db,
                   {**self.BODY, "decision": "approve"})

        assert res.status_code == 400
        assert res.json()["detail"]["code"] == "INVALID_DECISION"
        assert db.calls == []

    @pytest.mark.parametrize("score", [5040, 101, -1])
    def test_out_of_range_score_is_rejected(self, score):
        """測試報告 2026-11-02 #7：前端預填 50 再輸入 40 變成 5040，後端不能照存"""
        db = FakeSupabase({})
        res = post("/api/review/submissions/a1/judge", db, {**self.BODY, "final_score": score})

        assert res.status_code == 422
        assert db.calls == []

    @pytest.mark.parametrize("score", [0, 100, None])
    def test_boundary_scores_are_accepted(self, score):
        db = FakeSupabase({
            ("step_attempts", "select"): [{"id": "a1"}],
            ("teacher_reviews", "insert"): [{"id": "r1"}],
        })
        res = post("/api/review/submissions/a1/judge", db, {**self.BODY, "final_score": score})

        assert res.status_code == 201

    def test_request_retry_sets_revision_required(self):
        db = FakeSupabase({
            ("step_attempts", "select"): [{"id": "a1"}],
            ("teacher_reviews", "insert"): [{"id": "r1"}],
        })
        post("/api/review/submissions/a1/judge", db,
             {**self.BODY, "decision": "request_retry"})

        assert db.find("step_attempts", "update")[0]["payload"] == {"status": "revision_required"}

    def test_teacher_id_comes_from_token_not_body(self):
        """舊前端仍會在 body 送 teacher_id；不能用它冒用別位老師的名義寫判定"""
        db = FakeSupabase({
            ("step_attempts", "select"): [{"id": "a1"}],
            ("teacher_reviews", "insert"): [{"id": "r1"}],
        })
        res = post("/api/review/submissions/a1/judge", db,
                   {**self.BODY, "teacher_id": "someone-else"})

        assert res.status_code == 201
        assert db.find("teacher_reviews", "insert")[0]["payload"]["teacher_id"] == TEACHER.id


# ──────────────────────────────────────────
# 權限：只限教師端
# ──────────────────────────────────────────

REVIEW_ENDPOINTS = [
    ("get", "/api/review/pending"),
    ("get", "/api/review/submissions/a1"),
    ("post", "/api/review/submissions/a1/judge"),
]


class TestPermissions:

    @pytest.mark.parametrize("method, path", REVIEW_ENDPOINTS)
    def test_student_gets_403_and_never_touches_db(self, method, path):
        main.app.dependency_overrides[get_current_user] = lambda: STUDENT
        db = FakeSupabase({})
        client = TestClient(main.app)
        with patch.object(review, "get_supabase", return_value=db):
            res = client.request(method, path, json=TestJudge.BODY)

        assert res.status_code == 403
        assert res.json()["detail"]["code"] == "PERMISSION_DENIED"
        assert db.calls == []

    @pytest.mark.parametrize("method, path", REVIEW_ENDPOINTS)
    def test_without_token_returns_401(self, method, path):
        main.app.dependency_overrides.pop(get_current_user, None)
        db = FakeSupabase({})
        client = TestClient(main.app)
        with patch.object(review, "get_supabase", return_value=db):
            res = client.request(method, path, json=TestJudge.BODY)

        assert res.status_code == 401
        assert db.calls == []

    def test_assistant_can_review(self):
        main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id="ta-1", role="assistant")
        res = get("/api/review/pending", FakeSupabase({}))

        assert res.status_code == 200
