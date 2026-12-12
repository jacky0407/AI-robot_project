"""
課程教材 API（學習助教 RAG，#67，migration 021）— 限教師端

  GET    /api/courses/{course_id}/materials                         教材清單
  POST   /api/courses/{course_id}/materials                         新增（貼上文字）
  POST   /api/courses/{course_id}/materials/upload                  上傳檔案（pdf、docx、pptx、txt、md，#66；保存原始檔，#112）
  GET    /api/courses/{course_id}/materials/{material_id}/chunks    看切段結果
  PATCH  /api/courses/{course_id}/materials/{material_id}           改「學生可不可以看」（migration 033）
  DELETE /api/courses/{course_id}/materials/{material_id}           刪除（切段一起刪）

  新增與上傳都要帶 visible_to_students（老師上傳時要確認學生可不可以看，沒選就不收）。
  上傳另外可以選 for_bot（給機器人參考，預設是）與 downloadable（學生可下載原始檔，預設否），至少選一個；
  只給下載、不給機器人的檔不取向量、不進教材清單，在 GET /api/courses/{course_id}/files 看得到。

學生在課程頁看老師核准的教材（migration 033）— 課程 active 成員或教師

  GET    /api/courses/{course_id}/student-materials                 學生看得到的教材清單
  GET    /api/courses/{course_id}/student-materials/{material_id}   教材全文

機器人的參考檔（#112，migration 031）— 看：教師端；新增、刪除：機器人建立者或教授（同 api/teacher.can_edit_tool）

  GET    /api/teacher/tools/{tool_id}/materials                     參考檔清單（上傳的附 file：原始檔，可下載）
  POST   /api/teacher/tools/{tool_id}/materials                     新增（貼上文字）
  POST   /api/teacher/tools/{tool_id}/materials/upload              上傳檔案
  GET    /api/teacher/tools/{tool_id}/materials/{material_id}/chunks
  DELETE /api/teacher/tools/{tool_id}/materials/{material_id}

  只有這支機器人回答與評分時會查（api/chat.py）；不會給學習助教，也不跨機器人。

上傳的檔案取出文字（core/file_text.py）走同一個 add_material()，原始檔存進 Storage（core/files.py，migration 034）。
新增時先過個資檢查（core/privacy.py，檔名也要過），有個資整份不存、請老師修改。
原始檔存不成功時，剛新增的教材也刪掉，不留下「有文字、沒有原始檔」的半份。
"""

import logging
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from core.ai.llm_keys import use_api_key
from core.ai_usage import UsageContext, track_usage
from core.auth import CurrentUser, get_current_user, require_staff
from core.chat_room import migration_missing
from core.file_text import MAX_FILE_BYTES, FileTextError, extract_text
from core import files
from core.files import purge_storage
from core.materials import MAX_MATERIAL_CHARS, MaterialError, add_material, material_full_text
from database.client import get_supabase

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/courses", tags=["materials"])
tool_router = APIRouter(prefix="/api/teacher/tools", tags=["materials"])

MATERIAL_FIELDS = "id, course_id, title, source_type, char_count, chunk_count, created_at, visible_to_students"
STUDENT_MATERIAL_FIELDS = "id, title, source_type, char_count, created_at"
TOOL_MATERIAL_FIELDS = "id, tool_id, title, source_type, char_count, chunk_count, created_at"


class CreateMaterialRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=MAX_MATERIAL_CHARS)


class CreateCourseMaterialRequest(CreateMaterialRequest):
    # 必填：老師要明確選學生可不可以看（migration 033）
    visible_to_students: bool


class UpdateMaterialRequest(BaseModel):
    visible_to_students: bool


def _error(status_code: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, **extra})


def _migration_required(migration: str = "021_course_materials.sql") -> HTTPException:
    return _error(status.HTTP_503_SERVICE_UNAVAILABLE, "MIGRATION_REQUIRED",
                  f"資料庫還沒更新：請在 Supabase SQL Editor 執行 supabase/migrations/{migration}")


def _course_or_404(db, course_id: str) -> dict:
    res = db.table("courses").select("id, is_archived").eq("id", course_id).limit(1).execute()
    if not res.data:
        raise _error(status.HTTP_404_NOT_FOUND, "COURSE_NOT_FOUND", "找不到這門課程")
    return res.data[0]


def _run(fn, migration: str = "021_course_materials.sql"):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        if migration_missing(e) or _column_missing(e):
            raise _migration_required(migration if _column_missing(e) else "021_course_materials.sql")
        raise


def _column_missing(e: Exception) -> bool:
    """還沒跑 033：visible_to_students／content 欄位不存在（PostgREST PGRST204、Postgres 42703）"""
    text = str(e)
    return getattr(e, "code", None) in ("PGRST204", "42703") or "visible_to_students" in text


@router.get("/{course_id}/materials")
async def list_materials(course_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    course_id = str(course_id)
    _course_or_404(db, course_id)
    res = _run(lambda: db.table("course_materials").select(MATERIAL_FIELDS).eq("course_id", course_id)
               .order("created_at", desc=True).execute(), "033_student_visible_materials.sql")
    return {"data": res.data or []}


@router.post("/{course_id}/materials", status_code=status.HTTP_201_CREATED)
async def create_material(course_id: UUID, body: CreateCourseMaterialRequest, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    course_id = str(course_id)
    _course_or_404(db, course_id)
    return await _save(db, course_id, body.title, body.content, user, "text", visible_to_students=body.visible_to_students)


@router.post("/{course_id}/materials/upload", status_code=status.HTTP_201_CREATED)
async def upload_material(
    course_id: UUID,
    file: UploadFile = File(...),
    title: str = Form(default="", max_length=100),
    visible_to_students: Optional[bool] = Form(default=None),
    for_bot: bool = Form(default=True),
    downloadable: bool = Form(default=False),
    user: CurrentUser = Depends(require_staff),
):
    """
    上傳 pdf、docx、pptx、txt、md：取出文字 → 個資檢查（檔名與內容）→ 保存原始檔（#112）。
      for_bot = true      另外切段、算向量，學習助教會參考（和以前一樣）；這時 visible_to_students 必填
      downloadable = true 這門課的學生可以下載原始檔（給機器人的教材還要 visible_to_students 才下載得到）
    只依檔案內容判斷格式。
    """
    db = get_supabase()
    course_id = str(course_id)
    course = _course_or_404(db, course_id)
    if not for_bot and not downloadable:
        raise _error(status.HTTP_400_BAD_REQUEST, "NO_USE_SELECTED", "請至少勾選「給機器人參考」或「學生可下載」其中一項")
    if for_bot and visible_to_students is None:
        # 和以前沒帶 visible_to_students 一樣回 422：老師要確認學生可不可以在課程頁看
        raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "VISIBILITY_REQUIRED", "請選擇學生可不可以在課程頁看這份教材")
    if course.get("is_archived"):
        raise _error(status.HTTP_403_FORBIDDEN, "COURSE_ARCHIVED", "課程已封存，不能再上傳教材")

    upload = await _read_upload(file, title)
    if not for_bot:
        stored = await _store_file(None, purpose="course_material", filename=upload.filename, data=upload.data,
                                   text=upload.text, uploaded_by=user.id, course_id=course_id, downloadable=True)
        return {"data": {"file": files.public_file(stored)}, "message": "已上傳，這門課的學生可以下載這個檔案"}

    _check_file(upload)  # 先檢查檔名與格式，避免算完向量才被擋
    result = await _save(db, course_id, upload.title, upload.text, user, upload.source_type,
                         visible_to_students=visible_to_students)
    material_id = result["data"]["id"]
    stored = await _store_file(material_id, purpose="course_material", filename=upload.filename, data=upload.data,
                               text=upload.text, uploaded_by=user.id, course_id=course_id, material_id=material_id,
                               for_bot=True, downloadable=downloadable)
    result["data"]["file"] = files.public_file(stored)
    if downloadable and not visible_to_students:
        result["message"] = "已上傳；這份教材目前是「學生不能看」，學生要等你打開才能下載"
    return result


class _Upload:
    """讀好的上傳檔：原本的檔名與內容（存原始檔用）、取出的文字、教材名稱"""

    def __init__(self, filename: str, data: bytes, text: str, source_type: str, title: str):
        self.filename, self.data, self.text, self.source_type, self.title = filename, data, text, source_type, title


async def _read_upload(file: UploadFile, title: str) -> _Upload:
    """讀上傳的檔案並取出文字"""
    data = await file.read(MAX_FILE_BYTES + 1)
    filename = (file.filename or "").strip()
    try:
        text, source_type = await run_in_threadpool(extract_text, filename, data)
    except FileTextError as e:
        raise _error(status.HTTP_400_BAD_REQUEST, e.code, e.message)
    name = title.strip() or filename.rsplit(".", 1)[0].strip() or "未命名教材"
    return _Upload(filename, data, text, source_type, name[:100])


def _file_error(e: files.StoredFileError) -> HTTPException:
    return _error(e.status_code, e.code, e.message, **e.detail)


def _check_file(upload: _Upload) -> None:
    """存原始檔前的檢查（不寫入）。讀不到文字的檔交給 add_material() 回 EMPTY_MATERIAL，和以前一樣"""
    if not upload.text.strip():
        return
    try:
        files.check_upload(upload.filename, upload.data, upload.text)
    except files.StoredFileError as e:
        raise _file_error(e)


async def _store_file(rollback_material: Optional[str], **kwargs) -> dict:
    """存原始檔；失敗時把剛新增的教材（rollback_material）也刪掉，再回錯誤"""
    try:
        return await files.store_upload(**kwargs)
    except files.StoredFileError as e:
        if rollback_material:
            _discard_material(rollback_material)
        raise _file_error(e)
    except Exception:
        if rollback_material:
            _discard_material(rollback_material)
        raise


def _discard_material(material_id: str) -> None:
    try:
        get_supabase().table("course_materials").delete().eq("id", material_id).execute()  # 切段跟著刪（ON DELETE CASCADE）
    except Exception:  # noqa: BLE001
        logger.exception("原始檔沒存成功，刪除剛新增的教材也失敗，請手動刪除（material_id=%s）", material_id)


async def _save(db, course_id: str | None, title: str, text: str, user: CurrentUser, source_type: str,
                *, tool_id: str | None = None, visible_to_students: bool | None = None) -> dict:
    try:
        usage = UsageContext(db=db, user_id=user.id, course_id=course_id, access_mode="teacher")
        with use_api_key(None), track_usage(usage):  # 教材向量一律用平台金鑰，費用算在這門課（參考檔不算課程）
            material = await add_material(
                db, course_id=course_id, tool_id=tool_id, title=title, text=text, created_by=user.id,
                source_type=source_type, visible_to_students=visible_to_students,
            )
    except MaterialError as e:
        raise _error(status.HTTP_400_BAD_REQUEST, e.code, e.message, **e.detail)
    except Exception as e:  # noqa: BLE001
        if course_id and _column_missing(e):
            raise _migration_required("033_student_visible_materials.sql")
        if migration_missing(e) or (tool_id and "tool_id" in str(e)) or getattr(e, "code", None) == "23502":
            raise _migration_required("031_tool_files_chat_attachments.sql" if tool_id else "021_course_materials.sql")
        logger.error(f"新增教材失敗：{e}")
        raise _error(status.HTTP_502_BAD_GATEWAY, "EMBEDDING_FAILED", "教材處理失敗（AI 向量服務沒有回應），請稍後再試")
    fields = TOOL_MATERIAL_FIELDS if tool_id else MATERIAL_FIELDS
    return {"data": {k: material.get(k) for k in fields.split(", ")}}


@router.get("/{course_id}/materials/{material_id}/chunks")
async def list_chunks(course_id: UUID, material_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    res = _run(lambda: db.table("material_chunks").select("chunk_index, content")
               .eq("course_id", str(course_id)).eq("material_id", str(material_id)).order("chunk_index").execute())
    return {"data": res.data or []}


@router.patch("/{course_id}/materials/{material_id}")
async def update_material(course_id: UUID, material_id: UUID, body: UpdateMaterialRequest,
                          user: CurrentUser = Depends(require_staff)):
    """改「學生可不可以看」；之前沒有全文的舊教材，打開給學生時順便把切段拼回存成全文"""
    db = get_supabase()
    course_id, material_id = str(course_id), str(material_id)
    found = _run(lambda: db.table("course_materials").select("id, content").eq("course_id", course_id)
                 .eq("id", material_id).limit(1).execute(), "033_student_visible_materials.sql")
    if not found.data:
        raise _error(status.HTTP_404_NOT_FOUND, "MATERIAL_NOT_FOUND", "找不到這份教材")
    changes: dict = {"visible_to_students": body.visible_to_students}
    if body.visible_to_students and not found.data[0].get("content"):
        changes["content"] = material_full_text(db, found.data[0])
    res = _run(lambda: db.table("course_materials").update(changes).eq("course_id", course_id)
               .eq("id", material_id).execute(), "033_student_visible_materials.sql")
    row = (res.data or [{}])[0]
    return {"data": {"id": material_id, "visible_to_students": row.get("visible_to_students", body.visible_to_students)},
            "message": "學生可以在課程頁看到這份教材" if body.visible_to_students else "學生看不到這份教材了（學習助教仍會參考）"}


@router.delete("/{course_id}/materials/{material_id}")
async def delete_material(course_id: UUID, material_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    res = _run(lambda: db.table("course_materials").delete()
               .eq("course_id", str(course_id)).eq("id", str(material_id)).execute())
    if not res.data:
        raise _error(status.HTTP_404_NOT_FOUND, "MATERIAL_NOT_FOUND", "找不到這份教材")
    purge_storage(db)  # 原始檔的資料列已連帶刪除，這裡刪 Storage 的檔（034）
    return {"success": True, "message": "已刪除教材"}



# ──────────────────────────────────────────
# 學生在課程頁看老師核准的教材（migration 033）
# ──────────────────────────────────────────

def _require_course_reader(db, user: CurrentUser, course_id: str) -> None:
    """教師都可以看；學生要是這門課 active 的成員（同 api/course_modules 的課程模組）"""
    if user.is_staff:
        _course_or_404(db, course_id)
        return
    member = (db.table("course_members").select("status").eq("course_id", course_id)
              .eq("user_id", user.id).limit(1).execute())
    if not member.data or member.data[0].get("status") != "active":
        raise _error(status.HTTP_403_FORBIDDEN, "NOT_COURSE_MEMBER", "您尚未加入這門課程")


@router.get("/{course_id}/student-materials")
async def list_student_materials(course_id: UUID, user: CurrentUser = Depends(get_current_user)):
    """老師開放給學生看的教材（新的在前）；不含全文"""
    db = get_supabase()
    course_id = str(course_id)
    _require_course_reader(db, user, course_id)
    res = _run(lambda: db.table("course_materials").select(STUDENT_MATERIAL_FIELDS).eq("course_id", course_id)
               .eq("visible_to_students", True).order("created_at", desc=True).execute(),
               "033_student_visible_materials.sql")
    keys = STUDENT_MATERIAL_FIELDS.split(", ")
    return {"data": [{k: row.get(k) for k in keys} for row in res.data or []]}


@router.get("/{course_id}/student-materials/{material_id}")
async def get_student_material(course_id: UUID, material_id: UUID, user: CurrentUser = Depends(get_current_user)):
    """一份教材的全文；沒有開放給學生的教材一律當作找不到"""
    db = get_supabase()
    course_id, material_id = str(course_id), str(material_id)
    _require_course_reader(db, user, course_id)
    res = _run(lambda: db.table("course_materials").select(f"{STUDENT_MATERIAL_FIELDS}, content")
               .eq("course_id", course_id).eq("id", material_id).eq("visible_to_students", True)
               .limit(1).execute(), "033_student_visible_materials.sql")
    if not res.data:
        raise _error(status.HTTP_404_NOT_FOUND, "MATERIAL_NOT_FOUND", "找不到這份教材，可能已被老師收回")
    row = res.data[0]
    material = {k: row.get(k) for k in STUDENT_MATERIAL_FIELDS.split(", ")}
    material["content"] = material_full_text(db, row)
    return {"data": material}


# ──────────────────────────────────────────
# 機器人的參考檔（#112，migration 031）
# ──────────────────────────────────────────

def _tool_or_404(db, tool_id: str) -> dict:
    res = db.table("ai_tools").select("id, created_by").eq("id", tool_id).limit(1).execute()
    if not res.data:
        raise _error(status.HTTP_404_NOT_FOUND, "TOOL_NOT_FOUND", "找不到該 AI 機器人")
    return res.data[0]


def _require_tool_editor(db, user: CurrentUser, tool_id: str) -> None:
    from api.teacher import can_edit_tool

    if not can_edit_tool(user, _tool_or_404(db, tool_id)):
        raise _error(status.HTTP_403_FORBIDDEN, "PERMISSION_DENIED", "只有建立這支機器人的老師或教授可以修改參考檔")


def _run_tool(fn):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        if migration_missing(e) or "tool_id" in str(e):
            raise _migration_required("031_tool_files_chat_attachments.sql")
        raise


@tool_router.get("/{tool_id}/materials")
async def list_tool_materials(tool_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    tool_id = str(tool_id)
    _tool_or_404(db, tool_id)
    res = _run_tool(lambda: db.table("course_materials").select(TOOL_MATERIAL_FIELDS).eq("tool_id", tool_id)
                    .order("created_at", desc=True).execute())
    originals = files.files_by_material(db, tool_id=tool_id)
    return {"data": [{**m, "file": files.public_file(originals[m["id"]]) if m["id"] in originals else None}
                     for m in res.data or []]}


@tool_router.post("/{tool_id}/materials", status_code=status.HTTP_201_CREATED)
async def create_tool_material(tool_id: UUID, body: CreateMaterialRequest, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    tool_id = str(tool_id)
    _require_tool_editor(db, user, tool_id)
    return await _save(db, None, body.title, body.content, user, "text", tool_id=tool_id)


@tool_router.post("/{tool_id}/materials/upload", status_code=status.HTTP_201_CREATED)
async def upload_tool_material(
    tool_id: UUID,
    file: UploadFile = File(...),
    title: str = Form(default="", max_length=100),
    user: CurrentUser = Depends(require_staff),
):
    """上傳 pdf、docx、pptx、txt、md 給這支機器人當參考：取出文字 → 個資檢查 → 切段 → 向量 → 保存原始檔（教師端可下載）"""
    db = get_supabase()
    tool_id = str(tool_id)
    _require_tool_editor(db, user, tool_id)
    upload = await _read_upload(file, title)
    _check_file(upload)
    result = await _save(db, None, upload.title, upload.text, user, upload.source_type, tool_id=tool_id)
    material_id = result["data"]["id"]
    stored = await _store_file(material_id, purpose="tool_reference", filename=upload.filename, data=upload.data,
                               text=upload.text, uploaded_by=user.id, tool_id=tool_id, material_id=material_id,
                               for_bot=True)
    result["data"]["file"] = files.public_file(stored)
    return result


@tool_router.get("/{tool_id}/materials/{material_id}/chunks")
async def list_tool_chunks(tool_id: UUID, material_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    res = _run_tool(lambda: db.table("material_chunks").select("chunk_index, content")
                    .eq("tool_id", str(tool_id)).eq("material_id", str(material_id)).order("chunk_index").execute())
    return {"data": res.data or []}


@tool_router.delete("/{tool_id}/materials/{material_id}")
async def delete_tool_material(tool_id: UUID, material_id: UUID, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    tool_id = str(tool_id)
    _require_tool_editor(db, user, tool_id)
    res = _run_tool(lambda: db.table("course_materials").delete()
                    .eq("tool_id", tool_id).eq("id", str(material_id)).execute())
    if not res.data:
        raise _error(status.HTTP_404_NOT_FOUND, "MATERIAL_NOT_FOUND", "找不到這份參考檔")
    purge_storage(db)
    return {"success": True, "message": "已刪除參考檔"}
