"""
上傳的原始檔：下載與管理（#112，migration 034）

  GET    /api/files/{file_id}/download     產生 5 分鐘有效的下載連結
  PATCH  /api/files/{file_id}              開放或收回學生下載（教師端，只限課程教材）
  DELETE /api/files/{file_id}              刪除教材檔或機器人的參考檔（教師端；學生附的檔不能單獨刪）
  GET    /api/courses/{course_id}/files    這門課的教材檔；學生只看得到可以下載的

誰可以下載：
  教師端            全部（含學生附的檔）
  學生              自己在聊天室附的檔；自己課程裡老師開放下載的教材
  其他一律 404，不透露檔案存不存在

上傳走各自的 API（教材、參考檔、聊天室附檔），存檔都呼叫 core/files.store_upload()。
這裡的函式都不是 async：FastAPI 會放到執行緒裡跑，等 Storage 回應時不會卡住其他人的請求。
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from core import files
from core.auth import CurrentUser, get_current_user, require_staff
from database.client import get_supabase

router = APIRouter(tags=["files"])


class UpdateFileRequest(BaseModel):
    downloadable: bool


def _error(status_code: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, **extra})


def _run(fn, *args):
    try:
        return fn(*args)
    except files.StoredFileError as e:
        raise _error(e.status_code, e.code, e.message, **e.detail)


def _not_found() -> HTTPException:
    return _error(404, "FILE_NOT_FOUND", "找不到這個檔案，可能已被刪除")


def _file_or_404(db, file_id: UUID) -> dict:
    file = _run(files.get_file, db, str(file_id))
    if not file:
        raise _not_found()
    return file


@router.get("/api/files/{file_id}/download")
def download_file(file_id: UUID, user: CurrentUser = Depends(get_current_user)):
    db = get_supabase()
    file = _file_or_404(db, file_id)
    if not files.can_download(db, user, file):
        raise _not_found()
    return {"data": {"url": _run(files.download_url, db, file), "filename": file["filename"],
                     "expires_in": files.DOWNLOAD_SECONDS}}


@router.patch("/api/files/{file_id}")
def update_file(file_id: UUID, body: UpdateFileRequest, user: CurrentUser = Depends(require_staff)):
    db = get_supabase()
    file = _file_or_404(db, file_id)
    if file["purpose"] != "course_material":
        raise _error(400, "NOT_COURSE_MATERIAL", "只有課程教材可以設定學生下載")
    db.table("stored_files").update({"downloadable": body.downloadable}).eq("id", file["id"]).execute()
    file["downloadable"] = body.downloadable
    if not body.downloadable:
        message = "學生不能下載這個檔案了"
    elif files.open_to_students(file):
        message = "這門課的學生可以下載這個檔案"
    else:
        message = "已設定，但這份教材目前是「學生不能看」，要一起打開學生才能下載"
    return {"data": files.public_file(file), "message": message}


@router.delete("/api/files/{file_id}")
def delete_file(file_id: UUID, user: CurrentUser = Depends(require_staff)):
    """只刪原始檔；取出的文字（教材、參考檔）留著，要一起刪請刪教材"""
    db = get_supabase()
    file = _file_or_404(db, file_id)
    if file["purpose"] == "chat_attachment":
        raise _error(400, "STUDENT_FILE", "學生附的檔不能單獨刪除，課程封存或帳號刪除時會一起刪")
    if file["purpose"] == "tool_reference":
        from api.materials import _require_tool_editor  # 同參考檔的規則：機器人建立者或教授

        _require_tool_editor(db, user, file["tool_id"])
    files.delete_file(db, file["id"])
    return {"success": True, "message": "已刪除檔案"}


@router.get("/api/courses/{course_id}/files")
def list_course_files(course_id: UUID, user: CurrentUser = Depends(get_current_user)):
    db = get_supabase()
    if not user.is_staff and not files.is_active_member(db, user.id, str(course_id)):
        raise _error(403, "NOT_COURSE_MEMBER", "您尚未加入這門課程")
    rows = _run(files.list_course_files, db, str(course_id))
    return {"data": [files.public_file(r) for r in rows if user.is_staff or files.open_to_students(r)]}
