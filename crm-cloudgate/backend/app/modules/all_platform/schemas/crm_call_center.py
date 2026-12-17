from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


class CallDiscovery(BaseModel):
    """Khai thac nhu cau: ten cong ty, linh vuc, nhu cau, mong muon."""

    company: Optional[str] = Field(default=None, max_length=500)
    industry: Optional[str] = Field(default=None, max_length=500)
    need: Optional[str] = Field(default=None, max_length=500)  # ma lua chon: website | ai | marketing | other (crm_cc_settings.need_options)
    need_other: Optional[str] = Field(default=None, max_length=500)  # bat buoc khi need = other
    expectation: Optional[str] = Field(default=None, max_length=500)
    available_time: Optional[str] = Field(default=None, max_length=500)  # gio khach ranh (bat buoc khi ban giao Nong)


class CrmLeadCallCreate(BaseModel):
    result: str
    note: Optional[str] = Field(default=None, max_length=2000)
    callback_at: Optional[str] = None
    discovery: Optional[CallDiscovery] = None
    idempotency_key: Optional[str] = Field(default=None, max_length=120)
    channel: Optional[str] = "manual"
    started_at: Optional[str] = None  # moc nhan vien bam nut Goi (canh bao mem 'chua ghi nhan sau 5 phut' - Task 4)


class CrmLeadCallUpdate(BaseModel):
    result: Optional[str] = None
    note: Optional[str] = Field(default=None, max_length=2000)
    callback_at: Optional[str] = None
    discovery: Optional[CallDiscovery] = None


class CrmLeadMessageCreate(BaseModel):
    channel: str
    content: str = Field(max_length=2000)
    idempotency_key: Optional[str] = Field(default=None, max_length=120)  # bam 2 lan khong gui 2 tin


class CrmLeadMarkWrongNumber(BaseModel):
    note: Optional[str] = Field(default=None, max_length=2000)


class CrmLeadClearDnc(BaseModel):
    note: Optional[str] = Field(default=None, max_length=2000)
