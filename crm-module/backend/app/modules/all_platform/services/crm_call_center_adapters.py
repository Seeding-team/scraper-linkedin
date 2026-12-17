"""Diem cam (adapter) cho Call Center - KHONG goi/nhan that trong Task 1.

- CallProvider: gọi qua tổng đài. CRM chưa có tổng đài -> chỉ có ManualCallProvider (ghi nhận thủ công).
- MessageChannelAdapter: gui tin (Zalo/SMS/Email). Mac dinh DryRunAdapter (KHONG gui that, chi ghi nhat ky).
  Zalo THAT (ZaloMessageAdapter, dung backend Zalo san co) CHI duoc chon khi crm_cc_settings.message_adapter = 'zalo'
  VA kenh la Zalo; SMS / Email luon dry-run. Chinh sach an toan (allowlist, toc do, idempotency) o service Call Center.
"""
from __future__ import annotations

from typing import Any, Protocol

MESSAGE_CHANNELS: dict[str, str] = {"zalo": "Zalo", "sms": "SMS", "email": "Email"}


class CallProvider(Protocol):
    name: str

    def describe(self) -> dict[str, Any]: ...


class ManualCallProvider:
    """Ghi nhan cuoc goi thu cong (chua tich hop tong dai)."""

    name = "manual"

    def describe(self) -> dict[str, Any]:
        return {"provider": self.name, "integrated": False}


class MessageChannelAdapter(Protocol):
    name: str

    def send(self, *, lead: dict[str, Any], channel: str, content: str, actor_id: str | None) -> dict[str, Any]: ...


class DryRunAdapter:
    """Khong gui gi that - tra ket qua gia 'dry_run' de test/van hanh an toan."""

    name = "dry_run"

    def send(self, *, lead: dict[str, Any], channel: str, content: str, actor_id: str | None) -> dict[str, Any]:
        return {"status": "dry_run", "adapter": self.name, "channel": channel, "delivered": False}


_MESSAGE_ADAPTERS: dict[str, MessageChannelAdapter] = {"dry_run": DryRunAdapter()}
_CALL_PROVIDERS: dict[str, CallProvider] = {"manual": ManualCallProvider()}


def get_message_adapter(name: str | None = None, channel: str | None = None, **options: Any) -> MessageChannelAdapter:
    key = (name or "dry_run").strip().lower()
    if key == "zalo":
        if (channel or "").strip().lower() != "zalo":
            return _MESSAGE_ADAPTERS["dry_run"]  # SMS / Email van chi thu
        from app.modules.all_platform.services.crm_call_center_zalo import ZaloMessageAdapter

        return ZaloMessageAdapter(**options)
    adapter = _MESSAGE_ADAPTERS.get(key)
    if adapter is None:
        raise ValueError("Cấu hình message_adapter không hợp lệ (chỉ nhận 'dry_run' hoặc 'zalo').")
    return adapter


def get_call_provider(name: str | None = None) -> CallProvider:
    return _CALL_PROVIDERS.get((name or "manual").strip().lower(), _CALL_PROVIDERS["manual"])
