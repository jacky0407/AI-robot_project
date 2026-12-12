"""
建立機器人時以「測試學生」身分即時預覽（#92，需求說明書 BLD-001、建構器第 8 項）

老師在建立／編輯機器人的頁面，用**還沒儲存**的設定試作答、試聊天，馬上看到 AI 評分、回饋和提示。

  POST /api/teacher/tools/preview        評分預覽，SSE；事件和學生送出作答（POST /api/practice/sessions/:id/submit）同一套
  POST /api/teacher/tools/preview/chat   對話機器人預覽，JSON；回這支機器人的一則回覆

預覽不留下任何作答紀錄：不寫 step_attempts、ai_evaluations、prompt_logs、chat_messages，
不扣每日次數、不建立練習 Session，所以不會出現在學習監控、複核與研究匯出。
前一次預覽的結果由前端帶回來（history），用來模擬「第幾次作答、已用幾則提示、上次分數」。

唯一會寫的是 AI 用量（ai_usage_logs，access_mode = "preview"）：預覽也花錢，費用要看得到；
沒有課程，所以不算進任何課程的月預算。

權限：教師端（owner / assistant），和建立機器人一樣。預覽不會改到任何機器人，所以不需要是建立者。
"""

import logging
import traceback
from typing import Any, AsyncGenerator, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

from api import practice
from api.practice import MAX_ANSWER_CHARS, _count_failed_evaluations, _extract_last_dimension_scores, \
    _extract_last_score_percent, _pass_status, _sse_event
from api.teacher import RubricItem, ScaleType
from core.ai.agents.chat_agents import ChatBot, ChatBotAgent, ChatTurn, MESSAGE_CHARS
from core.ai.agents.tutor_agent import StudentContext
from core.ai.memory import BotMemory
from core.ai.rubric_formatter import normalize_rubric
from core.ai_usage import UsageContext, track_usage
from core.auth import CurrentUser, require_staff
from core.pass_mode import effective_pass_mode, has_rubric, status_after_submit
from core.privacy import detect_pii
from database.client import get_supabase

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/teacher", tags=["Tool Preview"])

PREVIEW_ACCESS_MODE = "preview"
DEFAULT_SYSTEM_PROMPT = "你是一位學前特殊教育的評分助理。"
MAX_HISTORY = 20
MAX_CHAT_TURNS = 40

chat_bot_agent = ChatBotAgent()


def _error(status_code: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, **extra})


# ── Request Body ──────────────────────────────────────────────────────────


class PreviewTool(BaseModel):
    """
    還沒儲存的機器人設定：欄位和 POST /api/teacher/tools 一樣，但都可以先空著（試到一半的草稿）。
    tool_id：編輯既有的機器人時帶上，AI 用量記在那支機器人名下；新建的還沒有 id 就不帶。
    """

    tool_id: Optional[UUID] = None
    title: str = Field(default="", max_length=100)
    system_prompt: str = Field(default="", max_length=20000)
    role_instruction: str = Field(default="", max_length=2000)
    teaching_strategy: dict[str, Any] = Field(default_factory=dict)
    rubric_criteria: list[RubricItem] = Field(default_factory=list, max_length=20)
    scale_type: ScaleType = "4_point"
    error_taxonomy: list[dict[str, Any]] = Field(default_factory=list, max_length=50)

    @field_validator("rubric_criteria")
    @classmethod
    def _unique_dimensions(cls, v: list[RubricItem]) -> list[RubricItem]:
        names = [r.dimension for r in v]
        if len(names) != len(set(names)):
            raise ValueError("評分項目名稱不能重複")
        return v

    def rubric_rows(self) -> list[dict]:
        return [r.model_dump() for r in self.rubric_criteria]


class PreviewAttempt(BaseModel):
    """前面幾次預覽的結果（前端從上一次的 SSE 事件留下來）：有評分就帶分數，有拿到提示就帶層級"""

    total_score: Optional[float] = Field(default=None, ge=0, le=100)
    dimension_scores: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    hint_level: Optional[int] = Field(default=None, ge=1, le=20)


class PreviewSubmit(BaseModel):
    tool: PreviewTool
    content: str = Field(min_length=1, max_length=MAX_ANSWER_CHARS)
    # 關卡設定：預覽時還沒放進模組，用預設值，老師也可以先試別的門檻與通過方式
    pass_score: int = Field(default=75, ge=0, le=100)
    pass_mode: Literal["score", "complete", "teacher_review"] = "score"
    request_hint: bool = False
    # 舊到新；最後一筆是「上一次」
    history: list[PreviewAttempt] = Field(default_factory=list, max_length=MAX_HISTORY)


class PreviewChatTurn(BaseModel):
    role: Literal["student", "bot"]
    content: str = Field(min_length=1, max_length=MAX_ANSWER_CHARS)


class PreviewChat(BaseModel):
    tool: PreviewTool
    message: str = Field(min_length=1, max_length=MAX_ANSWER_CHARS)
    history: list[PreviewChatTurn] = Field(default_factory=list, max_length=MAX_CHAT_TURNS)


# ── 共用 ──────────────────────────────────────────────────────────────────


def _check_pii(text: str) -> None:
    """和學生送出作答同一組個資規則：預覽的內容一樣會送給 AI"""
    result = detect_pii(text)
    if result.has_risk:
        raise _error(status.HTTP_400_BAD_REQUEST, "PII_DETECTED", result.warning_message,
                     detected_types=result.detected_types)


def _usage(db, user: CurrentUser, tool: PreviewTool) -> UsageContext:
    return UsageContext(
        db=db, user_id=user.id, tool_id=str(tool.tool_id) if tool.tool_id else None,
        access_mode=PREVIEW_ACCESS_MODE,
    )


def _as_attempts(history: list[PreviewAttempt]) -> list[dict]:
    """把前端帶回的預覽結果排成和資料庫查詢一樣的形狀（新到舊），沿用 practice.py 的計算"""
    attempts = []
    for n, item in enumerate(history, start=1):
        evaluation = []
        if item.total_score is not None or item.dimension_scores:
            evaluation = [{"total_score": item.total_score, "dimension_scores": item.dimension_scores}]
        attempts.append({"attempt_number": n, "ai_evaluations": evaluation, "hint_level": item.hint_level})
    return list(reversed(attempts))


def student_context(body: PreviewSubmit) -> StudentContext:
    """依前幾次預覽的結果，模擬學生送出作答時的 StudentContext（同 practice.submit_answer）"""
    attempts = _as_attempts(body.history)
    last = attempts[0] if attempts else None
    return StudentContext.from_db(
        attempt_number=len(attempts) + 1,
        last_score_percent=_extract_last_score_percent(last),
        hints_used_count=sum(1 for a in attempts if a["hint_level"]),
        pass_threshold=float(body.pass_score),
        last_dimension_scores=next(
            (scores for scores in map(_extract_last_dimension_scores, attempts) if scores), []
        ),
        requested_hint=body.request_hint,
        evaluated_attempts=_count_failed_evaluations(attempts, float(body.pass_score)),
    )


# ── API ───────────────────────────────────────────────────────────────────


@router.post("/tools/preview")
async def preview_submit(body: PreviewSubmit, user: CurrentUser = Depends(require_staff)):
    """
    評分預覽（SSE）。事件和學生送出作答相同（score_start、tutor_decision、score_progress、score_complete、
    hint、errors_detected、feedback_complete、pass_status…），另外：
      - score_start 多 `preview: true`、`attempt_number`（模擬的第幾次）
      - 最後一定有 `preview_done`：`{"record": {...}}`，前端原樣放進下一次的 history

    什麼都不寫進作答紀錄、不扣次數。評分失敗送 `error` 事件。
    """
    _check_pii(body.content)
    db = get_supabase()
    tool = body.tool
    rubric_rows = tool.rubric_rows()
    scoring_enabled = has_rubric(rubric_rows)
    pass_mode = effective_pass_mode({"pass_mode": body.pass_mode}, scoring_enabled)
    system_prompt = tool.system_prompt.strip() or DEFAULT_SYSTEM_PROMPT
    context = student_context(body)
    usage = _usage(db, user, tool)

    async def event_generator() -> AsyncGenerator[str, None]:
        with track_usage(usage):
            async for event in _events():
                yield event

    record: dict = {"total_score": None, "dimension_scores": [], "hint_level": None}

    async def _events() -> AsyncGenerator[str, None]:
        async for event in _scoring_events():
            yield event
        # 不放在 finally：前端中途斷線時不能再 yield
        yield _sse_event("preview_done", {"record": record})

    async def _scoring_events() -> AsyncGenerator[str, None]:
        try:
            yield _sse_event("score_start", {
                "preview": True,
                "attempt_number": context.attempt_number,
                "pass_mode": pass_mode,
                "scoring": scoring_enabled,
                "quota": None,
                "budget": None,
            })

            if not scoring_enabled:
                feedback = await practice.feedback_agent.feedback(body.content, system_prompt)
                yield _sse_event("feedback_complete", {"feedback": feedback})
                yield _sse_event("pass_status", _pass_status(pass_mode, status_after_submit(pass_mode, None)))
                return

            rubric = normalize_rubric(rubric_rows, body.pass_score, tool.scale_type)
            final_data = None
            tutor_action = None
            async for chunk in practice.tutor_agent.process_stream(
                student_answer=body.content,
                rubric=rubric,
                system_prompt=system_prompt,
                student_context=context,
                teaching_strategy=tool.teaching_strategy,
                memory=BotMemory(),       # 預覽沒有學習記憶：每一輪都當成新學生
            ):
                yield _sse_event(chunk["type"], chunk["data"])
                if chunk["type"] == "tutor_decision":
                    tutor_action = chunk["data"].get("action")
                elif chunk["type"] == "score_complete":
                    final_data = chunk["data"]
                elif chunk["type"] == "hint":
                    record["hint_level"] = chunk["data"].get("level")

            if final_data:
                dimension_scores = final_data.get("dimension_scores", [])
                record["total_score"] = final_data.get("total_score")
                record["dimension_scores"] = dimension_scores
                detected = await practice.error_detector.detect(
                    body.content, tool.error_taxonomy, dimension_scores=dimension_scores,
                )
                if detected:
                    yield _sse_event("errors_detected", {"errors": detected})
                new_status = status_after_submit(pass_mode, bool(final_data.get("passed")))
                yield _sse_event("pass_status", _pass_status(pass_mode, new_status))
            elif tutor_action in ("give_hint", "escalate"):
                yield _sse_event("pass_status", _pass_status(pass_mode, status_after_submit(pass_mode, None)))
        except Exception as e:  # noqa: BLE001
            logger.error(f"預覽評分失敗：\n{traceback.format_exc()}")
            yield _sse_event("error", {"message": "AI 評分失敗", "detail": str(e)})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/tools/preview/chat")
async def preview_chat(body: PreviewChat, user: CurrentUser = Depends(require_staff)):
    """
    對話機器人預覽：用還沒儲存的系統指令回一則訊息。對話紀錄由前端帶回來，不寫 chat_messages、不扣次數。

    只預覽這一支機器人自己回答（不經調度員、不查課程教材）；整間聊天室的多個機器人要放進模組後再試。
    回 `{"data": {"reply": "...", "bot_name": "..."}}`；AI 失敗回 502 PREVIEW_FAILED。
    """
    _check_pii(body.message)
    db = get_supabase()
    tool = body.tool
    name = tool.title.strip() or "測試機器人"
    bot = ChatBot(
        tool_id=str(tool.tool_id) if tool.tool_id else "preview",
        name=name,
        system_prompt=tool.system_prompt,
        role_instruction=tool.role_instruction,
    )
    history = [
        ChatTurn(role=t.role, content=t.content, bot_name=name if t.role == "bot" else None)
        for t in body.history
    ]
    try:
        with track_usage(_usage(db, user, tool)):
            reply = await chat_bot_agent.reply(bot, [bot], history, body.message, message_chars=MESSAGE_CHARS)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"對話預覽失敗：{e}")
        raise _error(status.HTTP_502_BAD_GATEWAY, "PREVIEW_FAILED", "AI 暫時沒有回應，請稍後再試")
    return {"data": {"reply": reply, "bot_name": name}}
