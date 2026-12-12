"""
上傳的原始檔（#112，migration 034）：存進 Supabase Storage、產生短時效下載連結、刪除

  存檔   store_upload()（async，API 用）／ save_upload()
  下載   can_download() 檢查權限 → download_url() 產生 5 分鐘有效的連結
  刪除   刪 stored_files 的列 → 資料庫觸發器把路徑記進 storage_deletions → purge_storage() 刪 Storage 的檔
         課程、機器人、教材、模組、帳號被刪時會連帶刪掉檔案的列，刪完呼叫 purge_storage() 即可；
         這次沒刪成功的留在 storage_deletions，下次上傳或刪除時會再試

規則：
  - bucket 是私有的，Storage 的路徑不給前端；路徑只用 id，不含檔名（檔名可能有學生姓名）
  - 存檔前一定要有取出的文字：讀不到文字的檔（掃描檔、圖片）沒辦法檢查個資，一律不存
  - 檔名與文字都過 core/privacy.detect_pii，命中就不存
"""

import logging
import uuid
from typing import Literal, Optional

from fastapi.concurrency import run_in_threadpool

from core.auth import CurrentUser
from core.file_text import MAX_FILE_BYTES, FileTextError, detect_type
from core.privacy import detect_pii
from database.client import get_supabase

logger = logging.getLogger(__name__)

BUCKET = "uploads"
MIGRATION = "034_stored_files.sql"
DOWNLOAD_SECONDS = 300
MAX_FILENAME_CHARS = 200
PURGE_BATCH = 100
PURGE_MAX_BATCHES = 50  # 一次請求最多刪 5,000 個，剩下的下次再刪

Purpose = Literal["course_material", "tool_reference", "chat_attachment"]

EXTENSIONS = {"pdf": "pdf", "docx": "docx", "pptx": "pptx", "text": "txt"}
CONTENT_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text": "text/plain",
}

# 連同教材「學生可不可以看」一起讀（033），學生下載時兩個都要開
FILE_FIELDS = (
    "id, purpose, course_id, tool_id, material_id, user_id, module_id, step_id, filename, file_type, "
    "size_bytes, char_count, storage_path, for_bot, downloadable, created_at, course_materials(visible_to_students)"
)
PUBLIC_KEYS = ("id", "purpose", "material_id", "filename", "file_type", "size_bytes", "char_count",
               "for_bot", "downloadable", "created_at")


class StoredFileError(Exception):
    """不能存檔或下載；API 轉成對應的 HTTP 狀態"""

    def __init__(self, status_code: int, code: str, message: str, detail: Optional[dict] = None):
        super().__init__(message)
        self.status_code, self.code, self.message, self.detail = status_code, code, message, detail or {}


def files_migration_missing(error: Exception) -> bool:
    """還沒跑 034：資料表不存在（Postgres 42P01、PostgREST PGRST205）"""
    return getattr(error, "code", None) in ("42P01", "PGRST205")


def _migration_required() -> StoredFileError:
    return StoredFileError(503, "MIGRATION_REQUIRED",
                           f"資料庫還沒更新：請在 Supabase SQL Editor 執行 supabase/migrations/{MIGRATION}")


def public_file(row: dict) -> dict:
    """回給前端的欄位（不含 Storage 路徑）"""
    return {k: row.get(k) for k in PUBLIC_KEYS}


# ── 存檔 ───────────────────────────────────────────────────────────────────


def check_upload(filename: str, data: bytes, text: str) -> str:
    """
    能不能存這個檔；回傳依內容判斷的格式。不寫入任何東西，聊天室可以在扣次數之前先呼叫。
    text = core/file_text.extract_text() 取出的文字。
    """
    if not data:
        raise StoredFileError(400, "EMPTY_FILE", "檔案是空的")
    if len(data) > MAX_FILE_BYTES:
        raise StoredFileError(400, "FILE_TOO_LARGE", f"檔案太大（上限 {MAX_FILE_BYTES // 1024 // 1024} MB）")
    try:
        file_type = detect_type(filename, data)
    except FileTextError as e:
        raise StoredFileError(400, e.code, e.message)
    if not (text or "").strip():
        raise StoredFileError(400, "EMPTY_TEXT", "這個檔案讀不到文字（可能是掃描檔或圖片），無法檢查個資，不能上傳")
    for label, value in (("檔名", filename or ""), ("檔案內容", text)):
        pii = detect_pii(value)
        if pii.has_risk:
            raise StoredFileError(400, "PII_DETECTED", f"{label}{pii.warning_message}",
                                  {"detected_types": pii.detected_types})
    return file_type


def _storage_path(purpose: Purpose, file_id: str, file_type: str, owner: dict) -> str:
    folder = {
        "course_material": f"materials/{owner.get('course_id')}",
        "tool_reference": f"tools/{owner.get('tool_id')}",
        "chat_attachment": f"chat/{owner.get('user_id')}/{owner.get('module_id')}",
    }[purpose]
    return f"{folder}/{file_id}.{EXTENSIONS[file_type]}"


def _check_owner(purpose: Purpose, owner: dict, downloadable: bool) -> None:
    """同 migration 034 的 CHECK：先在這裡擋，避免檔案傳完才被資料庫拒絕。這是程式寫錯，不是使用者的錯"""
    required = {
        "course_material": {"course_id"},
        "tool_reference": {"tool_id"},
        "chat_attachment": {"user_id", "module_id", "step_id"},
    }[purpose]
    optional = {
        "course_material": {"material_id"},
        "tool_reference": {"material_id"},
        "chat_attachment": {"course_id"},
    }[purpose]
    given = {k for k, v in owner.items() if v}
    if not required <= given or not given <= required | optional:
        raise ValueError(f"{purpose} 要給 {sorted(required)}，可以給 {sorted(optional)}，收到 {sorted(given)}")
    if downloadable and purpose != "course_material":
        raise ValueError("只有課程教材可以開放學生下載")


def save_upload(
    db, *, purpose: Purpose, filename: str, data: bytes, text: str, uploaded_by: str,
    course_id: Optional[str] = None, tool_id: Optional[str] = None, material_id: Optional[str] = None,
    user_id: Optional[str] = None, module_id: Optional[str] = None, step_id: Optional[str] = None,
    for_bot: bool = False, downloadable: bool = False,
) -> dict:
    """
    檢查 → 傳到 Storage → 寫入 stored_files，回傳那一列。任何一步失敗都不會留下半份。
      course_material  course_id；給機器人參考的再給 material_id（core/materials.add_material 的結果）
      tool_reference   tool_id、material_id
      chat_attachment  user_id、module_id、step_id；課程模式再給 course_id（課程封存時才刪得到）
    """
    owner = {"course_id": course_id, "tool_id": tool_id, "material_id": material_id,
             "user_id": user_id, "module_id": module_id, "step_id": step_id}
    _check_owner(purpose, owner, downloadable)
    file_type = check_upload(filename, data, text)

    if course_id:
        course = db.table("courses").select("id, is_archived").eq("id", course_id).limit(1).execute().data
        if not course:
            raise StoredFileError(404, "COURSE_NOT_FOUND", "找不到這門課程")
        if course[0].get("is_archived"):
            # 封存時已經刪過檔案，之後再存就沒有人會刪
            raise StoredFileError(403, "COURSE_ARCHIVED", "課程已封存，不能再上傳檔案")

    file_id = str(uuid.uuid4())
    path = _storage_path(purpose, file_id, file_type, owner)
    bucket = db.storage.from_(BUCKET)
    try:
        bucket.upload(path, data, {"content-type": CONTENT_TYPES[file_type]})
    except Exception as e:  # noqa: BLE001
        logger.exception("檔案傳到 Storage 失敗（%s）", path)
        raise StoredFileError(502, "STORAGE_FAILED", "檔案儲存失敗，請稍後再試") from e

    try:
        row = db.table("stored_files").insert({
            "id": file_id, "purpose": purpose, **{k: v for k, v in owner.items() if v},
            "uploaded_by": uploaded_by, "filename": (filename or "").strip()[-MAX_FILENAME_CHARS:] or "未命名檔案",
            "file_type": file_type, "size_bytes": len(data), "char_count": len(text),
            "storage_path": path, "for_bot": for_bot, "downloadable": downloadable,
        }).execute().data[0]
    except Exception as e:  # noqa: BLE001
        try:
            bucket.remove([path])
        except Exception:  # noqa: BLE001
            logger.exception("資料列寫入失敗，Storage 的檔也沒刪掉，請手動刪除：%s", path)
        if files_migration_missing(e):
            raise _migration_required() from e
        raise
    purge_storage(db)  # 順便補刪之前沒刪成功的
    return row


async def store_upload(**kwargs) -> dict:
    """
    save_upload() 的 async 版：傳檔可能要幾秒，放到執行緒裡跑才不會卡住其他人的請求。
    在執行緒裡另外取 Supabase client（同一個 client 不能同時給兩個執行緒用，見 database/client.py）。
    """
    return await run_in_threadpool(lambda: save_upload(get_supabase(), **kwargs))


# ── 讀取與下載 ───────────────────────────────────────────────────────────────


def get_file(db, file_id: str) -> Optional[dict]:
    try:
        rows = db.table("stored_files").select(FILE_FIELDS).eq("id", file_id).limit(1).execute().data
    except Exception as e:  # noqa: BLE001
        if files_migration_missing(e):
            raise _migration_required() from e
        raise
    return rows[0] if rows else None


def list_course_files(db, course_id: str) -> list[dict]:
    """這門課的教材檔（新的在前）；不含學生附的檔"""
    try:
        return (db.table("stored_files").select(FILE_FIELDS).eq("course_id", course_id)
                .eq("purpose", "course_material").order("created_at", desc=True).execute().data or [])
    except Exception as e:  # noqa: BLE001
        if files_migration_missing(e):
            raise _migration_required() from e
        raise


def files_by_material(db, *, tool_id: str) -> dict[str, dict]:
    """這支機器人的參考檔對應的原始檔（material_id → 檔案列）；還沒跑 034 或讀不到時回空的，不擋清單"""
    try:
        rows = (db.table("stored_files").select(FILE_FIELDS).eq("tool_id", tool_id)
                .eq("purpose", "tool_reference").execute().data or [])
    except Exception as e:  # noqa: BLE001
        if not files_migration_missing(e):
            logger.warning(f"讀取參考檔的原始檔失敗：{e}")
        return {}
    return {r["material_id"]: r for r in rows if r.get("material_id")}


def open_to_students(file: dict) -> bool:
    """
    學生可不可以下載這份教材檔：老師開了「學生可下載」，而且對應的教材沒有被收回。
    教材「學生可以看」關掉時（033），原始檔也不能下載，不然等於沒收回。
    """
    if file.get("purpose") != "course_material" or not file.get("downloadable"):
        return False
    if not file.get("material_id"):
        return True  # 只給下載、沒有給機器人的檔
    return bool((file.get("course_materials") or {}).get("visible_to_students"))


def is_active_member(db, user_id: str, course_id: str) -> bool:
    rows = (db.table("course_members").select("status").eq("course_id", course_id)
            .eq("user_id", user_id).limit(1).execute().data)
    return bool(rows) and rows[0].get("status") == "active"


def can_download(db, user: CurrentUser, file: dict) -> bool:
    if user.is_staff:
        return True
    if file.get("purpose") == "chat_attachment":
        return file.get("user_id") == user.id
    return open_to_students(file) and is_active_member(db, user.id, file["course_id"])


def download_url(db, file: dict) -> str:
    """DOWNLOAD_SECONDS 內有效的連結；一律當附件下載（用原本的檔名），不在瀏覽器裡打開"""
    try:
        signed = db.storage.from_(BUCKET).create_signed_url(
            file["storage_path"], DOWNLOAD_SECONDS, {"download": file["filename"]})
        return signed["signedURL"]
    except Exception as e:  # noqa: BLE001
        logger.exception("產生下載連結失敗（file_id=%s）", file.get("id"))
        raise StoredFileError(502, "STORAGE_FAILED", "無法產生下載連結，請稍後再試") from e


# ── 刪除 ───────────────────────────────────────────────────────────────────


def purge_storage(db) -> int:
    """
    刪掉 storage_deletions 裡的檔，回傳刪了幾個。
    失敗只記 log、不往外拋：資料列已經刪了（沒有人能再下載），檔案留在清單裡下次再刪。
    """
    removed = 0
    try:
        for _ in range(PURGE_MAX_BATCHES):
            rows = db.table("storage_deletions").select("storage_path").limit(PURGE_BATCH).execute().data
            if not isinstance(rows, list) or not rows:
                return removed
            paths = [r["storage_path"] for r in rows]
            db.storage.from_(BUCKET).remove(paths)
            db.table("storage_deletions").delete().in_("storage_path", paths).execute()
            removed += len(paths)
        return removed
    except Exception as e:  # noqa: BLE001
        if not files_migration_missing(e):
            logger.warning(f"清除 Storage 的檔案失敗，下次會再試：{e}")
        return removed


def _delete_where(db, column: str, value: str) -> int:
    """刪掉符合條件的檔案，回傳幾個；還沒跑 034 就是沒有檔案。其他錯誤往外拋"""
    try:
        rows = db.table("stored_files").delete().eq(column, value).execute().data or []
    except Exception as e:  # noqa: BLE001
        if files_migration_missing(e):
            return 0
        raise
    if rows:
        purge_storage(db)
    return len(rows)


def delete_file(db, file_id: str) -> int:
    return _delete_where(db, "id", file_id)


def delete_course_files(db, course_id: str) -> int:
    """課程封存（結束）：這門課的教材原始檔、學生附的檔都刪掉（老師 2026-11-30 確認）；取出的文字與聊天紀錄保留"""
    return _delete_where(db, "course_id", course_id)


def delete_user_files(db, user_id: str) -> int:
    """學生帳號去識別化：他附的檔都刪掉（檔名、文件屬性裡的作者可能是本人姓名）"""
    return _delete_where(db, "user_id", user_id)


def anonymize_attachment_names(db, user_id: str) -> None:
    """學生帳號去識別化：聊天紀錄裡的附檔名稱也換掉（「王小明的作業.docx」→「學生附檔.docx」），內容保留"""
    rows = db.table("chat_messages").select("*").eq("user_id", user_id).eq("role", "student").execute().data or []
    for row in rows:
        attachment = row.get("attachment")
        if not isinstance(attachment, dict) or not attachment.get("name"):
            continue
        old = attachment["name"]
        new = f"學生附檔.{EXTENSIONS.get(attachment.get('type'), 'txt')}"
        db.table("chat_messages").update({
            "attachment": {**attachment, "name": new},
            "content": (row.get("content") or "").replace(old, new),
        }).eq("id", row["id"]).execute()
