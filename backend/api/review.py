"""
教師複核 API 路由

對齊 supabase/schema.sql 的 teacher_reviews 定義：
    attempt_id / teacher_id / decision / final_score / final_feedback / is_published

設計原則（見 AGENTS.md）：
    AI 初評（ai_evaluations）與教師判定（teacher_reviews）分開存放，永不互相覆蓋。
    「是否已複核」以 step_attempts 底下有沒有對應的 teacher_reviews 判斷，
    不在 ai_evaluations 上加旗標。

權限：全部限教師端（owner / assistant，見 core/auth.py 的 require_staff）。
teacher_id 一律取自登入 token，不接受前端傳入。
"""

import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field

from core.tool_lock import apply_locked_version
from core.audit import record
from core.auth import STAFF_ROLES, CurrentUser, require_staff
from core.learner_profile import refresh_learner_profile
from core.pass_mode import effective_pass_mode, has_rubric, status_after_review
from core.step_forward import extract_and_save, parse_fields, set_teacher_fields
from core.step_unlock import DEFAULT_PASS_SCORE
from database.client import get_supabase

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/review", tags=["review"])

# 對應 schema.sql 的 CHECK 條件
VALID_DECISIONS = ("accept_ai", "modify", "override", "request_retry")

# PostgreSQL：欄位不存在
UNDEFINED_COLUMN = "42703"

PENDING_SELECT = (
    "id, created_at, status, attempt_number, user_id, user_input_content, tutor_action, "
    "profiles(full_name, email, role), "
    # module_steps 用 *：跑過 019 才有 pass_mode，沒跑過也不會因為欄位不存在而失敗
    "module_steps(*, ai_tools(title, rubric_criteria)), "
    "ai_evaluations(id, total_score, feedback_text, confidence, needs_teacher_review), "
    "teacher_reviews(id)"
)


class JudgeRequest(BaseModel):
    # 不收 teacher_id：判定者由 token 決定（舊前端仍會送，Pydantic 會直接忽略）
    decision: str = Field(description="accept_ai | modify | override | request_retry")
    # 0–100 加權百分制，與 ai_evaluations.total_score 同一個尺度；超出範圍 Pydantic 回 422
    final_score: Optional[int] = Field(default=None, ge=0, le=100)
    final_feedback: str = ""
    is_published: bool = False


# ──────────────────────────────────────────
# Endpoints
# ──────────────────────────────────────────

@router.get("/pending")
async def get_pending_reviews(
    tool_id: Optional[str] = Query(None, description="只看某一支機器人的作答"),
    course_id: Optional[str] = Query(
        None, description="只看這門課：指派給這門課的模組、且作答者是這門課 active 的成員"
    ),
    needs_attention: Optional[bool] = Query(
        None, description="True 只回傳 AI 判定未通過（revision_required）的作答"
    ),
    user: CurrentUser = Depends(require_staff),
):
    """
    列出還沒有教師判定、需要老師看的作答：
      - 已有 AI 初評的作答
      - TutorAgent 建議找老師（tutor_action = escalate）的作答——這類不評分、
        沒有 ai_evaluations，但正是最需要老師介入的學生

    需要優先處理的排在前面（review_reasons 非空）：
      escalated         TutorAgent 建議找老師
      low_confidence    AI 自評信心不足（ai_evaluations.needs_teacher_review）
      step_requires_review  教授把這個步驟設為教師強制審核點

    教師或助教在學生端試做的作答（#118）只列「老師複核後才通過」的關卡：沒有人複核，試做的人會卡在這一關。
    這些項目 student.is_staff = true；其他試做的作答不列入，和監控總覽、匯出一致。

    篩選：tool_id、needs_attention、course_id。
    course_id 透過 course_modules（migrations/005）找出這門課的模組，
    再限定作答者是這門課 active 的成員（同一個模組可能被指派給多門課）。
    """
    db = get_supabase()

    course_module_ids: Optional[set] = None
    course_user_ids: Optional[set] = None
    if course_id:
        modules_res = db.table("course_modules").select("module_id").eq("course_id", course_id).execute()
        members_res = (
            db.table("course_members").select("user_id").eq("course_id", course_id).eq("status", "active").execute()
        )
        course_module_ids = {row.get("module_id") for row in modules_res.data or []}
        course_user_ids = {row.get("user_id") for row in members_res.data or []}

    def query(columns: str):
        return db.table("step_attempts").select(columns).order("created_at", desc=True).execute()

    try:
        res = query(PENDING_SELECT)
    except APIError as e:
        # 資料庫還沒跑 migration 003（沒有 tutor_action）時，退回不含此欄位的查詢，
        # 佇列照常運作，只是看不到被轉介（escalate）的作答
        if e.code != UNDEFINED_COLUMN or "tutor_action" not in str(e.message):
            raise
        logger.warning("step_attempts.tutor_action 不存在，請執行 supabase/migrations/003_tutor_action.sql")
        res = query(PENDING_SELECT.replace(" tutor_action,", ""))

    data = []
    lock_cache: dict = {}  # 停在舊版的機器人內容（migration 024），同一次列表只查一次
    for attempt in res.data or []:
        profile = attempt.get("profiles") or {}
        is_staff = profile.get("role") in STAFF_ROLES
        evaluations = _as_list(attempt.get("ai_evaluations"))
        reviews = _as_list(attempt.get("teacher_reviews"))

        escalated = attempt.get("tutor_action") == "escalate"

        step = apply_locked_version(db, attempt.get("module_steps") or {}, cache=lock_cache)
        tool = step.get("ai_tools") or {}
        pass_mode = effective_pass_mode(step, has_rubric(tool.get("rubric_criteria")))
        # 「教師複核後通過」的關卡：送出後停在 submitted 等老師，不一定有 AI 初評（#65）
        awaiting_teacher = pass_mode == "teacher_review" and attempt.get("status") == "submitted"

        # 待複核 = 尚無教師判定，且（有 AI 初評、被建議找老師，或關卡要老師複核才通過）
        if reviews or not (evaluations or escalated or awaiting_teacher):
            continue
        if is_staff and not awaiting_teacher:
            continue
        evaluation = evaluations[0] if evaluations else {}

        review_reasons = []
        if escalated:
            review_reasons.append("escalated")
        if evaluation.get("needs_teacher_review"):
            review_reasons.append("low_confidence")
        if step.get("require_teacher_review"):
            review_reasons.append("step_requires_review")
        if awaiting_teacher:
            review_reasons.append("awaiting_teacher_pass")

        if tool_id and step.get("tool_id") != tool_id:
            continue
        if course_module_ids is not None and (
            step.get("module_id") not in course_module_ids or attempt.get("user_id") not in course_user_ids
        ):
            continue
        if needs_attention and attempt.get("status") != "revision_required":
            continue

        data.append({
            "submission_id": attempt.get("id"),
            "student": {
                "user_id": attempt.get("user_id"),
                "full_name": profile.get("full_name", ""),
                "is_staff": is_staff,
            },
            "step_title": step.get("step_title", ""),
            "tool_name": tool.get("title", ""),
            "attempt_number": attempt.get("attempt_number"),
            "submitted_at": attempt.get("created_at"),
            "status": attempt.get("status"),
            "ai_total_score": evaluation.get("total_score"),
            "ai_confidence": evaluation.get("confidence"),
            "needs_attention": attempt.get("status") == "revision_required",
            "review_reasons": review_reasons,
            "pass_mode": pass_mode,
        })

    # 需要優先處理的排前面；同組內維持新到舊（sort 是穩定排序）
    data.sort(key=lambda item: not item["review_reasons"])

    return {"data": data}


def chat_attachments(db, attempt: dict) -> list[dict]:
    """
    這次作答之前，學生在這個關卡的聊天室附的檔（#137）：老師複核時看檔名、下載原始檔
    只回檔名、字數、file_id（下載走 GET /api/files/:id/download，後端再檢查權限），不回取出的文字
    沒有聊天室（作答型關卡）、還沒跑 migration 020／031 時回空清單
    """
    user_id, step_id = attempt.get("user_id"), attempt.get("step_id")
    if not user_id or not step_id:
        return []
    try:
        rows = (
            db.table("chat_messages").select("id, attachment, created_at")
            .eq("user_id", user_id).eq("step_id", step_id).eq("role", "student")
            .order("created_at").execute().data
        ) or []
    except Exception:  # noqa: BLE001
        return []
    submitted = attempt.get("created_at") or ""
    out = []
    for r in rows:
        att = r.get("attachment")
        if not isinstance(att, dict) or not att.get("name"):
            continue
        if submitted and (r.get("created_at") or "") > submitted:
            continue  # 送出評分之後才附的檔不算這次
        out.append({"message_id": r.get("id"), "name": att["name"], "chars": att.get("chars"),
                    "file_id": att.get("file_id"), "created_at": r.get("created_at")})
    return out


@router.get("/submissions/{attempt_id}")
async def get_submission_detail(attempt_id: str, user: CurrentUser = Depends(require_staff)):
    """
    單一作答的完整資訊：學生原文、AI 初評、提示使用紀錄、既有教師判定。
    """
    db = get_supabase()

    attempt_res = (
        db.table("step_attempts")
        .select(
            "*, profiles(full_name, email), "
            "module_steps(*, ai_tools(title, rubric_criteria)), "
            "ai_evaluations(*), teacher_reviews(*)"
        )
        .eq("id", attempt_id)
        .execute()
    )
    if not attempt_res.data:
        raise HTTPException(status_code=404, detail="Submission not found")

    attempt = attempt_res.data[0]
    evaluations = _as_list(attempt.get("ai_evaluations"))
    reviews = _as_list(attempt.get("teacher_reviews"))
    evaluation = evaluations[0] if evaluations else None

    prompt_res = (
        db.table("prompt_logs")
        .select("*")
        .eq("attempt_id", attempt_id)
        .order("created_at")
        .execute()
    )

    step = apply_locked_version(db, attempt.get("module_steps") or {})
    tool = step.get("ai_tools") or {}
    scoring = has_rubric(tool.get("rubric_criteria"))
    structured = attempt.get("structured_data") if isinstance(attempt.get("structured_data"), dict) else {}

    return {
        "data": {
            "submission_id": attempt.get("id"),
            "student": attempt.get("profiles") or {},
            "step": {
                "step_title": step.get("step_title", ""),
                "pass_score": step.get("pass_score"),
                "require_teacher_review": bool(step.get("require_teacher_review")),
                "tool": tool,
                "pass_mode": effective_pass_mode(step, scoring),
                "scoring": scoring,
            },
            # 沒有評分規準的機器人只給回饋、不評分（#65）：回饋存在 structured_data
            "ai_feedback": structured.get("ai_feedback"),
            # 要傳給後面關卡的欄位（#84）：AI 抽出的原始值與教師修正分開列
            "forward": _forward_detail(step, structured),
            "attempt_number": attempt.get("attempt_number"),
            "status": attempt.get("status"),
            "tutor_action": attempt.get("tutor_action"),
            "content": attempt.get("user_input_content"),
            # 聊天室關卡：學生附的檔（#137）
            "attachments": chat_attachments(db, attempt),
            "ai_evaluation": {
                "total_score": evaluation.get("total_score") if evaluation else None,
                "dimension_scores": evaluation.get("dimension_scores", []) if evaluation else [],
                "feedback_text": evaluation.get("feedback_text", "") if evaluation else "",
                "evidence_text": evaluation.get("evidence_text", "") if evaluation else "",
                "confidence": evaluation.get("confidence") if evaluation else None,
                "needs_teacher_review": bool(evaluation.get("needs_teacher_review")) if evaluation else False,
                "detected_errors": evaluation.get("detected_errors") or [] if evaluation else [],
                # 回饋當時 AI 參考的記憶（migration 015 之前的評分為 None）
                "memory_snapshot": evaluation.get("memory_snapshot") if evaluation else None,
            },
            "teacher_reviews": reviews,
            "prompt_logs": prompt_res.data or [],
        }
    }


@router.post("/submissions/{attempt_id}/judge", status_code=201)
async def judge_submission(
    attempt_id: str,
    body: JudgeRequest,
    user: CurrentUser = Depends(require_staff),
):
    """
    寫入教師最終判定（teacher_reviews）。

    不會修改 ai_evaluations——AI 初評永遠保留原始判斷。
    只有 decision = request_retry 時，才把作答狀態改回 revision_required。
    """
    if body.decision not in VALID_DECISIONS:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "INVALID_DECISION",
                "message": f"decision 必須是 {', '.join(VALID_DECISIONS)} 其中之一",
            },
        )

    db = get_supabase()

    attempt_res = (
        db.table("step_attempts")
        .select("id, user_id, module_id, user_input_content, structured_data, "
                "module_steps(*, ai_tools(rubric_criteria, system_prompt))")
        .eq("id", attempt_id)
        .execute()
    )
    if not attempt_res.data:
        raise HTTPException(status_code=404, detail="Submission not found")
    attempt = attempt_res.data[0]

    review_res = db.table("teacher_reviews").insert({
        "attempt_id": attempt_id,
        "teacher_id": user.id,
        "decision": body.decision,
        "final_score": body.final_score,
        "final_feedback": body.final_feedback,
        "is_published": body.is_published,
        "reviewed_at": datetime.now(timezone.utc).isoformat(),
    }).execute()

    if not review_res.data:
        raise HTTPException(status_code=500, detail="Failed to save review")

    # 要求重寫 → revision_required；「教師複核後通過」的關卡，其他判定由老師決定通過與否（core/pass_mode.py）
    step = apply_locked_version(db, attempt.get("module_steps") or {})
    pass_mode = effective_pass_mode(step, has_rubric((step.get("ai_tools") or {}).get("rubric_criteria")))
    new_status = status_after_review(
        pass_mode, body.decision, body.final_score, step.get("pass_score") or DEFAULT_PASS_SCORE
    )
    if new_status:
        db.table("step_attempts").update({"status": new_status}).eq("id", attempt_id).execute()
    if new_status == "passed":
        # 老師複核後才通過的關卡：這時才抽出要傳給後面關卡的欄位（#84；失敗不影響判定）
        await extract_and_save(db, attempt_id, step, attempt.get("user_input_content") or "", attempt.get("structured_data"))

    # 已發布的教師分數會改變「是否通過」與教師叮嚀：重算學生的側寫（失敗只記 log）
    if attempt.get("user_id") and attempt.get("module_id"):
        refresh_learner_profile(db, attempt["user_id"], attempt["module_id"], attempt_id)

    record(db, user, "review.judge", target_type="attempt", target_id=attempt_id, detail={
        "decision": body.decision,
        "final_score": body.final_score,
        "is_published": body.is_published,
        "new_status": new_status,
        "review_id": review_res.data[0].get("id"),
    })
    return {"data": review_res.data[0]}


# ──────────────────────────────────────────
# Helper
# ──────────────────────────────────────────

def _as_list(value) -> list:
    """
    PostgREST 的巢狀關聯可能回傳 list、單一 dict 或 None，統一成 list。
    """
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]



# ──────────────────────────────────────────
# 跨步驟欄位：教師修正（#84）
# ──────────────────────────────────────────

class ForwardFieldsRequest(BaseModel):
    # 欄位名稱 → 教師確認的內容；空字串或 null = 這個欄位不採用教師版本（回到 AI 抽出的）
    fields: dict[str, Optional[str]] = Field(default_factory=dict)


def _forward_detail(step: dict, structured: dict) -> dict:
    configured = parse_fields(step.get("pass_forward_keys"))
    forward = structured.get("forward") if isinstance(structured.get("forward"), dict) else {}
    ai = forward.get("ai_fields") or {}
    teacher = forward.get("teacher_fields") or {}
    return {
        "fields": [
            {"key": f.key, "label": f.label, "description": f.description,
             "ai_value": ai.get(f.key), "teacher_value": teacher.get(f.key)}
            for f in configured
        ],
        "extracted_at": forward.get("extracted_at"),
        "edited_at": forward.get("edited_at"),
    }


@router.put("/submissions/{attempt_id}/forward")
async def update_forward_fields(attempt_id: str, body: ForwardFieldsRequest, user: CurrentUser = Depends(require_staff)):
    """
    教師修正要傳給後面關卡的欄位。教師版本優先；AI 抽出的原始值保留不動，之後也不會被 AI 覆蓋。
    """
    db = get_supabase()
    res = db.table("step_attempts").select("id, structured_data, module_steps(*)").eq("id", attempt_id).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="Submission not found")
    attempt = res.data[0]
    step = attempt.get("module_steps") or {}
    configured = {f.key: f.label for f in parse_fields(step.get("pass_forward_keys"))}
    if not configured:
        raise HTTPException(status_code=400, detail={"code": "NO_FORWARD_FIELDS", "message": "這一關沒有設定要傳給後面關卡的欄位"})
    unknown = [k for k in body.fields if k not in configured]
    if unknown:
        raise HTTPException(status_code=400, detail={"code": "UNKNOWN_FIELD", "message": f"這一關沒有這些欄位：{'、'.join(unknown)}"})

    structured = set_teacher_fields(attempt.get("structured_data"), body.fields, user.id, configured)
    db.table("step_attempts").update({"structured_data": structured}).eq("id", attempt_id).execute()
    record(db, user, "review.forward_fields", target_type="attempt", target_id=attempt_id,
           detail={"keys": sorted(k for k, v in body.fields.items() if v)})
    return {"data": _forward_detail(step, structured)}
