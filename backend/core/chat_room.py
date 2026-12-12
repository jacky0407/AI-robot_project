"""
多機器人聊天室的資料存取（#68，migration 020）

聊天室關卡（module_steps.step_type = 'chat'）：
  - 評分機器人 = 關卡本身的 module_steps.tool_id（ai_tools 帶評分規準與通過方式）
  - 對話機器人 = chat_room_bots（名稱、出場時機）
  - 對話 = chat_messages，一位學生在一個關卡一串對話

評分機器人在聊天室裡也能被 @，被 @ 時代表學生要送出評分（api/chat.py）。

一個模組一個聊天室（#108，migration 030）：學生畫面把整個模組合成一間連續的聊天室，關卡是裡面的「階段」。
  - 對話機器人可以只在某個階段出場（chat_room_bots.step_id），也可以整個模組共用（module_id、step_id 為 NULL）
  - 階段沒有任何對話機器人時，由評分機器人陪學生對話（chat_partners）
  - 訊息仍記在各階段的 step_id 底下；機器人回覆時看得到整個模組最近的對話，評分只評這個階段的對話

學生附檔（#112，migration 031）：chat_messages.attachment = {"name", "type", "chars", "text"}，
  text 是取出的文字（已過個資檢查，原始檔不保存）；機器人回覆與評分都讀得到內容。
"""

import re
from typing import Optional

from core.ai.agents.chat_agents import ATTACHMENT_MESSAGE_CHARS, MESSAGE_CHARS, ChatBot, ChatTurn

BOT_SELECT_020 = "id, tool_id, display_name, when_to_use, sort_order, ai_tools(id, title, system_prompt, role_instruction, status)"
# migration 021 之後：用 * 一起讀 use_materials（學習助教）與 tool_version（024，停在舊版）
BOT_SELECT = "*, ai_tools(id, title, system_prompt, role_instruction, status, version)"
# 用 *：還沒跑 031 時沒有 attachment 欄位，照樣讀得到
MESSAGE_SELECT = "*"

# 一次讀進來的對話則數（畫面與 prompt 共用）；評分時讀整串
HISTORY_LOAD_LIMIT = 200
# 整個模組的對話（模組聊天室畫面）
MODULE_HISTORY_LIMIT = 500
# 機器人回覆時參考的整個模組最近對話則數（跨階段接續）
MODULE_CONTEXT_TURNS = 40
# 送去評分的對話字數上限（太長就從最舊的捨棄）；附檔會讓對話變長，所以比作答字數上限寬
TRANSCRIPT_CHARS = 20000
# 附檔內容：一份檔案取出的文字上限（超過請學生只上傳需要的部分）、放進對話與評分的字數
MAX_ATTACHMENT_CHARS = 30000
ATTACHMENT_TURN_CHARS = 6000
ATTACHMENT_TRANSCRIPT_CHARS = 8000

UNDEFINED_TABLE = "42P01"
UNDEFINED_COLUMN = "42703"
TABLE_NOT_FOUND = "PGRST205"


def is_chat_step(step: dict) -> bool:
    return isinstance(step, dict) and step.get("step_type") == "chat"


def migration_missing(error: Exception) -> bool:
    """還沒跑 020（沒有 chat_* 資料表或 step_type 欄位）"""
    code = getattr(error, "code", None)
    return code in (UNDEFINED_TABLE, UNDEFINED_COLUMN, TABLE_NOT_FOUND)


def evaluator_bot(step: dict) -> Optional[ChatBot]:
    tool = step.get("ai_tools") or {}
    if not tool:
        return None
    return ChatBot(
        tool_id=str(step.get("tool_id") or tool.get("id") or ""),
        name=(tool.get("title") or "評分機器人").strip(),
        when_to_use="學生要送出評分時",
        system_prompt=tool.get("system_prompt") or "",
        role_instruction=tool.get("role_instruction") or "",
    )


def _select_bots(db, step_id: str, column: str = "step_id"):
    """還沒跑 021（沒有 use_materials）時退回舊欄位：聊天室照常，只是沒有學習助教"""
    try:
        return db.table("chat_room_bots").select(BOT_SELECT).eq(column, step_id).order("sort_order").execute()
    except Exception as e:  # noqa: BLE001
        if getattr(e, "code", None) != UNDEFINED_COLUMN or "use_materials" not in str(e):
            raise
        return db.table("chat_room_bots").select(BOT_SELECT_020).eq(column, step_id).order("sort_order").execute()


def _shared_rows(db, module_id: Optional[str]) -> list[dict]:
    """整個模組共用的對話機器人；還沒跑 030（沒有 module_id 欄位）時當作沒有"""
    if not module_id:
        return []
    try:
        res = _select_bots(db, module_id, "module_id")
    except Exception as e:  # noqa: BLE001
        if migration_missing(e) or "module_id" in str(e):
            return []
        raise
    return [r for r in res.data or [] if not r.get("step_id")]


def load_bots(db, step_id: str, *, published_only: bool = True, module_id: Optional[str] = None) -> list[ChatBot]:
    """
    聊天室的對話機器人（不含評分機器人），依 sort_order；已封存或未發布的機器人學生端不出現。
    有 module_id 時再加上整個模組共用的機器人（排在這個階段自己的後面；同一支或同名的以階段的為準）。
    """
    from core.tool_lock import apply_locked_version

    res = _select_bots(db, step_id)
    stage_rows = sorted(res.data or [], key=lambda r: r.get("sort_order") or 0)
    shared = sorted(_shared_rows(db, module_id), key=lambda r: r.get("sort_order") or 0)
    bots = []
    cache: dict = {}
    seen_tools: set = set()
    seen_names: set = set()
    for row in stage_rows + shared:
        # 模組停在這支機器人的舊版時，用那一版的角色與指令（#89，migration 024）
        apply_locked_version(db, row, cache=cache)
        tool = row.get("ai_tools") or {}
        if published_only and tool.get("status") != "published":
            continue
        name = (row.get("display_name") or tool.get("title") or "機器人").strip()
        if str(row.get("tool_id")) in seen_tools or name.lower() in seen_names:
            continue
        seen_tools.add(str(row.get("tool_id")))
        seen_names.add(name.lower())
        bots.append(ChatBot(
            tool_id=str(row.get("tool_id")),
            name=name,
            when_to_use=row.get("when_to_use") or "",
            system_prompt=tool.get("system_prompt") or "",
            role_instruction=tool.get("role_instruction") or "",
            use_materials=bool(row.get("use_materials")),
        ))
    return bots


def chat_partners(bots: list[ChatBot], evaluator: Optional[ChatBot]) -> list[ChatBot]:
    """
    學生一般訊息可以由誰回答。老師沒設定任何對話機器人的階段（例如原本的作答關卡轉過來的），
    由評分機器人陪學生對話；這時 @ 評分機器人仍然是「送出評分」。
    """
    if bots or evaluator is None:
        return bots
    return [ChatBot(
        tool_id=evaluator.tool_id,
        name=evaluator.name,
        when_to_use="這個階段的對話",
        system_prompt=evaluator.system_prompt,
        role_instruction=evaluator.role_instruction,
    )]


def load_bot_rows(db, step_id: str, *, column: str = "step_id") -> list[dict]:
    """教師端設定頁用：原始的 chat_room_bots（含機器人名稱與狀態）；column = module_id 時是模組共用的"""
    if column == "module_id":
        rows = sorted(_shared_rows(db, step_id), key=lambda r: r.get("sort_order") or 0)
    else:
        res = _select_bots(db, step_id)
        rows = sorted(res.data or [], key=lambda r: r.get("sort_order") or 0)
    return [{
        "id": r.get("id"),
        "tool_id": r.get("tool_id"),
        "display_name": r.get("display_name"),
        "when_to_use": r.get("when_to_use") or "",
        "sort_order": r.get("sort_order") or 0,
        "use_materials": bool(r.get("use_materials")),
        "tool_version": r.get("tool_version"),  # 停在第幾版（migration 024）；None = 跟著最新版
        "tool_title": (r.get("ai_tools") or {}).get("title"),
        "tool_status": (r.get("ai_tools") or {}).get("status"),
    } for r in rows]


def find_mention(text: str, bots: list[ChatBot]) -> Optional[ChatBot]:
    """
    訊息裡第一個 @名字 對到的機器人；名字可以含空白，取最長的那個（「@IEP 小幫手」優先於「@IEP」）。
    對不到任何機器人回 None（交給調度員）。
    """
    for match in re.finditer(r"[@＠]", text or ""):
        rest = text[match.end():].lstrip()
        candidates = [b for b in bots if b.name and rest.lower().startswith(b.name.lower())]
        if candidates:
            return max(candidates, key=lambda b: len(b.name))
    return None


def load_history(db, user_id: str, step_id: str, limit: int = HISTORY_LOAD_LIMIT) -> list[dict]:
    """這位學生在這個關卡的對話，舊 → 新"""
    res = (
        db.table("chat_messages")
        .select(MESSAGE_SELECT)
        .eq("user_id", user_id)
        .eq("step_id", step_id)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    rows = res.data or []
    return sorted(rows, key=lambda r: r.get("created_at") or "")


def load_module_history(db, user_id: str, module_id: str, limit: int = MODULE_HISTORY_LIMIT) -> list[dict]:
    """這位學生在整個模組（所有階段）的對話，舊 → 新；每則帶 step_id"""
    res = (
        db.table("chat_messages")
        .select(MESSAGE_SELECT)
        .eq("user_id", user_id)
        .eq("module_id", module_id)
        .order("created_at", desc=True)
        .limit(limit)
        .execute()
    )
    rows = res.data or []
    return sorted(rows, key=lambda r: r.get("created_at") or "")


def attachment_of(row: dict) -> Optional[dict]:
    att = row.get("attachment") if isinstance(row, dict) else None
    return att if isinstance(att, dict) and att.get("name") else None


def with_attachment(content: str, attachment: Optional[dict], limit: int) -> str:
    """學生訊息＋附檔內容（給機器人讀、給評分機器人評）"""
    if not attachment:
        return content
    text = (attachment.get("text") or "").strip()
    if len(text) > limit:
        text = text[:limit] + "…（後面省略）"
    return f"{content}\n\n〔學生附檔：{attachment['name']}〕\n{text}".strip()


def to_turns(rows: list[dict]) -> list[ChatTurn]:
    turns = []
    for r in rows:
        att = attachment_of(r)
        turns.append(ChatTurn(
            role=r.get("role") or "student",
            content=with_attachment(r.get("content") or "", att, ATTACHMENT_TURN_CHARS),
            bot_name=r.get("bot_name"),
            max_chars=ATTACHMENT_MESSAGE_CHARS if att else MESSAGE_CHARS,
        ))
    return turns


def save_message(db, row: dict) -> dict:
    res = db.table("chat_messages").insert(row).execute()
    return (res.data or [row])[0]


def transcript_for_evaluation(rows: list[dict], limit: int = TRANSCRIPT_CHARS) -> str:
    """
    整段對話整理成評分機器人要評的文字（存進 step_attempts.user_input_content）。
    太長時從最舊的捨棄，保留最近的對話；評分結果本身的訊息不放進去。
    """
    lines = []
    for r in rows:
        if (r.get("routing") or {}).get("by") == "evaluate" and r.get("role") == "bot":
            continue
        speaker = "學生" if r.get("role") == "student" else (r.get("bot_name") or "機器人")
        content = with_attachment((r.get("content") or "").strip(), attachment_of(r), ATTACHMENT_TRANSCRIPT_CHARS)
        lines.append(f"{speaker}：{content}")

    kept, total = [], 0
    for line in reversed(lines):
        total += len(line) + 1
        if total > limit and kept:
            break
        kept.append(line)
    return "\n".join(reversed(kept))


def _public_attachment(att: dict) -> dict:
    out = {k: att.get(k) for k in ("name", "type", "chars")}
    if att.get("file_id"):
        out["file_id"] = att["file_id"]
    return out


def public_message(row: dict) -> dict:
    """回給前端的訊息（不含內部欄位）"""
    routing = row.get("routing") or {}
    return {
        "id": row.get("id"),
        "role": row.get("role"),
        "bot_name": row.get("bot_name"),
        "tool_id": row.get("tool_id"),
        "content": row.get("content"),
        "routed_by": routing.get("by"),
        # 分層提示（routing.by = hint）：第幾層、自動給還是學生要的、老師寫的還是 AI 產生的
        "hint": {"level": routing.get("hint_level"), "trigger": routing.get("hint_trigger"),
                 "source": routing.get("hint_source")} if routing.get("by") == "hint" else None,
        # 學習助教引用的教材段落（例如「IEP 撰寫指引・第 2 段」）
        "sources": routing.get("sources") or [],
        "attempt_id": row.get("attempt_id"),
        "step_id": row.get("step_id"),
        # 學生附檔：只回檔名、格式、字數（內容不回給前端）；有保存原始檔的多 file_id，用 GET /api/files/:id/download 下載
        "attachment": _public_attachment(att) if (att := attachment_of(row)) else None,
        "created_at": row.get("created_at"),
    }
