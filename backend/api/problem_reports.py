"""
問題回報 API（#91，migration 037；規則在 core/problem_reports.py）

  POST  /api/problem-reports                         任何登入者回報問題
        body: {category, description, target_type?, target_id?, course_id?, page?}
  GET   /api/problem-reports/mine                    我回報過的（含處理狀態與處理結果）

  GET   /api/admin/problem-reports?status=&category=&course_id=   回報清單，附被回報的內容與可以做的處理（只限教授）
  GET   /api/admin/problem-reports/{id}
  PATCH /api/admin/problem-reports/{id}              {status?, resolution_note?}：更新狀態、記錄處理結果
  POST  /api/admin/problem-reports/{id}/actions      {action}：mask 遮蔽／exclude_research／include_research／delete

管理者的每個操作都寫進操作紀錄（audit_logs）。帳號層級的限制（停用帳號）用 /api/admin/accounts。
"""

from typing import Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from core import files
from core import problem_reports as pr
from core.audit import record
from core.auth import CurrentUser, get_current_user, require_owner
from database.client import get_supabase

router = APIRouter(tags=["Problem reports"])

Category = Literal["technical", "content", "privacy", "ai_response"]
TargetType = Literal["chat_message", "attempt", "form_response"]
Status = Literal["open", "in_progress", "resolved", "dismissed"]
MIGRATION = "037_problem_reports.sql"


class _Body(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)


class CreateReportRequest(_Body):
    category: Category
    description: str = Field(min_length=1, max_length=2000)
    target_type: Optional[TargetType] = None
    target_id: Optional[UUID] = None
    course_id: Optional[UUID] = None
    page: Optional[str] = Field(default=None, max_length=2000)


class UpdateReportRequest(_Body):
    status: Optional[Status] = None
    resolution_note: Optional[str] = Field(default=None, max_length=2000)


class ActionRequest(_Body):
    action: Literal["mask", "exclude_research", "include_research", "delete"]


def _error(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _run(fn):
    """core 的錯誤轉成 HTTP 錯誤；還沒跑 037 回 503"""
    try:
        return fn()
    except pr.ReportError as e:
        raise _error(e.status_code, e.code, e.message)
    except Exception as e:  # noqa: BLE001
        if pr.migration_missing(e):
            raise _error(503, "MIGRATION_REQUIRED",
                         f"資料庫還沒更新：請在 Supabase SQL Editor 執行 supabase/migrations/{MIGRATION}")
        raise


def _s(value) -> Optional[str]:
    return str(value) if value is not None else None


@router.post("/api/problem-reports", status_code=201)
async def create_report(body: CreateReportRequest, user: CurrentUser = Depends(get_current_user)):
    db = get_supabase()
    row = _run(lambda: pr.create_report(
        db, reporter_id=user.id, is_staff=user.is_staff, category=body.category, description=body.description,
        target_type=body.target_type, target_id=_s(body.target_id), course_id=_s(body.course_id), page=body.page,
        is_member=lambda uid, cid: files.is_active_member(db, uid, cid),
    ))
    return {"data": {"id": row.get("id"), "status": row.get("status")}, "message": "已收到回報，管理者會盡快處理"}


@router.get("/api/problem-reports/mine")
async def list_my_reports(user: CurrentUser = Depends(get_current_user)):
    db = get_supabase()
    return {"data": _run(lambda: pr.my_reports(db, user.id))}


@router.get("/api/admin/problem-reports")
async def list_reports(
    status: Optional[Status] = Query(None),
    category: Optional[Category] = Query(None),
    course_id: Optional[UUID] = Query(None),
    user: CurrentUser = Depends(require_owner),
):
    db = get_supabase()
    return {"data": _run(lambda: pr.list_reports(db, status=status, category=category, course_id=_s(course_id)))}


@router.get("/api/admin/problem-reports/{report_id}")
async def get_report(report_id: UUID, user: CurrentUser = Depends(require_owner)):
    db = get_supabase()
    return {"data": _run(lambda: pr.describe(db, pr.get_report(db, str(report_id))))}


@router.patch("/api/admin/problem-reports/{report_id}")
async def update_report(report_id: UUID, body: UpdateReportRequest, user: CurrentUser = Depends(require_owner)):
    if body.status is None and body.resolution_note is None:
        raise _error(400, "NOTHING_TO_UPDATE", "請提供 status 或 resolution_note")
    db = get_supabase()
    row = _run(lambda: pr.update_report(db, str(report_id), handler_id=user.id, status=body.status,
                                        resolution_note=body.resolution_note))
    record(db, user, "problem_report.update", target_type="problem_report", target_id=report_id,
           detail={"status": body.status, "note_updated": body.resolution_note is not None})
    return {"data": _run(lambda: pr.describe(db, row)), "message": "已更新"}


@router.post("/api/admin/problem-reports/{report_id}/actions")
async def apply_action(report_id: UUID, body: ActionRequest, user: CurrentUser = Depends(require_owner)):
    db = get_supabase()
    data = _run(lambda: pr.apply_action(db, str(report_id), body.action, actor_id=user.id,
                                        delete_file=files.delete_file))
    record(db, user, f"problem_report.{body.action}", target_type=data.get("target_type"),
           target_id=data.get("target_id"), detail={"report_id": str(report_id)})
    messages = {
        "mask": "已遮蔽，並排除研究匯出（原文無法復原）",
        "exclude_research": "已排除研究匯出",
        "include_research": "已放回研究匯出",
        "delete": "已刪除這則訊息",
    }
    return {"data": data, "message": messages[body.action]}
