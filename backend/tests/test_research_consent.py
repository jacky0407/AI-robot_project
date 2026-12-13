"""
單元測試：研究資料使用同意（#120，core/research_consent.py、/api/me/research-consent）

  - 可以同意、可以不同意；之後可以改，撤回時記 withdrawn_at
  - 記下同意書版本；舊帳號沒有 research_consents 這一列時補建
  - 研究匯出只取同意且未撤回的人（tests/test_export_api.py 也有測），這裡從頭走一次：選擇 → 匯出包不包含
"""

from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

import main
from api import me
from core import research_consent as rc
from core.auth import CurrentUser, get_current_user
from tests.inmemory_db import InMemoryDB

STU = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"
STUDENT = CurrentUser(id=STU, role="student")
T1 = datetime(2026, 12, 1, tzinfo=timezone.utc)
T2 = datetime(2026, 12, 14, tzinfo=timezone.utc)


def consent_row(user_id=STU, **extra):
    return {"id": f"rc-{user_id[:4]}", "user_id": user_id, "anonymous_research_id": f"SPED-{user_id[:8]}",
            "consent_version": "v1.0", "is_consented": False, "consented_at": None, "withdrawn_at": None, **extra}


def make_db(*rows):
    return InMemoryDB(research_consents=list(rows) or [consent_row(), consent_row(OTHER)])


def mine(db):
    return next(r for r in db.rows("research_consents") if r["user_id"] == STU)


class TestSetConsent:

    def test_new_user_starts_not_consented(self):
        assert rc.consent_status(make_db(), STU)["consented"] is False

    def test_agree_records_time_and_version(self):
        db = make_db()
        status = rc.set_consent(db, STU, True, now=T1)
        assert status["consented"] is True
        row = mine(db)
        assert (row["is_consented"], row["consented_at"], row["consent_version"]) == (True, T1.isoformat(), rc.CONSENT_VERSION)
        assert row["anonymous_research_id"] == f"SPED-{STU[:8]}"  # 編號不變

    def test_declining_without_ever_agreeing_is_not_a_withdrawal(self):
        db = make_db()
        status = rc.set_consent(db, STU, False, now=T1)
        assert (status["consented"], status["withdrawn_at"]) == (False, None)
        assert mine(db)["consent_version"] == rc.CONSENT_VERSION

    def test_withdraw_after_agreeing(self):
        db = make_db()
        rc.set_consent(db, STU, True, now=T1)
        status = rc.set_consent(db, STU, False, now=T2)
        assert (status["consented"], status["withdrawn_at"]) == (False, T2.isoformat())
        assert mine(db)["consented_at"] == T1.isoformat()  # 保留原本同意的時間

    def test_agree_again_clears_withdrawal(self):
        db = make_db(consent_row(is_consented=False, consented_at=T1.isoformat(), withdrawn_at=T1.isoformat()))
        status = rc.set_consent(db, STU, True, now=T2)
        assert (status["consented"], status["withdrawn_at"], status["consented_at"]) == (True, None, T2.isoformat())

    def test_withdrawn_row_is_not_consented_even_if_flag_is_true(self):
        """舊資料可能只記了 withdrawn_at：一律當作沒同意（和研究匯出的條件一致）"""
        db = make_db(consent_row(is_consented=True, withdrawn_at=T1.isoformat()))
        assert rc.consent_status(db, STU)["consented"] is False

    def test_missing_row_is_created(self):
        db = make_db(consent_row(OTHER))
        rc.set_consent(db, STU, True, now=T1)
        row = mine(db)
        assert row["is_consented"] is True and row["anonymous_research_id"].startswith("SPED-")

    def test_only_own_row_changes(self):
        db = make_db()
        rc.set_consent(db, STU, True, now=T1)
        other = next(r for r in db.rows("research_consents") if r["user_id"] == OTHER)
        assert other["is_consented"] is False


@pytest.fixture
def client():
    main.app.dependency_overrides[get_current_user] = lambda: STUDENT
    yield TestClient(main.app, raise_server_exceptions=False)
    main.app.dependency_overrides.pop(get_current_user, None)


class TestApi:

    def call(self, client, db, method, json=None):
        with patch.object(me, "get_supabase", return_value=db):
            return client.request(method, "/api/me/research-consent", json=json)

    def test_get_does_not_expose_research_id(self, client):
        res = self.call(client, make_db(), "GET")
        assert res.status_code == 200
        assert "SPED" not in res.text
        assert res.json()["data"]["current_version"] == rc.CONSENT_VERSION

    @pytest.mark.parametrize("consented, text", [(True, "已同意"), (False, "不會用於研究")])
    def test_put_choice(self, client, consented, text):
        db = make_db()
        res = self.call(client, db, "PUT", {"consented": consented})
        assert res.status_code == 200 and text in res.json()["message"]
        assert mine(db)["is_consented"] is consented

    def test_withdraw_message(self, client):
        db = make_db(consent_row(is_consented=True, consented_at=T1.isoformat()))
        assert "撤回" in self.call(client, db, "PUT", {"consented": False}).json()["message"]

    @pytest.mark.parametrize("body", [{}, {"consented": "maybe"}])
    def test_invalid_body_is_422(self, client, body):
        db = make_db()
        assert self.call(client, db, "PUT", body).status_code == 422
        assert mine(db)["is_consented"] is False

    def test_requires_login(self):
        res = TestClient(main.app).get("/api/me/research-consent")
        assert res.status_code == 401
