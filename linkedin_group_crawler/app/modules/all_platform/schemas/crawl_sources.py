"""Schemas for Crawl Exclude Sources (blacklist nhóm/trang/tác giả/kênh) & Proposals."""

from __future__ import annotations

from datetime import datetime
from typing import Optional
from pydantic import BaseModel, Field


class ExcludeSourceCreate(BaseModel):
    platform: str = Field(..., min_length=1, description="facebook, linkedin, threads, youtube")
    source_type: str = Field(..., description="group, author, hoặc channel")
    source_id: str = Field(..., min_length=1, description="ID của nhóm/tác giả/kênh cần loại trừ")
    source_label: Optional[str] = Field(None, description="Tên hiển thị (nhóm/tác giả/kênh)")
    status: str = Field("active", description="active hoặc inactive")


class SourceProposalReject(BaseModel):
    reason: Optional[str] = Field(None, description="Lý do từ chối đề xuất")


class BulkApproveSourceProposalRequest(BaseModel):
    proposal_ids: list[str] = Field(..., min_length=1, description="Danh sách ID đề xuất cần duyệt hàng loạt")


class ExcludeSourceResponse(BaseModel):
    id: str
    platform: str
    source_type: str
    source_id: str
    source_label: Optional[str] = None
    status: str
    created_by: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class SourceProposalResponse(BaseModel):
    id: str
    platform: str
    source_type: str
    source_id: str
    source_label: Optional[str] = None
    reason: Optional[str] = None
    source_post_id: Optional[str] = None
    status: str
    proposed_by: Optional[str] = None
    reviewed_by: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
