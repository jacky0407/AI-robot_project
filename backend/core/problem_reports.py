"""
問題回報與管理者處理（#91，migration 037；需求說明書 PRI-003、學生端「問題回報」）

回報（任何登入者）：
  - 類別：technical 技術問題、content 內容問題、privacy 個資、ai_response AI 不當回覆
  - 可以指出是哪一則：chat_message（聊天訊息）、attempt（作答）、form_response（表單填答）
    學生只能指自己的（聊天訊息的 user_id 是那段對話的學生，所以機器人回覆也算自己的）；教師端可以指任何一則
  - 說明文字送出前過個資檢查（core/privacy.detect_pii）：有個資就擋下，請改用「指出是哪一則」

管理者處理（只限教授）：
  - mask             遮蔽：原文換成 MASKED_TEXT（不能復原），附檔一併刪除，並排除研究匯出
  - exclude_research 排除研究匯出；include_research 取消排除（已遮蔽的不能取消）
  - delete           刪除（只限聊天訊息；作答與表單填答關係到進度與評分，請用遮蔽）
  - 狀態 open → in_progress → resolved / dismissed，處理結果 resolution_note 回報者看得到
處理紀錄存在 content_flags；研究用匯出（api/export.py）用 excluded_ids() 跳過。
AI 評分（ai_evaluations）與教師判定不會被修改。
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.privacy import detect_pii

logger = logging.getLogger(__name__)

CATEGORIES = ("technical", "content", "privacy", "ai_response")
TARGET_TYPES = ("chat_message", "attempt", "form_response")
STATUSES = ("open", "in_progress", "resolved", "dismissed")
OPEN_STATUSES = ("open", "in_progress")
ACTIONS = ("mask", "exclude_research", "include_research", "delete")

MASKED_TEXT = "（此內容已由管理者遮蔽）"
DAILY_LIMIT = 20          # 每人 24 小時內最多回報幾次（防止灌爆）
PREVIEW_CHARS = 500       # 管理者清單裡顯示的內容長度

TARGET_TABLES = {"chat_message": "chat_messages", "attempt": "step_attempts", "form_response": "form_responses"}
REPORT_FIELDS = (
    "id, reporter_id, course_id, category, description, target_type, target_id, page, status, "
    "resolution_note, handled_by, handled_at, created_at, updated_at"
)


class ReportError(Exception):
    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code, self.code, self.message = status_code, code, message


def _now() -> datetime:
    return datetime.now(timezone.utc)


def migration_missing(error: Exception) -> bool:
    """還沒跑 migration 037：資料表不存在（Postgres 42P01、PostgREST PGRST205）"""
    return getattr(error, "code", None) in ("42P01", "PGRST205")


def _one(db, table: str, row_id: str) -> Optional[dict]:
    rows = db.table(table).select("*").eq("id", row_id).limit(1).execute().data
    return rows[0] if rows else None


def get_target(db, target_type: str, target_id: str) -> Optional[dict]:
    return _one(db, TARGET_TABLES[target_type], target_id)


# ── 回報 ─────────────────────────────────────────────────────────────────────

def check_description(text: str) -> str:
    text = (text or "").strip()
    if not text:
        raise ReportError(400, "DESCRIPTION_REQUIRED", "請簡單說明遇到的問題")
    result = detect_pii(text)
    if result.has_risk:
        raise ReportError(
            400, "PII_DETECTED",
            "說明裡疑似有個人資料（" + "、".join(result.detected_types) + "）。請不要寫出來，"
            "改用「指出是哪一則訊息或作答」，管理者就看得到內容",
        )
    return text


def create_report(db, *, reporter_id: str, is_staff: bool, category: str, description: str,
                  target_type: Optional[str] = None, target_id: Optional[str] = None,
                  course_id: Optional[str] = None, page: Optional[str] = None,
                  is_member=None, now: Optional[datetime] = None) -> dict:
    """
    is_member(user_id, course_id) -> bool：學生帶 course_id 時確認是這門課的成員（api 層傳 core.files.is_active_member）
    """
    now = now or _now()
    description = check_description(description)
    if (target_type is None) != (target_id is None):
        raise ReportError(400, "INVALID_TARGET", "target_type 與 target_id 要一起提供")

    if target_type:
        target = get_target(db, target_type, target_id)
        # 找不到和不是自己的回同一個錯誤，不透露別人的資料存不存在
        if target is None or (not is_staff and target.get("user_id") != reporter_id):
            raise ReportError(404, "TARGET_NOT_FOUND", "找不到要回報的內容")
        course_id = course_id or target.get("course_id")

    if course_id and not is_staff and is_member is not None and not is_member(reporter_id, course_id):
        raise ReportError(404, "COURSE_NOT_FOUND", "找不到這門課程")

    since = (now - timedelta(hours=24)).isoformat()
    recent = db.table("problem_reports").select("id").eq("reporter_id", reporter_id).gte("created_at", since).execute().data
    if len(recent or []) >= DAILY_LIMIT:
        raise ReportError(429, "TOO_MANY_REPORTS", f"24 小時內最多回報 {DAILY_LIMIT} 次，請稍後再試或直接聯絡老師")

    # 只留路徑：網址參數可能帶 token 或其他資料
    page = (page or "").split("?")[0].split("#")[0][:300] or None
    row = {
        "reporter_id": reporter_id,
        "course_id": course_id,
        "category": category,
        "description": description,
        "target_type": target_type,
        "target_id": target_id,
        "page": page,
        "status": "open",
        "created_at": now.isoformat(),
        "updated_at": now.isoformat(),
    }
    saved = db.table("problem_reports").insert(row).execute().data
    return saved[0] if saved else row


def my_reports(db, reporter_id: str) -> list[dict]:
    rows = (
        db.table("problem_reports").select(REPORT_FIELDS).eq("reporter_id", reporter_id)
        .order("created_at", desc=True).limit(100).execute().data
    ) or []
    keep = ("id", "category", "description", "target_type", "target_id", "page", "status",
            "resolution_note", "handled_at", "created_at")
    return [{k: r.get(k) for k in keep} for r in rows]


# ── 管理者 ───────────────────────────────────────────────────────────────────

def _preview(target_type: str, target: Optional[dict]) -> Optional[str]:
    if target is None:
        return None
    if target_type == "chat_message":
        text = target.get("content") or ""
        attachment = target.get("attachment")
        if isinstance(attachment, dict) and attachment.get("name"):
            text += f"\n［附檔：{attachment['name']}］"
    elif target_type == "attempt":
        text = target.get("user_input_content") or ""
    else:
        answers = (target.get("responses") or {}).get("answers") or {}
        text = "\n".join(f"{k}：{v}" for k, v in answers.items() if isinstance(v, str))
    return text[:PREVIEW_CHARS]


def flag_of(db, target_type: str, target_id: str) -> Optional[dict]:
    rows = (
        db.table("content_flags").select("*").eq("target_type", target_type).eq("target_id", target_id)
        .limit(1).execute().data
    )
    return rows[0] if rows else None


def describe(db, report: dict) -> dict:
    """管理者看的一筆：附上被回報的內容（前 PREVIEW_CHARS 字）與目前的處理狀態"""
    out = dict(report)
    t_type, t_id = report.get("target_type"), report.get("target_id")
    if t_type:
        target = get_target(db, t_type, t_id)
        flag = flag_of(db, t_type, t_id) or {}
        out["target"] = {
            "type": t_type,
            "id": t_id,
            "exists": target is not None,
            "owner_id": (target or {}).get("user_id"),
            "role": (target or {}).get("role"),
            "preview": _preview(t_type, target),
            "masked": bool(flag.get("masked_at")),
            "research_excluded": bool(flag.get("research_excluded")),
        }
    else:
        out["target"] = None
    out["actions"] = available_actions(out["target"])
    return out


def available_actions(target: Optional[dict]) -> list[str]:
    if not target or not target["exists"]:
        return []
    actions = []
    if not target["masked"]:
        actions.append("mask")
        actions.append("include_research" if target["research_excluded"] else "exclude_research")
    if target["type"] == "chat_message":
        actions.append("delete")
    return actions


def list_reports(db, *, status: Optional[str] = None, category: Optional[str] = None,
                 course_id: Optional[str] = None) -> list[dict]:
    q = db.table("problem_reports").select(REPORT_FIELDS)
    if status:
        q = q.eq("status", status)
    if category:
        q = q.eq("category", category)
    if course_id:
        q = q.eq("course_id", course_id)
    rows = q.order("created_at", desc=True).limit(200).execute().data or []
    return [describe(db, r) for r in rows]


def get_report(db, report_id: str) -> dict:
    row = _one(db, "problem_reports", report_id)
    if row is None:
        raise ReportError(404, "REPORT_NOT_FOUND", "找不到這筆回報")
    return row


def update_report(db, report_id: str, *, handler_id: str, status: Optional[str] = None,
                  resolution_note: Optional[str] = None, now: Optional[datetime] = None) -> dict:
    get_report(db, report_id)
    now_iso = (now or _now()).isoformat()
    changes: dict = {"updated_at": now_iso, "handled_by": handler_id}
    if status is not None:
        changes["status"] = status
        changes["handled_at"] = now_iso if status in ("resolved", "dismissed") else None
    if resolution_note is not None:
        changes["resolution_note"] = resolution_note.strip() or None
    return db.table("problem_reports").update(changes).eq("id", report_id).execute().data[0]


def _set_flag(db, t_type: str, t_id: str, report_id: str, actor_id: str, now_iso: str, **changes) -> None:
    current = flag_of(db, t_type, t_id)
    if current:
        db.table("content_flags").update({**changes, "updated_by": actor_id, "updated_at": now_iso}) \
            .eq("target_type", t_type).eq("target_id", t_id).execute()
    else:
        db.table("content_flags").insert({
            "target_type": t_type, "target_id": t_id, "report_id": report_id, "updated_by": actor_id,
            "created_at": now_iso, "updated_at": now_iso, "research_excluded": False, **changes,
        }).execute()


def _mask_target(db, t_type: str, target: dict, delete_file) -> None:
    table = TARGET_TABLES[t_type]
    if t_type == "chat_message":
        changes: dict = {"content": MASKED_TEXT}
        attachment = target.get("attachment")
        if isinstance(attachment, dict) and attachment.get("name"):
            # 附檔的原始檔、取出的文字、檔名都可能有個資
            if attachment.get("file_id") and delete_file is not None:
                delete_file(db, attachment["file_id"])
            changes["attachment"] = {"name": "已遮蔽的附檔", "type": attachment.get("type"), "chars": 0, "masked": True}
    elif t_type == "attempt":
        changes = {"user_input_content": MASKED_TEXT, "structured_data": {}}
    else:
        responses = target.get("responses") if isinstance(target.get("responses"), dict) else {}
        answers = responses.get("answers") if isinstance(responses.get("answers"), dict) else {}
        # 文字題換掉；選擇題、量尺的答案是選項代碼或數字，不會有個資
        text_ids = _text_question_ids(db, target)
        masked = {k: (MASKED_TEXT if k in text_ids and isinstance(v, str) and v else v) for k, v in answers.items()}
        changes = {"responses": {**responses, "answers": masked}}
    db.table(table).update(changes).eq("id", target["id"]).execute()


def _text_question_ids(db, response: dict) -> set:
    form = _one(db, "forms", response.get("form_id")) if response.get("form_id") else None
    questions = ((form or {}).get("schema_json") or {}).get("questions") or []
    ids = {q.get("id") for q in questions if isinstance(q, dict) and q.get("type") in ("short", "long")}
    if not questions:
        # 找不到題目（表單被刪除）：所有文字答案都當作可能有個資
        answers = (response.get("responses") or {}).get("answers") or {}
        ids = set(answers)
    return ids


def apply_action(db, report_id: str, action: str, *, actor_id: str, delete_file=None,
                 now: Optional[datetime] = None) -> dict:
    """
    對回報指出的那一則內容執行處理；回傳 describe() 後的回報。
    delete_file(db, file_id)：遮蔽聊天附檔時刪原始檔（api 層傳 core.files.delete_file）
    """
    report = get_report(db, report_id)
    t_type, t_id = report.get("target_type"), report.get("target_id")
    if not t_type:
        raise ReportError(400, "NO_TARGET", "這筆回報沒有指出是哪一則內容，只能記錄處理結果")
    target = get_target(db, t_type, t_id)
    if target is None:
        raise ReportError(404, "TARGET_NOT_FOUND", "被回報的內容已經不存在")
    flag = flag_of(db, t_type, t_id) or {}
    now_iso = (now or _now()).isoformat()

    if action == "mask":
        if not flag.get("masked_at"):
            _mask_target(db, t_type, target, delete_file)
        _set_flag(db, t_type, t_id, report_id, actor_id, now_iso, masked_at=flag.get("masked_at") or now_iso,
                  research_excluded=True)
    elif action == "exclude_research":
        _set_flag(db, t_type, t_id, report_id, actor_id, now_iso, research_excluded=True)
    elif action == "include_research":
        if flag.get("masked_at"):
            raise ReportError(409, "CONTENT_MASKED", "已遮蔽的內容不能放回研究匯出")
        _set_flag(db, t_type, t_id, report_id, actor_id, now_iso, research_excluded=False)
    elif action == "delete":
        if t_type != "chat_message":
            raise ReportError(400, "DELETE_NOT_ALLOWED", "作答與表單填答關係到進度與評分，不能刪除，請改用遮蔽")
        attachment = target.get("attachment")
        if isinstance(attachment, dict) and attachment.get("file_id") and delete_file is not None:
            delete_file(db, attachment["file_id"])
        db.table("chat_messages").delete().eq("id", t_id).execute()
    else:  # pragma: no cover - API 層已經限制
        raise ReportError(400, "INVALID_ACTION", "不支援的處理方式")

    if report.get("status") == "open":
        db.table("problem_reports").update({"status": "in_progress", "handled_by": actor_id, "updated_at": now_iso}) \
            .eq("id", report_id).execute()
    return describe(db, get_report(db, report_id))


# ── 研究匯出、儀表板 ──────────────────────────────────────────────────────────

def excluded_ids(db) -> dict[str, set]:
    """研究匯出要跳過的內容：{"chat_message": {...}, "attempt": {...}, "form_response": {...}}"""
    out: dict[str, set] = {t: set() for t in TARGET_TYPES}
    try:
        rows = db.table("content_flags").select("target_type, target_id").eq("research_excluded", True).execute().data
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            return out  # 還沒跑 037：不會有任何處理紀錄
        raise
    for r in rows or []:
        if r.get("target_type") in out:
            out[r["target_type"]].add(r.get("target_id"))
    return out


def course_summary(db, course_id: str, top: int = 5) -> dict:
    """老師首頁儀表板：這門課還沒處理完的回報"""
    try:
        rows = (
            db.table("problem_reports").select("id, category, description, status, created_at")
            .eq("course_id", course_id).in_("status", list(OPEN_STATUSES))
            .order("created_at", desc=True).execute().data
        ) or []
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            return {"available": False}
        raise
    by_category = {c: 0 for c in CATEGORIES}
    for r in rows:
        if r.get("category") in by_category:
            by_category[r["category"]] += 1
    items = [{**r, "description": (r.get("description") or "")[:80]} for r in rows[:top]]
    return {"available": True, "count": len(rows), "by_category": by_category, "items": items}
