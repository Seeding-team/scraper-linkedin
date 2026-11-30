"""Router for Crawl Exclude Sources (blacklist nhóm/trang/tác giả/kênh) & Proposals endpoints.

Mounted at prefix "/crawl-sources" in router.py.
"""

from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Query

from app.modules.all_platform.auth_deps import get_current_user, require_admin, require_admin_or_leader
from app.modules.all_platform.schemas import BaseResponse
from app.modules.all_platform.schemas.crawl_sources import (
    BulkApproveSourceProposalRequest,
    ExcludeSourceCreate,
    SourceProposalReject,
)
from app.modules.all_platform.services.crawl_exclude_source_service import (
    approve_source_proposal,
    bulk_approve_source_proposals,
    create_exclude_source,
    delete_exclude_source,
    list_exclude_sources,
    list_source_proposals,
    reject_source_proposal,
)

router = APIRouter()


def _error(exc: Exception) -> BaseResponse:
    return BaseResponse(success=False, message=str(exc))


# ── Exclude Sources (Nguồn loại trừ) ─────────────────────────────────────────


@router.get("/exclude")
def crawl_sources_list_exclude(
    platform: Optional[str] = Query(None, description="facebook, linkedin, threads, youtube hoặc None"),
    source_type: Optional[str] = Query(None, description="group, author, channel hoặc None"),
    status: Optional[str] = Query("active", description="active hoặc inactive"),
    user: dict[str, Any] = Depends(get_current_user),
) -> BaseResponse:
    """Mọi user đăng nhập đều có thể đọc danh sách nguồn loại trừ."""
    del user
    try:
        data = list_exclude_sources(platform=platform, source_type=source_type, status=status)
        return BaseResponse(success=True, data=data)
    except Exception as exc:
        return _error(exc)


@router.post("/exclude")
def crawl_sources_create_exclude(
    payload: ExcludeSourceCreate,
    user: dict[str, Any] = Depends(require_admin_or_leader),
) -> BaseResponse:
    """Admin hoặc Leader thêm nguồn loại trừ vào hệ thống."""
    try:
        data = create_exclude_source(payload.model_dump(exclude_unset=True), user)
        return BaseResponse(success=True, message="Đã thêm nguồn loại trừ", data=data)
    except Exception as exc:
        return _error(exc)


@router.delete("/exclude/{id}")
def crawl_sources_delete_exclude(
    id: str,
    user: dict[str, Any] = Depends(require_admin),
) -> BaseResponse:
    """Chỉ Admin mới có quyền xóa nguồn loại trừ."""
    try:
        data = delete_exclude_source(id, user)
        return BaseResponse(success=True, message="Đã xóa nguồn loại trừ", data=data)
    except Exception as exc:
        return _error(exc)


# ── Source Proposals (Đề xuất loại trừ nguồn) ────────────────────────────────


@router.get("/proposals")
def crawl_sources_list_proposals(
    status: Optional[str] = Query("pending", description="pending, approved, rejected, hoặc None cho tất cả"),
    user: dict[str, Any] = Depends(require_admin_or_leader),
) -> BaseResponse:
    """Admin và Leader xem danh sách các đề xuất loại trừ nguồn."""
    del user
    try:
        data = list_source_proposals(status=status)
        return BaseResponse(success=True, data=data)
    except Exception as exc:
        return _error(exc)


@router.post("/proposals/bulk-approve")
def crawl_sources_bulk_approve_proposals(
    payload: BulkApproveSourceProposalRequest,
    user: dict[str, Any] = Depends(require_admin),
) -> BaseResponse:
    """Admin duyệt hàng loạt danh sách đề xuất loại trừ nguồn."""
    try:
        data = bulk_approve_source_proposals(payload.proposal_ids, user)
        return BaseResponse(
            success=True,
            message=f"Đã duyệt {data.get('approved_count', 0)} đề xuất",
            data=data,
        )
    except Exception as exc:
        return _error(exc)


@router.post("/proposals/{id}/approve")
def crawl_sources_approve_proposal(
    id: str,
    user: dict[str, Any] = Depends(require_admin),
) -> BaseResponse:
    """Admin duyệt một đề xuất và tự động đưa vào crawl_exclude_sources."""
    try:
        data = approve_source_proposal(id, user)
        return BaseResponse(success=True, message="Đã duyệt đề xuất loại trừ nguồn", data=data)
    except Exception as exc:
        return _error(exc)


@router.post("/proposals/{id}/reject")
def crawl_sources_reject_proposal(
    id: str,
    payload: Optional[SourceProposalReject] = None,
    user: dict[str, Any] = Depends(require_admin),
) -> BaseResponse:
    """Admin từ chối một đề xuất loại trừ nguồn (lưu lại lý do, không xóa bản ghi)."""
    try:
        reason = payload.reason if payload else None
        data = reject_source_proposal(id, reason=reason, user=user)
        return BaseResponse(success=True, message="Đã từ chối đề xuất", data=data)
    except Exception as exc:
        return _error(exc)
