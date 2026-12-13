"""
研究資料使用同意（#120，11/30 會議第 4 項；需求說明書 PRI-004）

可以不同意：不同意的人照常使用所有功能，只是資料不放進研究用匯出（api/export.py 只取同意且未撤回的人）。
之後可以在個人資料頁改變心意：
    同意      is_consented = true，記 consented_at，清掉 withdrawn_at
    不同意    is_consented = false；之前同意過的記 withdrawn_at（撤回），從沒同意過的不記
    兩種都記下當時看到的同意書版本 consent_version

research_consents 是註冊時由觸發器建立（含匿名研究編號）；舊帳號沒有這一列時在這裡補建。
只給後端讀寫（service_role），學生透過 /api/me/research-consent。
"""

import uuid
from datetime import datetime, timezone
from typing import Optional

# 同意書文字的版本：老師給新版文字後，前端換文字、這裡改版本（之前的人記的是舊版本）
CONSENT_VERSION = "v1.1"

FIELDS = "id, user_id, anonymous_research_id, consent_version, is_consented, consented_at, withdrawn_at"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _status(row: Optional[dict]) -> dict:
    """回給本人看的狀態；不含匿名研究編號（研究者對照用，本人不需要）"""
    row = row or {}
    return {
        "consented": bool(row.get("is_consented")) and not row.get("withdrawn_at"),
        "consent_version": row.get("consent_version"),
        "consented_at": row.get("consented_at"),
        "withdrawn_at": row.get("withdrawn_at"),
        "current_version": CONSENT_VERSION,
    }


def _row(db, user_id: str) -> Optional[dict]:
    rows = db.table("research_consents").select(FIELDS).eq("user_id", user_id).limit(1).execute().data
    return rows[0] if rows else None


def consent_status(db, user_id: str) -> dict:
    return _status(_row(db, user_id))


def set_consent(db, user_id: str, consented: bool, now: Optional[datetime] = None) -> dict:
    now_iso = (now or _now()).isoformat()
    row = _row(db, user_id)
    was_consented = bool(row and row.get("is_consented") and not row.get("withdrawn_at"))

    changes: dict = {"is_consented": consented, "consent_version": CONSENT_VERSION}
    if consented:
        changes.update(consented_at=now_iso, withdrawn_at=None)
    elif was_consented:
        changes["withdrawn_at"] = now_iso

    if row is None:
        saved = db.table("research_consents").insert({
            "user_id": user_id,
            # 與註冊觸發器（migrations/014）相同的格式
            "anonymous_research_id": f"SPED-{uuid.uuid4().hex[:8]}",
            **changes,
        }).execute().data
    else:
        saved = db.table("research_consents").update(changes).eq("id", row["id"]).execute().data
    return _status(saved[0] if saved else {**(row or {}), **changes})
