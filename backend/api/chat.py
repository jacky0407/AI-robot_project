"""
多機器人聊天室 API（#68，migration 020）

學生端：
  GET  /api/chat/modules/{module_id}?step_id=                     一個模組一個聊天室（#108）：階段、整個模組的對話、目前階段的機器人
  GET  /api/chat/steps/{step_id}                                  單一關卡的聊天室資訊與對話（舊畫面用）
  POST /api/chat/sessions/{session_id}/steps/{step_id}/messages   傳一則訊息到某個階段（SSE）
  POST /api/chat/sessions/{session_id}/steps/{step_id}/attachments 附檔傳訊息（multipart：file＋content，SSE；#112）
  POST /api/chat/sessions/{session_id}/steps/{step_id}/hint        學生按「我需要提示」（JSON）
教師端：
  GET  /api/chat/modules/{module_id}/users/{user_id}              某位學生在整個模組的對話（標出每則屬於哪個階段）

一個模組一個聊天室（#108，migration 030）：關卡是聊天室裡的「階段」，訊息、評分、複核、解鎖都照舊記在各階段。
機器人回覆時看得到整個模組最近的對話（跨階段接續）；送出評分只評目前這個階段的對話。

#112（migration 031）：
  - 學生附檔：pdf、docx、pptx、txt、md，取出文字 → 個資檢查（檔名與內容，命中 400，不存、不扣次數）→ 存在訊息的 attachment；
    回答的機器人讀得到內容，送出評分時算進這個階段的對話。附檔的訊息照樣扣一次。
    原始檔存進 Storage（core/files.py，migration 034），attachment.file_id 記檔案 id，本人與教師端可以下載；
    原始檔存不成功就不送出這則、退回次數。
  - 機器人的參考檔：老師放在某支機器人的檔（api/materials.py），這支機器人回答與評分前用學生的訊息搜尋。

分層提示（方案 C，2026-12-01 決定）：老師在機器人的 teaching_strategy 寫第 1、2、3… 層提示，
每層設定「沒過時自動給」（score_below_threshold）或「學生要了才給」（student_request），依序給（core/ai/hint_engine.py）：
  - 送出評分沒過（分數模式、revision_required）→ 下一層若是「自動給」就附在評分結果後面；
    分數低於 60% 且這個階段已經沒過 3 次以上 → 改成建議找老師（tutor_action = escalate），不給提示
  - 學生按「我需要提示」→ 給下一層（不論哪種觸發）；要先送出評分一次才能要（提示要扣著評分結果）
  - 老師沒寫提示時，依評分最弱的構面由 AI 產生（最多 MAX_GENERATED_HINTS 層）
  - 每則提示寫進 prompt_logs（AI 初評那一筆作答），也存成一則聊天訊息（routing.by = hint）
  - 要提示不扣每日次數（AI 費用照樣記進用量與預算）

每則學生訊息：
  1. 個資偵測（命中 400，不存、不扣次數、不呼叫 LLM）
  2. 指派、解鎖、Session 檢查，扣一次每日額度（每日次數按「每一則訊息」計算）
  3. 有 @ 對話機器人 → 它回答；@ 評分機器人或 evaluate=true → 評整段對話；
     都沒有 → 調度員依內容選一個對話機器人（每則只由一個機器人回答）
  4. 回覆與評分以 SSE 串流

評分沿用原本的資料流：整段對話寫成一筆 step_attempts（user_input_content = 對話紀錄），
AI 初評寫 ai_evaluations、教師判定寫 teacher_reviews，兩者分開存放、互不覆蓋；
通過方式沿用 module_steps.pass_mode（core/pass_mode.py）。
"""

import logging
import traceback
from typing import AsyncGenerator

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from api import practice
from core.access import check_step_access, consume_quota, quota_status, refund_quota
from core.ai.agents.chat_agents import ChatBotAgent, RouterAgent
from core.ai.llm_keys import use_api_key
from core.ai_usage import check_budget, course_for_access, track_usage, usage_tool
from core.ai.rubric_formatter import normalize_rubric
from core.tool_lock import apply_locked_version
from core.auth import CurrentUser, get_current_user, require_staff
from core.ai.agents.chat_agents import ATTACHMENT_MESSAGE_CHARS, MESSAGE_CHARS
from core import files
from core.file_text import MAX_FILE_BYTES, FileTextError, extract_text
from core.chat_room import (
    ATTACHMENT_TURN_CHARS,
    MAX_ATTACHMENT_CHARS,
    MODULE_CONTEXT_TURNS,
    with_attachment,
    chat_partners,
    evaluator_bot,
    find_mention,
    is_chat_step,
    load_bots,
    load_history,
    load_module_history,
    migration_missing,
    public_message,
    save_message,
    to_turns,
    transcript_for_evaluation,
)
from core.learner_profile import refresh_learner_profile
from core.config import get_settings
from core.materials import (
    answer_policy,
    context_block,
    count_same_question,
    courses_for_module,
    own_attempt_lines,
    prior_questions_to,
    search_materials,
    search_tool_materials,
    tool_context_block,
    tools_with_materials,
)
from core.pass_mode import effective_pass_mode, has_rubric, status_after_submit
from core.step_forward import extract_and_save
from core.practice_session import ensure_session, parse_session_id
from core.privacy import detect_pii
from core.step_unlock import check_step_unlocked, module_progress
from core.ai.hint_engine import TRIGGER_AUTO, parse_teaching_strategy
from database.client import get_supabase

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/chat", tags=["chat"])

router_agent = RouterAgent()
chat_bot_agent = ChatBotAgent()

MAX_MESSAGE_CHARS = 2000


class ChatMessageRequest(BaseModel):
    content: str = Field(default="", max_length=MAX_MESSAGE_CHARS)
    # 按「送出評分」：不用打字，直接請評分機器人評整段對話
    evaluate: bool = False


def _error(status_code: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, **extra})


def _load_chat_step(db, step_id: str) -> dict:
    res = db.table("module_steps").select("*, ai_tools(*)").eq("id", step_id).limit(1).execute()
    if not res.data:
        raise _error(404, "STEP_NOT_FOUND", "找不到這個關卡")
    # 模組停在評分機器人的舊版時，評分與對話用那一版的內容（#89，migration 024）
    return apply_locked_version(db, res.data[0])


@router.get("/steps/{step_id}")
async def get_chat_room(step_id: str, user: CurrentUser = Depends(get_current_user)):
    """
    聊天室資訊：對話機器人、評分機器人、自己的對話、今天剩幾次。
    不是聊天室的關卡回 {"chat": false}，前端改顯示原本的作答區。
    """
    db = get_supabase()
    step = _load_chat_step(db, step_id)
    if not is_chat_step(step):
        return {"data": {"chat": False}}

    access = check_step_access(db, user, step)
    try:
        bots = load_bots(db, step_id, module_id=step.get("module_id"))
        history = load_history(db, user.id, step_id)
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            raise _error(503, "MIGRATION_REQUIRED", "資料庫還沒更新：請執行 supabase/migrations/020_chat_rooms.sql")
        raise

    evaluator = evaluator_bot(step)
    scoring = has_rubric((step.get("ai_tools") or {}).get("rubric_criteria"))
    return {"data": {
        "chat": True,
        "step_id": step_id,
        "step_title": step.get("step_title"),
        "bots": [{"tool_id": b.tool_id, "name": b.name, "when_to_use": b.when_to_use, "use_materials": b.use_materials}
                 for b in bots],
        "evaluator": {"tool_id": evaluator.tool_id, "name": evaluator.name} if evaluator else None,
        "pass_mode": effective_pass_mode(step, scoring),
        "scoring": scoring,
        "messages": [public_message(r) for r in history],
        "quota": quota_status(access),
    }}


MODULE_STEP_SELECT = "id, step_order, step_title, is_required, is_active, tool_id, ai_tools(title, role_instruction, target_competency)"


def _module_or_404(db, module_id: str, user: CurrentUser) -> dict:
    rows = db.table("learning_modules").select("id, title, is_published").eq("id", module_id).limit(1).execute().data or []
    if not rows or (not user.is_staff and not rows[0].get("is_published")):
        raise _error(404, "MODULE_NOT_FOUND", "找不到這個模組")
    return rows[0]


def _stages(db, user_id: str, module_id: str, *, bypass_locks: bool) -> list[dict]:
    """模組裡每個階段（啟用中的關卡）：進度＋階段開場說明（評分機器人的開場白）"""
    progress = module_progress(db, user_id, module_id, bypass_locks=bypass_locks)
    rows = db.table("module_steps").select(MODULE_STEP_SELECT).eq("module_id", module_id).execute().data or []
    info = {r["id"]: r for r in rows}
    stages = []
    for p in progress:
        tool = (info.get(p["step_id"]) or {}).get("ai_tools") or {}
        stages.append({
            **p,
            "evaluator_name": (tool.get("title") or "").strip(),
            "intro": tool.get("role_instruction") or "",
            "target_competency": tool.get("target_competency") or "",
        })
    return stages


def current_stage(stages: list[dict], wanted: str | None = None) -> dict | None:
    """
    要聊的是哪一個階段：指定的（沒鎖住才行）；否則第一個還沒通過、沒鎖住的；全部通過就停在最後一個。
    """
    if not stages:
        return None
    if wanted:
        for st in stages:
            if st["step_id"] == wanted and not st["locked"]:
                return st
    for st in stages:
        if not st["passed"] and not st["locked"]:
            return st
    return stages[-1]


@router.get("/modules/{module_id}")
async def get_module_chat_room(module_id: str, step_id: str | None = None, user: CurrentUser = Depends(get_current_user)):
    """
    一個模組一個聊天室（#108）：
      stages        每個階段的進度（passed、locked、form_pending）、評分機器人名稱、開場說明
      current       現在聊的是哪個階段（可以用 ?step_id= 回到沒鎖住的前面階段）
      completed     必修階段都通過了
      messages      整個模組的對話（舊 → 新，每則有 step_id，前端依此畫出階段分隔）
      room          目前階段的聊天室資訊（對話機器人含模組共用的、評分機器人、通過方式、今天剩幾次）
    """
    db = get_supabase()
    module = _module_or_404(db, module_id, user)
    stages = _stages(db, user.id, module_id, bypass_locks=False)
    current = current_stage(stages, step_id)
    if current is None:
        return {"data": {"module_id": module_id, "module_title": module.get("title"), "stages": [], "current_step_id": None,
                         "completed": False, "messages": [], "room": None}}

    step = _load_chat_step(db, current["step_id"])
    access = check_step_access(db, user, step)
    try:
        evaluator = evaluator_bot(step)
        bots = load_bots(db, current["step_id"], module_id=module_id)
        history = load_module_history(db, user.id, module_id)
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            raise _error(503, "MIGRATION_REQUIRED", "資料庫還沒更新：請執行 supabase/migrations/020_chat_rooms.sql")
        raise
    scoring = has_rubric((step.get("ai_tools") or {}).get("rubric_criteria"))
    required = [st for st in stages if st["is_required"]]
    return {"data": {
        "module_id": module_id,
        "module_title": module.get("title"),
        "stages": stages,
        "current_step_id": current["step_id"],
        "completed": bool(required) and all(st["passed"] for st in required),
        "messages": [public_message(r) for r in history],
        "room": {
            "chat": True,
            "step_id": current["step_id"],
            "step_title": step.get("step_title"),
            # 對話機器人（這個階段的＋模組共用的）；評分機器人另外放在 evaluator
            "bots": [{"tool_id": b.tool_id, "name": b.name, "when_to_use": b.when_to_use, "use_materials": b.use_materials}
                     for b in bots],
            "evaluator": {"tool_id": evaluator.tool_id, "name": evaluator.name} if evaluator else None,
            # 這個階段沒有對話機器人：評分機器人陪學生對話
            "evaluator_chats": not bots and evaluator is not None,
            "pass_mode": effective_pass_mode(step, scoring),
            "scoring": scoring,
            "quota": quota_status(access),
            # 「我需要提示」按鈕（方案 C）
            "hints": hint_status(db, user.id, step),
        },
    }}


@router.get("/modules/{module_id}/users/{user_id}")
async def get_student_module_chat(module_id: str, user_id: str, user: CurrentUser = Depends(require_staff)):
    """教師端：某位學生在整個模組的對話，每則標出屬於哪個階段（監控與複核用，不扣次數、不呼叫 AI）"""
    db = get_supabase()
    _module_or_404(db, module_id, user)
    stages = _stages(db, user_id, module_id, bypass_locks=True)
    titles = {st["step_id"]: f"階段 {st['step_order']}：{st['step_title']}" for st in stages}
    try:
        history = load_module_history(db, user_id, module_id)
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            raise _error(503, "MIGRATION_REQUIRED", "資料庫還沒更新：請執行 supabase/migrations/020_chat_rooms.sql")
        raise
    return {"data": {
        "stages": [{k: st[k] for k in ("step_id", "step_order", "step_title", "is_required", "passed", "form_pending")}
                   for st in stages],
        "messages": [{**public_message(r), "stage": titles.get(r.get("step_id"), "")} for r in history],
    }}


@router.post("/sessions/{session_id}/steps/{step_id}/messages")
async def send_message(
    session_id: str,
    step_id: str,
    body: ChatMessageRequest,
    user: CurrentUser = Depends(get_current_user),
):
    return await _handle_message(session_id, step_id, (body.content or "").strip(), body.evaluate, user)


@router.post("/sessions/{session_id}/steps/{step_id}/attachments")
async def send_attachment(
    session_id: str,
    step_id: str,
    file: UploadFile = File(...),
    content: str = Form(default="", max_length=MAX_MESSAGE_CHARS),
    user: CurrentUser = Depends(get_current_user),
):
    """
    學生附檔傳訊息（#112）：取出文字 → 個資檢查 → 保存原始檔 → 和訊息一起交給機器人。
    取文字失敗、太長、檔名或內容含個資都回 400，不存、不扣次數。
    """
    data = await file.read(MAX_FILE_BYTES + 1)
    filename = (file.filename or "").strip() or "未命名檔案"
    try:
        text, file_type = await run_in_threadpool(extract_text, filename, data)
    except FileTextError as e:
        raise _error(400, e.code, e.message)
    if not text.strip():
        raise _error(400, "EMPTY_TEXT", "這個檔案讀不到文字（可能是掃描檔或圖片），請改上傳含文字的檔案或直接打字")
    if len(text) > MAX_ATTACHMENT_CHARS:
        raise _error(400, "ATTACHMENT_TOO_LONG",
                     f"檔案的文字太長（上限 {MAX_ATTACHMENT_CHARS:,} 字），請只上傳需要的部分")
    pii = detect_pii(text)
    if pii.has_risk:
        raise HTTPException(status_code=400, detail={
            "code": "PII_DETECTED",
            "message": f"檔案內容{pii.warning_message}",
            "detected_types": pii.detected_types,
        })
    try:
        files.check_upload(filename, data, text)  # 檔名也要過個資檢查；不寫入，放在扣次數之前
    except files.StoredFileError as e:
        raise _error(e.status_code, e.code, e.message, **e.detail)
    attachment = {"name": filename[:200], "type": file_type, "chars": len(text), "text": text}
    return await _handle_message(session_id, step_id, content.strip(), False, user, attachment=attachment,
                                 upload=(filename, data))


def _discard_file(db, file_id: str) -> None:
    """訊息沒存成功：剛存的原始檔也刪掉，不留下沒有訊息對應的檔"""
    try:
        files.delete_file(db, file_id)
    except Exception:  # noqa: BLE001
        logger.exception("訊息沒存成功，刪除剛存的附檔也失敗（file_id=%s）", file_id)


async def _handle_message(session_id: str, step_id: str, content: str, evaluate: bool, user: CurrentUser,
                          *, attachment: dict | None = None, upload: tuple[str, bytes] | None = None):
    session_id = parse_session_id(session_id)
    if not content and not evaluate and not attachment:
        raise _error(400, "EMPTY_MESSAGE", "請先輸入訊息")

    # 步驟一：個資偵測（命中就不存、不扣次數）
    pii = detect_pii(content)
    if content and pii.has_risk:
        raise HTTPException(status_code=400, detail={
            "code": "PII_DETECTED",
            "message": pii.warning_message,
            "detected_types": pii.detected_types,
        })

    db = get_supabase()
    # 一個模組一個聊天室（#108）：每個關卡都是聊天室的一個階段（還沒跑 030 的作答關卡也可以聊）
    step = _load_chat_step(db, step_id)
    module_id = step.get("module_id")

    # 步驟二：指派 → 解鎖 → Session → 扣次數（任一不過都不寫入、不扣）
    access = check_step_access(db, user, step)
    check_step_unlocked(db, user, step)
    linked_session_id = ensure_session(db, session_id, user.id)
    try:
        evaluator = evaluator_bot(step)
        bots = chat_partners(load_bots(db, step_id, module_id=module_id), evaluator)
        history_rows = load_history(db, user.id, step_id)
        # 機器人回覆時看整個模組最近的對話（跨階段接續）；評分只用這個階段的 history_rows
        context_rows = load_module_history(db, user.id, module_id) if module_id else history_rows
    except Exception as e:  # noqa: BLE001
        if migration_missing(e):
            raise _error(503, "MIGRATION_REQUIRED", "資料庫還沒更新：請執行 supabase/migrations/020_chat_rooms.sql")
        raise

    candidates = bots + ([evaluator] if evaluator and all(b.tool_id != evaluator.tool_id for b in bots) else [])
    mentioned = find_mention(content, candidates)
    wants_evaluation = evaluate or (evaluator is not None and mentioned is not None and mentioned.tool_id == evaluator.tool_id)
    if not wants_evaluation and not bots:
        raise _error(400, "NO_CHAT_BOTS", "這個聊天室還沒有可以對話的機器人，請老師到模組管理設定")

    # 本月 AI 預算用完 → 429，不存訊息、不扣次數（#81）。送出評分不擋：讓已經聊完的學生能完成這一關
    course_id = course_for_access(db, user.id, module_id, access)
    budget = None if wants_evaluation else check_budget(db, course_id=course_id, access_mode=access.mode)
    quota = consume_quota(db, access)
    student_key = practice._student_api_key(db, user, access)
    usage = practice._usage_context(db, user, access, course_id, step, student_key)

    # 學生附檔的原始檔（034）：扣完次數才存，存不成功就退回次數、不送出
    stored_file = None
    if attachment and upload and module_id:
        try:
            stored_file = await files.store_upload(
                purpose="chat_attachment", filename=upload[0], data=upload[1], text=attachment["text"],
                uploaded_by=user.id, user_id=user.id, module_id=module_id, step_id=step_id, course_id=course_id,
            )
        except files.StoredFileError as e:
            if quota:
                refund_quota(db, access)
            raise _error(e.status_code, e.code, e.message, **e.detail)
        attachment = {**attachment, "file_id": stored_file["id"]}

    student_row = None
    if content or attachment:
        row = {
            "user_id": user.id, "module_id": module_id, "step_id": step_id,
            "session_id": linked_session_id, "role": "student",
            "content": content or f"（上傳檔案：{attachment['name']}）",
        }
        if attachment:
            row["attachment"] = attachment
        try:
            student_row = save_message(db, row)
        except Exception as e:  # noqa: BLE001
            if stored_file:
                _discard_file(db, stored_file["id"])
            if attachment and ("attachment" in str(e) or migration_missing(e)):
                if quota:
                    refund_quota(db, access)
                raise _error(503, "MIGRATION_REQUIRED",
                             "資料庫還沒更新：請執行 supabase/migrations/031_tool_files_chat_attachments.sql")
            raise

    async def events() -> AsyncGenerator[str, None]:
        with use_api_key(student_key), track_usage(usage):
            try:
                yield practice._sse_event("message_saved", {
                    "message": public_message(student_row) if student_row else None,
                    "quota": quota,
                    "budget": budget,
                })
                if wants_evaluation:
                    async for event in _evaluate(db, user, step, evaluator, history_rows + ([student_row] if student_row else []),
                                                 linked_session_id):
                        yield event
                else:
                    async for event in _reply(db, user, step, bots, mentioned, context_rows, content, linked_session_id,
                                              attachment=attachment):
                        yield event
            except Exception as e:  # noqa: BLE001
                logger.error(f"chat error:\n{traceback.format_exc()}")
                yield practice._sse_event("error", {"message": "機器人回覆失敗，請稍後再試", "detail": str(e)})
                refunded = refund_quota(db, access) if quota else None
                if refunded:
                    yield practice._sse_event("quota_refunded", {"reason": "chat_error", "quota": refunded})

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


async def _reply(db, user, step, bots, mentioned, history_rows, content, session_id,
                 *, attachment: dict | None = None) -> AsyncGenerator[str, None]:
    """
    一則訊息只讓一個機器人回答：有 @ 就是它，否則交給調度員。
    history_rows = 整個模組的對話：最近 MODULE_CONTEXT_TURNS 則給機器人當上下文（跨階段接續），
    學習助教「同一個問題問了幾次」看整個模組。
    attachment = 學生這則附的檔（#112）：機器人讀得到內容；搜尋教材與參考檔時，沒打字就用檔案開頭當問題。
    """
    turns = to_turns(history_rows[-MODULE_CONTEXT_TURNS:])
    query = content or (f"{attachment['name']}\n{(attachment.get('text') or '')[:500]}" if attachment else "")
    message = with_attachment(content, attachment, ATTACHMENT_TURN_CHARS)
    if mentioned is not None:
        bot, routing = mentioned, {"by": "mention", "reason": f"學生 @{mentioned.name}"}
    elif len(bots) == 1:
        bot, routing = bots[0], {"by": "only_bot", "reason": "聊天室只有一個對話機器人"}
    else:
        bot, reason = await router_agent.route(query, turns, bots)
        routing = {"by": "router", "reason": reason}

    yield practice._sse_event("bot_selected", {"tool_id": bot.tool_id, "bot_name": bot.name, **routing})
    context = ""
    if bot.use_materials:
        # 學習助教（#67）：先查這門課的教材與學生自己的作答紀錄，再回答
        context, sources = await _tutor_context(db, user, step, query)
        routing["sources"] = sources
        yield practice._sse_event("materials_used", {"sources": sources})
        # 不直接給答案；同一個問題問到第 N 次才給（老師 11/24 確認）
        repeats = await count_same_question(query, prior_questions_to(history_rows, bot.tool_id))
        mode, rule = answer_policy(repeats + 1, get_settings().tutor_answer_after)
        routing["answer_mode"] = mode
        routing["times_asked"] = repeats + 1
        context = f"{rule}\n\n{context}"
    with usage_tool(bot.tool_id):  # 回覆與搜尋參考檔的費用記在回答的機器人名下
        # 老師放在這支機器人的參考檔（#112）：有才搜，搜到相關段落才放進 prompt
        reference = await _tool_reference(db, bot.tool_id, query)
        if reference:
            context = "\n\n".join(part for part in (context, reference[0]) if part)
            routing["sources"] = [*routing.get("sources", []), *reference[1]]
            yield practice._sse_event("materials_used", {"sources": routing["sources"]})
        text = await chat_bot_agent.reply(bot, bots, turns, message, context,
                                          message_chars=ATTACHMENT_MESSAGE_CHARS if attachment else MESSAGE_CHARS)
    row = save_message(db, {
        "user_id": user.id, "module_id": step.get("module_id"), "step_id": step["id"],
        "session_id": session_id, "role": "bot", "tool_id": bot.tool_id, "bot_name": bot.name,
        "content": text, "routing": routing,
    })
    yield practice._sse_event("bot_reply", {"message": public_message(row)})


async def _tool_reference(db, tool_id: str, query: str, *, for_evaluation: bool = False) -> tuple[str, list[str]] | None:
    """這支機器人的參考檔裡和 query 相關的段落；沒有參考檔或沒搜到回 None"""
    if not tool_id or tool_id not in tools_with_materials(db, [tool_id]):
        return None
    chunks = await search_tool_materials(db, tool_id, query)
    if not chunks:
        return None
    return tool_context_block(chunks, for_evaluation=for_evaluation), [c.label for c in chunks]


async def _tutor_context(db, user, step, question: str) -> tuple[str, list[str]]:
    """
    學習助教的參考資料：這門課的教材（向量搜尋，不跨課程）＋學生自己的作答紀錄。
    任一部分失敗都只記 log：沒有參考資料時助教會說「教材裡沒有找到」，不擋對話。
    """
    module_id = step.get("module_id")
    chunks, lines = [], []
    try:
        course_ids = courses_for_module(db, user.id, module_id, is_staff=user.is_staff)
        chunks = await search_materials(db, course_ids, question)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"教材搜尋失敗（是否尚未執行 migration 021？）：{e}")
    try:
        lines = own_attempt_lines(db, user.id, module_id)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"讀取作答紀錄失敗：{e}")
    return context_block(chunks, lines), [c.label for c in chunks]


async def _evaluate(db, user, step, evaluator, rows, session_id) -> AsyncGenerator[str, None]:
    """
    評分機器人評整段對話。結果照舊寫 step_attempts／ai_evaluations（AI 初評），
    老師之後在複核頁寫 teacher_reviews（教師判定），兩者分開存放。
    """
    if evaluator is None:
        raise RuntimeError("這個聊天室沒有評分機器人")
    transcript = transcript_for_evaluation(rows)
    if not transcript.strip():
        yield practice._sse_event("error", {"message": "還沒有對話內容可以評分，先和機器人聊聊再送出評分"})
        return

    tool = step.get("ai_tools") or {}
    scoring = has_rubric(tool.get("rubric_criteria"))
    pass_mode = effective_pass_mode(step, scoring)
    pass_score = step.get("pass_score") or 75
    system_prompt = tool.get("system_prompt") or "你是一位學前特殊教育的評分助理。"
    # 評分機器人的參考檔（#112）：用這個階段最近的對話搜尋，搜到的段落放進評分的 system prompt
    reference = await _tool_reference(db, evaluator.tool_id, transcript[-1500:], for_evaluation=True)
    if reference:
        system_prompt = f"{system_prompt}\n\n{reference[0]}"
    yield practice._sse_event("bot_selected", {
        "tool_id": evaluator.tool_id, "bot_name": evaluator.name, "by": "evaluate", "reason": "送出評分",
    })

    last = (
        db.table("step_attempts").select("attempt_number").eq("user_id", user.id).eq("step_id", step["id"])
        .order("attempt_number", desc=True).limit(1).execute()
    )
    attempt_number = ((last.data or [{}])[0].get("attempt_number") or 0) + 1
    attempt_row = {
        "user_id": user.id, "module_id": step.get("module_id"), "step_id": step["id"],
        "attempt_number": attempt_number, "user_input_content": transcript, "status": "submitted",
        "structured_data": {"source": "chat", "message_count": len(rows)},
    }
    if session_id:
        attempt_row["session_id"] = session_id
    attempt_res = db.table("step_attempts").insert(attempt_row).execute()
    attempt_id = attempt_res.data[0]["id"]
    yield practice._sse_event("score_start", {
        "attempt_id": attempt_id, "attempt_number": attempt_number, "pass_mode": pass_mode, "scoring": scoring,
    })

    rubric, final = None, None
    if scoring:
        rubric = normalize_rubric(tool.get("rubric_criteria"), pass_score, tool.get("scale_type"))
        async for chunk in practice.tutor_agent._evaluator.evaluate_stream(transcript, rubric, system_prompt):
            yield practice._sse_event(chunk["type"], chunk["data"])
            if chunk["type"] == "score_complete":
                final = chunk["data"]
        if final is None:
            raise RuntimeError("評分沒有完成")
        practice._insert_evaluation(db, {
            "attempt_id": attempt_id,
            "total_score": round(float(final.get("total_score", 0))),
            "dimension_scores": final.get("dimension_scores", []),
            "evidence_text": practice._collect_evidence(final.get("dimension_scores")),
            "feedback_text": final.get("overall_feedback", ""),
            "confidence": final.get("confidence"),
            "needs_teacher_review": bool(final.get("needs_teacher_review", False)),
            "detected_errors": [],
            # 評分當時的評分機器人版本（migration 022；還沒跑時 _insert_evaluation 會拿掉）
            "tool_version": tool.get("version"),
        })
        ai_passed = bool(final.get("passed"))
        summary = f"評分：{round(float(final.get('percentage', final.get('total_score', 0))))} 分\n{final.get('overall_feedback', '')}".strip()
    else:
        feedback = await practice.feedback_agent.feedback(transcript, system_prompt)
        yield practice._sse_event("feedback_complete", {"feedback": feedback})
        db.table("step_attempts").update(
            {"structured_data": {**attempt_row["structured_data"], "ai_feedback": feedback}}
        ).eq("id", attempt_id).execute()
        ai_passed, summary = None, feedback

    new_status = status_after_submit(pass_mode, ai_passed)
    if new_status:
        db.table("step_attempts").update({"status": new_status}).eq("id", attempt_id).execute()
    yield practice._sse_event("pass_status", practice._pass_status(pass_mode, new_status))
    if new_status == "passed":
        # 通過時抽出要傳給後面關卡的欄位（#84）；聊天室從整段對話抽
        structured = {**attempt_row["structured_data"], **({"ai_feedback": summary} if ai_passed is None else {})}
        values = await extract_and_save(db, attempt_id, step, transcript, structured)
        if values:
            yield practice._sse_event("forward_extracted", {"fields": values})

    row = save_message(db, {
        "user_id": user.id, "module_id": step.get("module_id"), "step_id": step["id"],
        "session_id": session_id, "role": "bot", "tool_id": evaluator.tool_id, "bot_name": evaluator.name,
        "content": summary, "routing": {"by": "evaluate", "reason": "送出評分"}, "attempt_id": attempt_id,
    })
    yield practice._sse_event("bot_reply", {"message": public_message(row)})
    refresh_learner_profile(db, user.id, step.get("module_id"), attempt_id)

    # 沒過：下一層「自動給」的提示附在後面，或連續低分時建議找老師（方案 C）
    if scoring and new_status == "revision_required":
        async for event in _after_failed_evaluation(db, user, step, evaluator, attempt_id, transcript, final,
                                                    rubric, session_id):
            yield event


# ──────────────────────────────────────────
# 分層提示（方案 C）
# ──────────────────────────────────────────

# 老師沒寫提示時，AI 依評分產生的提示最多幾層（避免學生一直按、一直花費用）
MAX_GENERATED_HINTS = 3
# 分數低於這個百分比、且這個階段已經沒過 ESCALATE_AFTER 次以上 → 建議找老師
ESCALATE_BELOW_PERCENT = 60
ESCALATE_AFTER = 3


def _step_attempts(db, user_id: str, step_id: str) -> list[dict]:
    rows = (
        db.table("step_attempts").select("id, attempt_number, status, user_input_content, ai_evaluations(dimension_scores)")
        .eq("user_id", user_id).eq("step_id", step_id).execute()
    ).data or []
    return sorted(rows, key=lambda a: a.get("attempt_number") or 0)


def _hints_used(db, attempts: list[dict]) -> int:
    """這個階段累計給過幾則提示（所有作答的 prompt_logs）"""
    ids = [a["id"] for a in attempts if a.get("id")]
    if not ids:
        return 0
    return len(db.table("prompt_logs").select("id").in_("attempt_id", ids).execute().data or [])


def hint_status(db, user_id: str, step: dict) -> dict:
    """
    聊天室要不要顯示「我需要提示」：
      available：可以再要一則（要先送出評分一次；提示還沒用完）
      used / total：已給幾則、老師寫了幾層（沒寫時 total = None，由 AI 產生，最多 MAX_GENERATED_HINTS）
    """
    tool = step.get("ai_tools") or {}
    plan = parse_teaching_strategy(tool.get("teaching_strategy"))
    try:
        attempts = _step_attempts(db, user_id, step["id"])
        used = _hints_used(db, attempts)
    except Exception as e:  # noqa: BLE001 - 查不到就不顯示按鈕，不擋聊天室
        logger.warning(f"讀取提示狀態失敗：{e}")
        return {"available": False, "used": 0, "total": plan.total_levels or None}
    limit = plan.total_levels or MAX_GENERATED_HINTS
    scoring = has_rubric(tool.get("rubric_criteria"))
    return {
        "available": bool(attempts) and used < limit and (plan.total_levels > 0 or scoring),
        "used": used,
        "total": plan.total_levels or None,
        "needs_attempt": not attempts,
    }


def _dimension_scores(attempt: dict | None) -> list[dict]:
    evaluation = (attempt or {}).get("ai_evaluations") or []
    if isinstance(evaluation, dict):
        evaluation = [evaluation]
    first = evaluation[0] if evaluation and isinstance(evaluation[0], dict) else {}
    return first.get("dimension_scores") or []


def _save_hint(db, user, step, evaluator, attempt_id: str, hint, session_id) -> dict:
    """提示寫進 prompt_logs（研究用）並存成一則聊天訊息"""
    db.table("prompt_logs").insert({
        "attempt_id": attempt_id,
        "hint_level": hint.level,
        "hint_content": hint.content,
        "hint_trigger": hint.trigger,
        "hint_source": hint.source,
    }).execute()
    content = f"💡 提示（第 {hint.level} 層）：{hint.content}"
    if hint.warn_copy:
        content += f"\n（{hint.to_event_data().get('warning')}）"
    return save_message(db, {
        "user_id": user.id, "module_id": step.get("module_id"), "step_id": step["id"],
        "session_id": session_id, "role": "bot", "tool_id": evaluator.tool_id if evaluator else None,
        "bot_name": evaluator.name if evaluator else "提示",
        "content": content, "attempt_id": attempt_id,
        "routing": {"by": "hint", "reason": "學生要求提示" if hint.trigger != TRIGGER_AUTO else "沒過，自動給提示",
                    "hint_level": hint.level, "hint_trigger": hint.trigger, "hint_source": hint.source},
    })


async def _after_failed_evaluation(db, user, step, evaluator, attempt_id, transcript, final, rubric,
                                   session_id) -> AsyncGenerator[str, None]:
    tool = step.get("ai_tools") or {}
    attempts = _step_attempts(db, user.id, step["id"])
    failed = sum(1 for a in attempts if a.get("status") == "revision_required")
    percent = float(final.get("percentage", final.get("total_score", 0)) or 0)

    if percent < ESCALATE_BELOW_PERCENT and failed >= ESCALATE_AFTER:
        practice._record_tutor_action(db, attempt_id, "escalate")
        row = save_message(db, {
            "user_id": user.id, "module_id": step.get("module_id"), "step_id": step["id"],
            "session_id": session_id, "role": "bot", "tool_id": evaluator.tool_id, "bot_name": evaluator.name,
            "content": f"這個階段已經試了 {failed} 次，建議先和老師討論卡住的地方，再繼續修改。",
            "attempt_id": attempt_id, "routing": {"by": "escalate", "reason": "連續低分，建議找老師"},
        })
        yield practice._sse_event("escalate", {"failed_attempts": failed})
        yield practice._sse_event("bot_reply", {"message": public_message(row)})
        return

    used = _hints_used(db, attempts) if attempts else 0
    plan = parse_teaching_strategy(tool.get("teaching_strategy"))
    if not plan.total_levels and used >= MAX_GENERATED_HINTS:
        return
    hint = await practice.hint_engine.next_hint(
        teaching_strategy=tool.get("teaching_strategy"),
        student_answer=transcript,
        dimension_scores=final.get("dimension_scores", []),
        hints_used=used,
        requested_by_student=False,
        rubric=rubric,
    )
    if hint is None:
        # 下一層要學生自己按，或提示已經給完
        yield practice._sse_event("hint_status", hint_status(db, user.id, step))
        return
    practice._record_tutor_action(db, attempt_id, "give_hint")
    row = _save_hint(db, user, step, evaluator, attempt_id, hint, session_id)
    yield practice._sse_event("hint", hint.to_event_data())
    yield practice._sse_event("bot_reply", {"message": public_message(row)})
    yield practice._sse_event("hint_status", hint_status(db, user.id, step))


@router.post("/sessions/{session_id}/steps/{step_id}/hint")
async def request_hint(session_id: str, step_id: str, user: CurrentUser = Depends(get_current_user)):
    """
    學生按「我需要提示」：給下一層提示（不論老師設的是自動給還是學生要了才給）。
    要先送出評分一次；提示用完時 hint = null。不扣每日次數。
    """
    session_id = parse_session_id(session_id)
    db = get_supabase()
    step = _load_chat_step(db, step_id)
    access = check_step_access(db, user, step)
    check_step_unlocked(db, user, step)
    linked_session_id = ensure_session(db, session_id, user.id)

    attempts = _step_attempts(db, user.id, step_id)
    if not attempts:
        raise _error(400, "NO_ATTEMPT_YET", "先送出評分一次，知道卡在哪裡之後才能給提示")
    tool = step.get("ai_tools") or {}
    plan = parse_teaching_strategy(tool.get("teaching_strategy"))
    used = _hints_used(db, attempts)
    if (plan.total_levels and used >= plan.total_levels) or (not plan.total_levels and used >= MAX_GENERATED_HINTS):
        return {"data": {"hint": None, "message": "這個階段的提示都給完了，可以試著問學習助教，或和老師討論。",
                         "status": hint_status(db, user.id, step)}}

    # AI 預算用完時不再產生提示（提示可能要呼叫 AI 改寫或產生）
    course_id = course_for_access(db, user.id, step.get("module_id"), access)
    check_budget(db, course_id=course_id, access_mode=access.mode)
    student_key = practice._student_api_key(db, user, access)
    usage = practice._usage_context(db, user, access, course_id, step, student_key)

    latest = attempts[-1]
    pass_score = step.get("pass_score") or 75
    rubric = normalize_rubric(tool.get("rubric_criteria"), pass_score, tool.get("scale_type"))
    with use_api_key(student_key), track_usage(usage):
        hint = await practice.hint_engine.next_hint(
            teaching_strategy=tool.get("teaching_strategy"),
            student_answer=latest.get("user_input_content") or "",
            dimension_scores=_dimension_scores(latest),
            hints_used=used,
            requested_by_student=True,
            rubric=rubric,
        )
    if hint is None:
        return {"data": {"hint": None, "message": "現在沒有可以給的提示，可以試著問學習助教，或和老師討論。",
                         "status": hint_status(db, user.id, step)}}
    row = _save_hint(db, user, step, evaluator_bot(step), latest["id"], hint, linked_session_id)
    return {"data": {"hint": hint.to_event_data(), "message": public_message(row),
                     "status": hint_status(db, user.id, step)}}
