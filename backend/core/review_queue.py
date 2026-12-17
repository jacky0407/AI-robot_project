"""
哪些作答在等老師複核（待複核）

「待複核分頁」（GET /api/review/pending）與「學習監控」（GET /api/admin/overview）用同一套規則，
兩邊的筆數才會對得上（12/12 實測：監控一格寫 5 筆、分頁有 10 筆，因為監控只算有標原因的作答）。

一次作答「待複核」＝ 還沒有教師判定，而且符合下面任一項：
  - 有 AI 初評
  - TutorAgent 建議找老師（tutor_action = escalate），這類不評分、沒有 ai_evaluations
  - 關卡要老師複核才通過（pass_mode = teacher_review），送出後停在 submitted 等老師（#65）
只拿到提示、還沒評分的作答不算。

review_reasons 是「為什麼要優先看」，可以是空的：有 AI 初評但沒有任何標記的作答仍然待複核，只是不必優先。
"""

from typing import Optional

# 原因代碼（前端對照文字：ReviewTab.tsx、MonitorTab.tsx）
ESCALATED = "escalated"
LOW_CONFIDENCE = "low_confidence"
STEP_REQUIRES_REVIEW = "step_requires_review"
AWAITING_TEACHER_PASS = "awaiting_teacher_pass"


def _as_list(value) -> list:
    """PostgREST 的巢狀關聯可能回傳 list、單一 dict 或 None，統一成 list。"""
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def awaiting_teacher_pass(attempt: dict, pass_mode: Optional[str]) -> bool:
    """「教師複核後通過」的關卡，作答送出後還在等老師（pass_mode 用 core/pass_mode.effective_pass_mode 的結果）"""
    return pass_mode == "teacher_review" and attempt.get("status") == "submitted"


def awaits_review(attempt: dict, pass_mode: Optional[str] = None) -> bool:
    """這次作答是否在待複核清單裡（不看作答者是不是教師，那是清單自己的篩選）"""
    if _as_list(attempt.get("teacher_reviews")):
        return False
    return bool(
        _as_list(attempt.get("ai_evaluations"))
        or attempt.get("tutor_action") == "escalate"
        or awaiting_teacher_pass(attempt, pass_mode)
    )


def review_reasons(attempt: dict, step: dict, pass_mode: Optional[str] = None) -> list[str]:
    """待複核的作答要優先看的原因；不在待複核清單裡的作答回傳 []。"""
    if not awaits_review(attempt, pass_mode):
        return []
    reasons = []
    if attempt.get("tutor_action") == "escalate":
        reasons.append(ESCALATED)
    if any(e.get("needs_teacher_review") for e in _as_list(attempt.get("ai_evaluations"))):
        reasons.append(LOW_CONFIDENCE)
    if step.get("require_teacher_review"):
        reasons.append(STEP_REQUIRES_REVIEW)
    if awaiting_teacher_pass(attempt, pass_mode):
        reasons.append(AWAITING_TEACHER_PASS)
    return reasons
