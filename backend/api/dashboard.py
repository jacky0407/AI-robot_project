"""
老師首頁儀表板的統計 API（#93，需求說明書 10.1）

    GET /api/review/dashboard?course_id=

一次回傳老師一進來最需要看的幾件事（一門課）：
  - pending_reviews     待複核的作答（和 /api/review/pending 同一套規則）
  - low_confidence      其中 AI 自評信心不足的
  - incomplete_tasks    還沒完成的模組（學生 × 已發布模組，必修關卡沒有全部通過）
  - recent_completions  最近通過的作答
  - common_errors       全班常見錯誤（ai_evaluations.detected_errors）
  - pending_requests    待審核：加入課程的申請、自主探索的模組申請
  - ai_usage            本月 AI 費用與預算
  - problem_reports     這門課還沒處理完的問題回報（#91；還沒跑 migration 037 時回 {"available": false}）
  - suspected_pii：沒有資料來源（個資在送出前就擋下，不會存進資料庫），回 {"available": false}

只算學生：教師或助教自己試做的作答不算進全班統計（和學習監控一致）。
權限：教師端（owner / assistant）。只讀，不呼叫 AI。
"""

import logging
from collections import defaultdict
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from api import admin, review
from core.ai_usage import _month_total, budget_status
from core.auth import CurrentUser, require_staff
from core.problem_reports import course_summary
from database.client import get_supabase

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/review", tags=["review"])

TOP_N = 5
RECENT_SELECT = "id, user_id, step_id, module_id, attempt_number, created_at, module_steps(step_title)"
ERROR_SELECT = "id, user_id, ai_evaluations(detected_errors)"


def _as_list(value) -> list:
    if isinstance(value, list):
        return [v for v in value if isinstance(v, dict)]
    return [value] if isinstance(value, dict) else []


def _review_item(item: dict) -> dict:
    return {
        "submission_id": item.get("submission_id"),
        "student_name": (item.get("student") or {}).get("full_name") or "",
        "step_title": item.get("step_title") or "",
        "tool_name": item.get("tool_name") or "",
        "submitted_at": item.get("submitted_at"),
        "ai_total_score": item.get("ai_total_score"),
        "ai_confidence": item.get("ai_confidence"),
        "review_reasons": item.get("review_reasons") or [],
    }


def pending_summary(items: list[dict]) -> tuple[dict, dict]:
    """待複核與其中的低信心（/api/review/pending 的結果，需要優先處理的已經排在前面）"""
    def count(reason: str) -> int:
        return sum(1 for i in items if reason in (i.get("review_reasons") or []))

    pending = {
        "count": len(items),
        "escalated": count("escalated"),
        "low_confidence": count("low_confidence"),
        "awaiting_teacher": count("awaiting_teacher_pass"),
        "items": [_review_item(i) for i in items[:TOP_N]],
    }
    low = [i for i in items if "low_confidence" in (i.get("review_reasons") or [])]
    low_confidence = {"count": len(low), "items": [_review_item(i) for i in low[:TOP_N]]}
    return pending, low_confidence


def incomplete_summary(modules: list[dict]) -> dict:
    """已發布模組裡，必修關卡還沒全部通過的學生（學習監控的 required_passed / required_total）"""
    by_module, students = [], set()
    for m in modules:
        if not m.get("is_published"):
            continue
        rows = m.get("students") or []
        unfinished = [r for r in rows if r.get("required_total") and r.get("required_passed", 0) < r["required_total"]]
        students.update(r["user_id"] for r in unfinished)
        by_module.append({
            "module_id": m.get("module_id"),
            "title": m.get("title") or "",
            "incomplete": len(unfinished),
            "student_total": len(rows),
        })
    return {
        "count": sum(b["incomplete"] for b in by_module),
        "students": len(students),
        "by_module": by_module,
    }


def common_errors(attempts: list[dict]) -> list[dict]:
    """
    依錯誤代碼統計：出現幾次、幾位學生、佔有評分作答的比例（rate = 有這個錯誤的作答 ÷ 有評分的作答）。
    同一次作答標了兩次同一個錯誤只算一次。
    """
    evaluated = 0
    groups: dict[str, dict] = {}
    for a in attempts:
        evaluations = _as_list(a.get("ai_evaluations"))
        if not evaluations:
            continue
        evaluated += 1
        seen = set()
        for e in evaluations:
            for err in _as_list(e.get("detected_errors")):
                key = str(err.get("code") or err.get("label") or "").strip()
                if not key or key in seen:
                    continue
                seen.add(key)
                g = groups.setdefault(key, {"code": key, "label": err.get("label") or key,
                                            "count": 0, "students": set()})
                g["count"] += 1
                g["students"].add(a.get("user_id"))
    ranked = sorted(groups.values(), key=lambda g: (-g["count"], g["code"]))[:TOP_N]
    return [{
        "code": g["code"], "label": g["label"], "count": g["count"], "students": len(g["students"]),
        "rate": round(g["count"] / evaluated, 3) if evaluated else 0,
    } for g in ranked]


def _recent_completions(db, module_ids: list[str], students: dict[str, str]) -> list[dict]:
    if not module_ids or not students:
        return []
    rows = (
        db.table("step_attempts").select(RECENT_SELECT)
        .in_("module_id", module_ids).in_("user_id", list(students)).eq("status", "passed")
        .order("created_at", desc=True).limit(TOP_N).execute()
    ).data or []
    return [{
        "submission_id": r.get("id"),
        "student_name": students.get(r.get("user_id")) or "",
        "step_title": (_as_list(r.get("module_steps")) or [{}])[0].get("step_title") or "",
        "attempt_number": r.get("attempt_number"),
        "passed_at": r.get("created_at"),
    } for r in rows]


def _error_attempts(db, module_ids: list[str], student_ids: list[str]) -> list[dict]:
    if not module_ids or not student_ids:
        return []
    return (
        db.table("step_attempts").select(ERROR_SELECT)
        .in_("module_id", module_ids).in_("user_id", student_ids).execute()
    ).data or []


def _pending_requests(db, course_id: str) -> dict:
    """待審核：加入這門課的申請；自主探索的模組申請不分課程，全部列出"""
    joins = db.table("course_members").select("user_id").eq("course_id", course_id).eq("status", "pending").execute()
    try:
        modules = db.table("tool_permissions").select("id").eq("status", "pending").execute().data or []
        module_requests: Optional[int] = len(modules)
    except Exception as e:  # noqa: BLE001 - 還沒跑 migration 025 時不擋整個儀表板
        logger.warning(f"讀取模組申請失敗（是否尚未執行 migration 025？）：{e}")
        module_requests = None
    return {"course_joins": len(joins.data or []), "module_requests": module_requests}


def _ai_usage(db, course_id: str) -> Optional[dict]:
    """本月（台灣時間）這門課的 AI 費用；沒設預算時 budget 為 null。還沒跑 028 時整個回 null"""
    try:
        used = _month_total(db, course_id, False)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"讀取本月 AI 費用失敗（是否尚未執行 migration 028？）：{e}")
        return None
    return {
        "month_cost_usd": round(used, 4),
        "budget": budget_status(db, course_id=course_id, access_mode="course"),
    }


@router.get("/dashboard")
async def get_dashboard(
    course_id: UUID = Query(..., description="課程 ID"),
    user: CurrentUser = Depends(require_staff),
):
    db = get_supabase()
    course = str(course_id)

    # 學習監控（課程不存在時這裡回 404 COURSE_NOT_FOUND）
    overview = (await admin.get_overview(course_id=course_id, module_id=None, user=user))["data"]
    modules = overview.get("modules") or []
    module_ids = [m["module_id"] for m in modules]
    students: dict[str, str] = {}
    for m in modules:
        for s in m.get("students") or []:
            students[s["user_id"]] = s.get("full_name") or ""

    pending_items = (await review.get_pending_reviews(
        tool_id=None, course_id=course, needs_attention=None, user=user,
    ))["data"]
    # 老師自己試做、卡在「老師複核才通過」的關卡也在待複核清單裡，但不算進全班統計
    pending, low_confidence = pending_summary(pending_items)

    return {"data": {
        "course": overview.get("course"),
        "student_count": overview.get("student_count", 0),
        "pending_reviews": pending,
        "low_confidence": low_confidence,
        "incomplete_tasks": incomplete_summary(modules),
        "recent_completions": _recent_completions(db, module_ids, students),
        "common_errors": common_errors(_error_attempts(db, module_ids, list(students))),
        "pending_requests": _pending_requests(db, course),
        "ai_usage": _ai_usage(db, course),
        "problem_reports": course_summary(db, course),
        "suspected_pii": {"available": False},
    }}
