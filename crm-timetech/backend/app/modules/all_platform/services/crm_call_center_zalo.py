"""Noi Call Center voi backend Zalo SAN CO trong crm-module (cung module, khong import cheo module).

- Gui: tai khoan Zalo DUNG CHUNG cong ty (zalo_accounts.is_shared_with_all) hoac `zalo_account_id` trong crm_cc_settings.
  KHONG luu them thong tin dang nhap; phien ZCA do zca_auth_store giu nhu cu. Khong ghi cookie/token vao log hay DB.
- Tim hoi thoai cua Lead theo SDT: (1) lan gui truoc, (2) lien ket SDT<->conv_id cua trang Zalo (customer_leads),
  (3) chi khi GUI: zca findUser theo SDT.
- Doc: tin trong hoi thoai Zalo cua Lead de gop vao muc "Hoi thoai" cua Lead 360.
- Cac coroutine dung worker pool ZCA gan voi event loop chinh -> GUI luon chay tren loop chinh (bind_main_loop);
  doc chi dung httpx nen chay duoc o loop tam.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

from app.core.phone import vn_phone_to_e164

logger = logging.getLogger(__name__)

SEND_TIMEOUT_S = 100
READ_TIMEOUT_S = 8
_READ_CACHE_TTL_S = 15.0
_READ_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

_MAIN_LOOP: asyncio.AbstractEventLoop | None = None


class ZaloUnavailable(Exception):
    """Loi co the hien thi cho nguoi dung (tieng Viet), khong chua bi mat."""


def bind_main_loop(loop: asyncio.AbstractEventLoop | None) -> None:
    global _MAIN_LOOP
    _MAIN_LOOP = loop


def phone_key(value: Any) -> str:
    """Khoa so sanh SDT: E.164 neu la SDT VN hop le, neu khong thi chi giu chu so."""
    raw = str(value or "").strip()
    if not raw:
        return ""
    return vn_phone_to_e164(raw) or re.sub(r"\D", "", raw)


def _run_on_main(coro: Any, timeout: float) -> Any:
    loop = _MAIN_LOOP
    if loop is None or not loop.is_running():
        coro.close()
        raise ZaloUnavailable("Kênh Zalo chưa sẵn sàng trên máy chủ (chưa khởi tạo). Thử lại sau.")
    return asyncio.run_coroutine_threadsafe(coro, loop).result(timeout)


def _run_read(coro: Any, timeout: float) -> Any:
    """Doc: chi dung httpx (khong dung worker pool) nen chay o loop tam."""
    return asyncio.run(asyncio.wait_for(coro, timeout))


# ── tai khoan + hoi thoai ───────────────────────────────────────────────────────────────────
async def _rest(method: str, path: str, *, params: dict[str, Any] | None = None) -> Any:
    from app.modules.all_platform.zalo.services.supabase_service import _rest as rest

    return await rest(method, path, params=params)


async def resolve_account_id(configured: str | None) -> str:
    """Tai khoan Zalo dung chung: `zalo_account_id` neu duoc cau hinh, neu khong thi DUY NHAT 1 tai khoan dang hoat dong
    co is_shared_with_all. 0 hoac >1 tai khoan -> bao loi ro rang (khong tu y chon)."""
    acc = (configured or "").strip()
    if acc:
        return acc
    rows = await _rest(
        "GET", "zalo_accounts",
        params={"select": "account_id", "is_active": "eq.true", "is_shared_with_all": "eq.true", "limit": "5"},
    ) or []
    ids = [str(r.get("account_id") or "").strip() for r in rows if r.get("account_id")]
    if not ids:
        raise ZaloUnavailable("Chưa có tài khoản Zalo dùng chung của công ty. Đăng nhập Zalo và bật 'dùng chung', hoặc đặt zalo_account_id.")
    if len(ids) > 1:
        raise ZaloUnavailable("Có nhiều tài khoản Zalo dùng chung — hãy chọn một tài khoản bằng cấu hình zalo_account_id.")
    return ids[0]


async def _linked_conv_by_phone(lead: dict[str, Any]) -> str | None:
    """Lien ket SDT <-> hoi thoai Zalo da co (trang Zalo luu o customer_leads.conv_id)."""
    digits = re.sub(r"\D", "", str(lead.get("phone") or ""))
    if digits.startswith("84") and len(digits) >= 10:
        digits = "0" + digits[2:]
    if len(digits) < 9:
        return None
    variants = {digits, "+84" + digits[1:], "84" + digits[1:]}
    ors = ",".join([f"phone.eq.{v}" for v in variants] + [f"phone_normalized.eq.{v}" for v in variants])
    try:
        rows = await _rest(
            "GET", "customer_leads",
            params={"select": "conv_id", "conv_id": "not.is.null", "or": f"({ors})", "order": "updated_at.desc", "limit": "1"},
        ) or []
    except Exception:  # noqa: BLE001 - bang khong co o instance nay
        return None
    conv = str((rows[0] or {}).get("conv_id") or "").strip() if rows else ""
    return conv or None


# ── gui ─────────────────────────────────────────────────────────────────────────────────────
async def _send_async(lead: dict[str, Any], content: str, configured_account: str | None, known_conv: str | None) -> dict[str, Any]:
    from app.modules.all_platform.zalo.services.supabase_service import upsert_group
    from app.modules.all_platform.zalo.services.zca_api_bridge import ZcaAuthExpiredError, find_zca_user_by_phone, send_zca_message
    from app.modules.all_platform.zalo.services.zca_auth_store import load_zca_auth

    account_id = await resolve_account_id(configured_account)
    auth = await load_zca_auth(account_id)
    if not auth:
        raise ZaloUnavailable("Phiên Zalo dùng chung chưa đăng nhập hoặc đã hết hạn. Đăng nhập lại Zalo qua Chrome Extension.")

    conv = (known_conv or "").strip() or await _linked_conv_by_phone(lead) or ""
    display = str(lead.get("lead_name") or lead.get("phone") or "Khách").strip()
    if not conv:
        e164 = vn_phone_to_e164(str(lead.get("phone") or ""))
        if not e164:
            raise ZaloUnavailable("Số điện thoại của Lead không hợp lệ để tìm Zalo.")
        try:
            user = await find_zca_user_by_phone(auth, e164)
        except ZcaAuthExpiredError:
            raise ZaloUnavailable("Phiên Zalo đã hết hạn. Đăng nhập lại Zalo qua Chrome Extension.") from None
        except RuntimeError as exc:
            err = str(exc).lower()
            if "-111" in err or "not found" in err or "không tìm" in err:
                raise ZaloUnavailable("SĐT này chưa đăng ký Zalo, hoặc khách tắt nhận tin từ người lạ.") from None
            if "rate" in err or "too many" in err or "limit" in err:
                raise ZaloUnavailable("Zalo đang giới hạn tốc độ. Thử lại sau vài giây.") from None
            raise ZaloUnavailable("Không tìm được tài khoản Zalo theo SĐT.") from None
        conv = str((user or {}).get("uid") or (user or {}).get("userId") or (user or {}).get("id") or "").strip()
        if not conv:
            raise ZaloUnavailable("Không tìm thấy Zalo của khách (có thể khách tắt nhận tin từ người lạ).")
        try:  # tao hoi thoai de tin hien trong hop thu Zalo (giong luong /users/threads)
            await upsert_group(user_id=account_id, group_id=conv, group_name=display, avatar_url=None, is_friend=True)
        except Exception:  # noqa: BLE001
            logger.warning("Khong tao duoc hoi thoai Zalo cho lead (bo qua, van gui)")
    try:
        # thread_type=0 (ca nhan) co dinh: id nhom se bi Zalo tu choi chu khong dang vao nhom
        result = await send_zca_message(auth, conv, content, thread_type=0)
    except ZcaAuthExpiredError:
        raise ZaloUnavailable("Phiên Zalo đã hết hạn. Đăng nhập lại Zalo qua Chrome Extension.") from None
    except Exception as exc:  # noqa: BLE001
        raise ZaloUnavailable(f"Zalo không gửi được tin: {str(exc)[:160]}") from None
    try:  # luu tin gui di de hien ngay trong hop thu (listener se gop khi echo ve)
        from app.modules.all_platform.zalo.api.routes.conversations import _persist_outgoing_message, invalidate_conversation_message_cache

        payload = (result.get("response") or result.get("result")) if isinstance(result, dict) else None
        await _persist_outgoing_message(account_id, conv, payload, content=content, message_type="text")
        invalidate_conversation_message_cache(account_id, conv)
    except Exception:  # noqa: BLE001 - da gui thanh cong; luu lich su loi khong duoc lam hong ket qua
        logger.warning("Khong luu duoc tin Zalo da gui vao lich su hop thu")
    return {"zalo_account_id": account_id, "zalo_conversation_id": conv}


class ZaloMessageAdapter:
    """Gui Zalo THAT. Chinh sach (allowlist, gioi han toc do, idempotency, Khong lien he lai) do service Call Center ap dung truoc."""

    name = "zalo"

    def __init__(self, *, configured_account: str | None = None, known_conv: str | None = None):
        self.configured_account = configured_account
        self.known_conv = known_conv

    def send(self, *, lead: dict[str, Any], channel: str, content: str, actor_id: str | None) -> dict[str, Any]:
        if channel != "zalo":
            raise ZaloUnavailable("Adapter Zalo chỉ gửi kênh Zalo.")
        try:
            info = _run_on_main(_send_async(lead, content, self.configured_account, self.known_conv), SEND_TIMEOUT_S)
        except ZaloUnavailable:
            raise
        except Exception:  # noqa: BLE001 - khong lo noi dung loi he thong / phan hoi Zalo ra nguoi dung hay nhat ky
            logger.exception("Gui Zalo that bai (loi he thong)")
            raise ZaloUnavailable("Không gửi được qua Zalo (kênh Zalo chưa sẵn sàng hoặc đang lỗi). Tin chưa được gửi.") from None
        return {"status": "sent", "adapter": self.name, "channel": channel, "delivered": True, **info}


# ── doc ─────────────────────────────────────────────────────────────────────────────────────
async def _read_async(lead: dict[str, Any], configured_account: str | None, known_conv: str | None, limit: int) -> dict[str, Any]:
    from app.modules.all_platform.zalo.services.supabase_service import is_supabase_configured, list_conversation_messages

    if not is_supabase_configured():
        return {"state": "unavailable", "messages": []}
    account_id = await resolve_account_id(configured_account)
    conv = (known_conv or "").strip() or await _linked_conv_by_phone(lead) or ""
    if not conv:
        return {"state": "no_conversation", "messages": []}
    rows, _total = await list_conversation_messages(account_id, conv, limit=limit)
    out = []
    for r in rows or []:
        if r.get("is_deleted"):
            continue
        text = (r.get("content") or "").strip()
        if not text:
            text = "[Tệp / hình ảnh]" if (r.get("assets") or r.get("type") not in (None, "text")) else ""
        if not text:
            continue
        out.append({
            "at": r.get("created_at") or r.get("updated_at"),
            "content": text,
            "direction": "out" if r.get("is_sent") else "in",
            "sender": r.get("sender_name"),
            "id": str(r.get("id") or r.get("source_message_id") or ""),
        })
    return {"state": "ok", "messages": out, "conversation_id": conv, "account_id": account_id}


def read_lead_messages(lead: dict[str, Any], *, configured_account: str | None = None, known_conv: str | None = None, limit: int = 30) -> dict[str, Any]:
    """Tin Zalo cua Lead (chi doc). Khong bao gio nem loi: loi -> state 'unavailable' va danh sach rong. Cache ngan han theo lead."""
    key = f"{lead.get('id')}:{limit}"
    hit = _READ_CACHE.get(key)
    now = time.monotonic()
    if hit and now - hit[0] < _READ_CACHE_TTL_S:
        return hit[1]
    try:
        res = _run_read(_read_async(lead, configured_account, known_conv, limit), READ_TIMEOUT_S)
    except ZaloUnavailable as exc:
        res = {"state": "unavailable", "messages": [], "reason": str(exc)}
    except Exception:  # noqa: BLE001 - instance khong co module Zalo / DB chua co bang
        res = {"state": "unavailable", "messages": []}
    if len(_READ_CACHE) > 300:
        _READ_CACHE.clear()
    _READ_CACHE[key] = (now, res)
    return res


def invalidate_read_cache(lead_id: str) -> None:
    for k in [k for k in _READ_CACHE if k.startswith(f"{lead_id}:")]:
        _READ_CACHE.pop(k, None)
