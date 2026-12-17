"""Lead 360 + Call Center - Task 1: trang thai Call Center, ghi nhan cuoc goi, nhan tin (dry-run).

Nguyen tac (da duyet):
- 10 trang thai Call Center TACH RIENG voi crm_leads.status (MQL/SQL/...): module nay KHONG bao gio ghi cot `status`.
- Gio cuoc goi = gio SERVER luc bam luu lan dau. Trong `call_edit_window_minutes` (mac dinh 1440 = 24h) ke tu luc tao ban ghi
  nguoi goi duoc sua; qua han chi admin/leader he thong hoac leader_user_id cua CRM Team chua lead duoc sua
  (moi lan sua sau han ghi crm_lead_activity_log: ai, luc nao, gia tri cu/moi).
- Chong dem trung: idempotency_key (UNIQUE instance+key) + UNIQUE (lead_id, call_no).
- "Khong lien he lai" chan ghi cuoc goi / nhan tin moi (chi truong nhom/leader/admin go co).
- Quyen ghi cuoc goi: has_full_crm_access (admin/leader/Sale nhan ban giao) HOAC chinh nguoi phu trach (sdr_id) khi lead
  chua giao AE. Sau ban giao (doi sdr_id / giao qualification_ae_id) nhan vien Call Center cu CHI XEM (neu tung goi).
- Khong gui tin that: nhan tin di qua MessageChannelAdapter (chi co DryRunAdapter).
- Quy tac nhap lieu theo tai lieu "Quy trinh call lead tu Fanpage" (deu doc tu crm_cc_settings, co mac dinh trong code):
  ghi chu toi thieu N ky tu cho Khong nhu cau/Da chot/Nong/Am/Hen goi lai; gio hen bat buoc cho Hen goi lai/Am;
  Nong bat buoc co Nhu cau + Mong muon; Nhu cau chon tu danh sach (Website/AI/Marketing/Khac).
- "Danh dau Sai so" la hanh dong KHONG phai cuoc goi (khong tang so lan goi): ghi cot cc_wrong_marked_* + activity log.
- Ban giao Nong yeu cau du 4 thong tin: ten, SDT, nhu cau, gio khach ranh (hot_handover_check).
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core.config import settings
from app.core.supabase_client import execute_supabase_query, get_supabase_client
from app.modules.all_platform.services import crm_call_center_adapters as adapters
from app.modules.all_platform.services.crm_permission_service import (
    can_view_lead,
    can_write_lead,
    has_full_crm_access,
)

logger = logging.getLogger(__name__)

CALLS_TABLE = "crm_lead_calls"
SETTINGS_TABLE = "crm_cc_settings"

# 10 trang thai Call Center (ma -> nhan). 'new' chi la trang thai khoi dau, khong phai ket qua cuoc goi.
CC_STATUS_LABELS: dict[str, str] = {
    "new": "Mới",
    "no_answer": "Không nghe máy",
    "callback": "Hẹn gọi lại",
    "hot": "Nóng",
    "warm": "Ấm",
    "cold": "Lạnh",
    "won": "Đã chốt",
    "no_need": "Không nhu cầu",
    "wrong_number": "Sai số / Không đăng ký",
    "do_not_contact": "Không liên hệ lại",
}
CALL_RESULTS: tuple[str, ...] = tuple(code for code in CC_STATUS_LABELS if code != "new")
# Ket qua dong (khong con lich goi tiep)
TERMINAL_RESULTS = {"won", "no_need", "wrong_number", "do_not_contact"}
DISCOVERY_KEYS = ("company", "industry", "need", "need_other", "expectation", "available_time")
DEFAULT_EDIT_WINDOW_MINUTES = 1440
DEFAULT_NOTE_MIN_LENGTH = 10
DEFAULT_NOTE_REQUIRED_RESULTS = ("no_need", "won", "hot", "warm", "callback")
DEFAULT_CALLBACK_REQUIRED_RESULTS = ("callback", "warm")
DEFAULT_NEED_OPTIONS: tuple[tuple[str, str], ...] = (("website", "Website"), ("ai", "AI"), ("marketing", "Marketing"), ("other", "Khác"))
OTHER_NEED_CODE = "other"
_STARTED_MAX_AGE = timedelta(hours=24)
_NOTE_MAX = 2000
_FIELD_MAX = 500

CC_STATE_COLUMNS = (
    "cc_status, cc_status_at, cc_call_count, cc_next_call_at, cc_do_not_contact, cc_dnc_cleared_at, cc_discovery, source_detail, "
    "cc_wrong_marked_at, cc_wrong_marked_by"
)


class CallCenterError(ValueError):
    """Loi nghiep vu (400) - thong bao tieng Viet hien thi cho nguoi dung."""


class CallCenterConflict(CallCenterError):
    """Trang thai khong cho phep (vd. Khong lien he lai) - 409."""


# ── tien ich ─────────────────────────────────────────────────────────────────────────────────
def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _parse_dt(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        text = str(value).replace("Z", "+00:00")
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _iso(value: Any) -> str | None:
    dt = _parse_dt(value)
    return dt.isoformat() if dt else None


def _clean(value: Any, limit: int) -> str | None:
    text = str(value or "").strip()
    return text[:limit] if text else None


def _db():
    return get_supabase_client()


def _rows(fn) -> list[dict[str, Any]]:
    res = execute_supabase_query(fn)
    return (res.data if res else None) or []


def _user_names(ids: set[str]) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    rows = _rows(lambda: _db().table("app_users").select("id, name, email").in_("id", list(ids)).execute())
    return {r["id"]: (r.get("name") or r.get("email") or "") for r in rows}


# ── cau hinh ─────────────────────────────────────────────────────────────────────────────────
def get_setting(key: str, default: Any = None) -> Any:
    """Doc crm_cc_settings (theo instance). DB chua co bang/khoa -> gia tri mac dinh (khong bao gio nem loi)."""
    try:
        rows = _rows(
            lambda: _db().table(SETTINGS_TABLE).select("value").eq("instance", settings.crm_instance).eq("key", key).limit(1).execute()
        )
    except Exception:  # noqa: BLE001 - migration 206 chua ap
        return default
    if not rows or rows[0].get("value") is None:
        return default
    return rows[0]["value"]


def edit_window_minutes() -> int:
    raw = get_setting("call_edit_window_minutes", DEFAULT_EDIT_WINDOW_MINUTES)
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return DEFAULT_EDIT_WINDOW_MINUTES


DEFAULT_ZALO_MAX_PER_MINUTE = 5
DEFAULT_ZALO_MAX_PER_HOUR = 60


def message_mode() -> str:
    """'dry_run' (mac dinh, khong gui that) hoac 'zalo' (gui Zalo that). Gia tri la -> 'dry_run' (an toan)."""
    mode = str(get_setting("message_adapter", "dry_run") or "dry_run").strip().lower()
    return mode if mode in ("dry_run", "zalo") else "dry_run"


def zalo_allowlist_only() -> bool:
    """Che do thu: chi gui Zalo that toi so trong zalo_allowlist. Mac dinh BAT (an toan); chi tat khi cau hinh ro rang false."""
    return get_setting("zalo_allowlist_only", True) is not False


def zalo_allowlist() -> set[str]:
    from app.modules.all_platform.services.crm_call_center_zalo import phone_key

    raw = get_setting("zalo_allowlist", [])
    return {k for k in (phone_key(x) for x in (raw if isinstance(raw, list) else [])) if k}


def zalo_rate_limits() -> tuple[int, int]:
    def _n(key: str, default: int) -> int:
        try:
            return max(0, int(get_setting(key, default)))
        except (TypeError, ValueError):
            return default

    return _n("zalo_max_per_minute", DEFAULT_ZALO_MAX_PER_MINUTE), _n("zalo_max_per_hour", DEFAULT_ZALO_MAX_PER_HOUR)


def note_min_length() -> int:
    try:
        return max(0, int(get_setting("call_note_min_length", DEFAULT_NOTE_MIN_LENGTH)))
    except (TypeError, ValueError):
        return DEFAULT_NOTE_MIN_LENGTH


def _result_setting(key: str, default: tuple[str, ...]) -> set[str]:
    raw = get_setting(key, None)
    if not isinstance(raw, list):
        return set(default)
    return {str(x) for x in raw if str(x) in CALL_RESULTS}


def note_required_results() -> set[str]:
    return _result_setting("call_note_required_results", DEFAULT_NOTE_REQUIRED_RESULTS)


def callback_required_results() -> set[str]:
    return _result_setting("call_callback_required_results", DEFAULT_CALLBACK_REQUIRED_RESULTS)


def need_options() -> list[dict[str, str]]:
    """Danh sach lua chon o 'Nhu cau' (crm_cc_settings.need_options = [{code,label}]); sai dinh dang -> mac dinh."""
    raw = get_setting("need_options", None)
    out: list[dict[str, str]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict) and str(item.get("code") or "").strip() and str(item.get("label") or "").strip():
                out.append({"code": str(item["code"]).strip(), "label": str(item["label"]).strip()})
    return out or [{"code": c, "label": l} for c, l in DEFAULT_NEED_OPTIONS]


def need_text(discovery: dict[str, Any] | None) -> str | None:
    """Nhu cau dang chu (nhan lua chon, hoac noi dung 'Khac') de dong bo / hien thi."""
    d = discovery or {}
    code = str(d.get("need") or "").strip()
    if not code:
        return None
    if code == OTHER_NEED_CODE:
        return _clean(d.get("need_other"), _FIELD_MAX)
    return next((o["label"] for o in need_options() if o["code"] == code), code)


def _fmt_minutes(minutes: int) -> str:
    if minutes >= 1440 and minutes % 1440 == 0:
        return f"{minutes // 1440} ngày"
    if minutes >= 60 and minutes % 60 == 0:
        return f"{minutes // 60} giờ"
    return f"{minutes} phút"


# ── doc trang thai ───────────────────────────────────────────────────────────────────────────
def get_cc_state(lead_id: str) -> dict[str, Any] | None:
    """Cac cot cc_* cua lead. None neu DB chua co migration 206 (Lead 360 van chay nhu cu)."""
    try:
        rows = _rows(
            lambda: _db().table("crm_leads").select(CC_STATE_COLUMNS).eq("id", lead_id).eq("instance", settings.crm_instance).limit(1).execute()
        )
    except Exception:  # noqa: BLE001
        return None
    return rows[0] if rows else None


def viewer_has_called(lead_id: str, user_id: str | None) -> bool:
    """Nguoi dung tung ghi cuoc goi cho lead nay? CHI goi khi mo 1 lead (get_lead), khong goi trong vong lap danh sach."""
    if not user_id or not lead_id:
        return False
    try:
        rows = _rows(
            lambda: _db().table(CALLS_TABLE).select("id").eq("lead_id", lead_id).eq("caller_id", user_id).limit(1).execute()
        )
    except Exception:  # noqa: BLE001 - chua co bang -> khong mo them quyen xem
        return False
    return bool(rows)


# ── quyen ────────────────────────────────────────────────────────────────────────────────────
def is_team_leader_of_lead(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """User la leader_user_id cua CRM Team chua lead (crm_leads.team_id)."""
    uid = str((user or {}).get("id") or "")
    team_id = (lead or {}).get("team_id")
    if not uid or not team_id:
        return False
    try:
        rows = _rows(lambda: _db().table("crm_teams").select("leader_user_id").eq("id", team_id).limit(1).execute())
    except Exception:  # noqa: BLE001
        return False
    return bool(rows) and str(rows[0].get("leader_user_id") or "") == uid


def can_edit_after_lock(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """Sua cuoc goi SAU khi het cua so: admin, leader he thong, hoac leader cua CRM Team chua lead."""
    role = str((user or {}).get("role") or "").strip().lower()
    return role in ("admin", "leader") or is_team_leader_of_lead(user, lead)


def is_handed_over_for(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """Lead khong con do `user` (nhan vien Call Center) phu trach: da giao AE khac hoac doi sdr_id sang nguoi khac."""
    uid = str((user or {}).get("id") or "")
    ae = str((lead or {}).get("qualification_ae_id") or "")
    sdr = str((lead or {}).get("sdr_id") or "")
    if ae and ae != uid:
        return True
    if sdr and sdr != uid:
        return True
    return False


def call_denial(user: dict[str, Any] | None, lead: dict[str, Any] | None, state: dict[str, Any] | None, *, for_edit: bool = False, allow_wrong_number: bool = False) -> tuple[str, str] | None:
    """None = duoc ghi cuoc goi. Nguoc lai (ma, ly do tieng Viet) - hien thi tren nut bi khoa."""
    if not user or not lead:
        return ("forbidden", "Bạn không có quyền ghi cuộc gọi cho Lead này.")
    if lead.get("_view_only_by_calls"):
        return ("view_only", "Bạn chỉ được xem lịch sử cuộc gọi — Lead không còn do bạn phụ trách.")
    if state and state.get("cc_do_not_contact") and not for_edit:
        return ("do_not_contact", "Khách yêu cầu Không liên hệ lại — đã chặn gọi/nhắn.")
    # Da danh dau Sai so -> khong goi/nhan tin (ke ca admin) cho toi khi truong nhom go danh dau.
    if state and state.get("cc_status") == "wrong_number" and not for_edit and not allow_wrong_number:
        return ("wrong_number", "Lead đã đánh dấu Sai số / Không đăng ký — không gọi hoặc nhắn. Trưởng nhóm gỡ đánh dấu nếu số đúng.")
    if has_full_crm_access(user):
        return None
    if is_handed_over_for(user, lead):
        ae = str(lead.get("qualification_ae_id") or "")
        if ae:
            return ("handed_over", "Lead đã bàn giao cho Sale.")
        return ("not_owner", "Lead đã giao cho người phụ trách khác.")
    if not can_write_lead(user, lead):
        return ("forbidden", "Bạn không có quyền ghi cuộc gọi cho Lead này.")
    return None


def build_permissions(user: dict[str, Any], lead: dict[str, Any], state: dict[str, Any] | None) -> dict[str, Any]:
    """Co quyen tra ve FE de khoa nut + hien ly do. Ghi/Nhan tin/Hen lai/Ban giao + sua thong tin."""
    denial = call_denial(user, lead, state)
    view_only = bool(lead.get("_view_only_by_calls"))
    can_write = (not view_only) and can_write_lead(user, lead)
    handover_denied = None
    if view_only:
        handover_denied = "Bạn chỉ được xem lịch sử cuộc gọi — Lead không còn do bạn phụ trách."
    elif not can_write:
        handover_denied = denial[1] if denial and denial[0] in ("handed_over", "not_owner") else "Bạn không có quyền bàn giao Lead này."
    dnc = bool((state or {}).get("cc_do_not_contact"))
    return {
        "viewOnly": view_only,
        "viewOnlyReason": call_denial(user, lead, None)[1] if view_only else None,
        "canLogCall": denial is None,
        "canMessage": denial is None,
        "denyCode": denial[0] if denial else None,
        "denyReason": denial[1] if denial else None,
        "canEditLead": can_write,
        "canHandover": can_write,
        "handoverDenyReason": handover_denied,
        "canMarkWrongNumber": denial is None,
        "canClearWrongNumber": (not view_only) and (state or {}).get("cc_status") == "wrong_number" and can_edit_after_lock(user, lead),
        "canClearDoNotContact": dnc and can_edit_after_lock(user, lead),
        "canEditAfterLock": (not view_only) and can_edit_after_lock(user, lead),
        "editWindowMinutes": edit_window_minutes(),
    }


# ── cuoc goi ─────────────────────────────────────────────────────────────────────────────────
def _call_row(row: dict[str, Any], names: dict[str, str], now: datetime, window: int) -> dict[str, Any]:
    created = _parse_dt(row.get("created_at"))
    locked_at = created + timedelta(minutes=window) if created else None
    return {
        "id": row["id"], "callNo": row.get("call_no"), "calledAt": _iso(row.get("called_at")), "callerId": row.get("caller_id"),
        "callerName": names.get(row.get("caller_id") or "") or None, "channel": row.get("channel") or "manual",
        "result": row.get("result"), "resultLabel": CC_STATUS_LABELS.get(row.get("result") or "", row.get("result")),
        "note": row.get("note"), "callbackAt": _iso(row.get("callback_at")), "discovery": row.get("discovery") or {},
        "editedAt": _iso(row.get("edited_at")), "editedBy": names.get(row.get("edited_by") or "") or None,
        "startedAt": _iso(row.get("started_at")), "createdAt": _iso(row.get("created_at")), "lockedAt": locked_at.isoformat() if locked_at else None,
        "locked": bool(locked_at and now > locked_at),
    }


def list_calls(lead_id: str, limit: int = 100) -> list[dict[str, Any]]:
    try:
        rows = _rows(
            lambda: _db().table(CALLS_TABLE).select("*").eq("lead_id", lead_id).eq("instance", settings.crm_instance).order("call_no", desc=True).limit(limit).execute()
        )
    except Exception:  # noqa: BLE001 - chua co migration 206
        return []
    names = _user_names({r.get("caller_id") for r in rows} | {r.get("edited_by") for r in rows})
    now, window = _utcnow(), edit_window_minutes()
    return [_call_row(r, names, now, window) for r in rows]


def _all_calls_asc(lead_id: str) -> list[dict[str, Any]]:
    return _rows(lambda: _db().table(CALLS_TABLE).select("*").eq("lead_id", lead_id).order("call_no", desc=False).execute())


def _is_cleared(call: dict[str, Any], cleared_at: datetime | None) -> bool:
    if call.get("result") != "do_not_contact" or not cleared_at:
        return False
    called = _parse_dt(call.get("called_at"))
    return bool(called and called <= cleared_at)


def derive_state(calls: list[dict[str, Any]], cleared_at: Any = None, wrong_marked_at: Any = None) -> dict[str, Any]:
    """Tinh trang thai Call Center tu danh sach cuoc goi + moc 'Danh dau Sai so' (thuan, de test). Khong dung DB.
    Su kien SAU CUNG thang (cuoc goi hoac danh dau Sai so); 'Khong lien he lai' van la co rieng, thang tat ca."""
    cleared = _parse_dt(cleared_at)
    effective = [c for c in calls if not _is_cleared(c, cleared)]
    dnc = any(c.get("result") == "do_not_contact" for c in effective)
    last = effective[-1] if effective else None
    mark = _parse_dt(wrong_marked_at)
    last_called = _parse_dt((last or {}).get("called_at"))
    marked_last = bool(mark and (last is None or last_called is None or mark > last_called))
    status = "do_not_contact" if dnc else ("wrong_number" if marked_last else (last["result"] if last else "new"))
    next_call = None
    if last and not dnc and not marked_last and last["result"] not in TERMINAL_RESULTS:
        next_call = last.get("callback_at")
    discovery: dict[str, str] = {}
    for c in calls:
        for key in DISCOVERY_KEYS:
            val = ((c.get("discovery") or {}).get(key) or "").strip() if isinstance(c.get("discovery"), dict) else ""
            if val:
                discovery[key] = val
    return {
        "cc_status": status, "cc_status_at": (mark.isoformat() if marked_last and not dnc else ((last or {}).get("called_at") if last else None)),
        "cc_call_count": len(calls),
        "cc_next_call_at": next_call, "cc_do_not_contact": dnc, "cc_discovery": discovery,
    }


def recompute_lead_state(lead_id: str) -> dict[str, Any]:
    """Ghi lai cot cc_* cua lead tu nhat ky cuoc goi (idempotent). KHONG dong vao crm_leads.status."""
    state = get_cc_state(lead_id) or {}
    patch = derive_state(_all_calls_asc(lead_id), state.get("cc_dnc_cleared_at"), state.get("cc_wrong_marked_at"))
    execute_supabase_query(lambda: _db().table("crm_leads").update(patch).eq("id", lead_id).eq("instance", settings.crm_instance).execute())
    return patch


def _log_activity(lead_id: str, action: str, actor_id: str | None, note: str | None, metadata: dict[str, Any], *, from_status: str | None = None, to_status: str | None = None) -> str | None:
    row = {"lead_id": lead_id, "action": action, "actor_id": actor_id, "note": note, "metadata": metadata}
    if from_status is not None:
        row["from_status"] = from_status
    if to_status is not None:
        row["to_status"] = to_status
    try:
        res = execute_supabase_query(lambda: _db().table("crm_lead_activity_log").insert(row).execute())
        data = (res.data if res else None) or []
        return data[0].get("id") if data else None
    except Exception:  # noqa: BLE001 - nhat ky loi khong duoc lam hong thao tac chinh nhung phai de lai dau vet
        logger.exception("Khong ghi duoc crm_lead_activity_log (%s) cho lead %s", action, lead_id)
        return None


def _update_activity_meta(row_id: str | None, patch: dict[str, Any]) -> None:
    """Gop them khoa vao metadata cua 1 dong nhat ky (vd. cap nhat trang thai gui tin sending -> sent)."""
    if not row_id:
        return
    try:
        rows = _rows(lambda: _db().table("crm_lead_activity_log").select("metadata").eq("id", row_id).limit(1).execute())
        merged = {**((rows[0].get("metadata") if rows else None) or {}), **patch}
        execute_supabase_query(lambda: _db().table("crm_lead_activity_log").update({"metadata": merged}).eq("id", row_id).execute())
    except Exception:  # noqa: BLE001
        logger.exception("Khong cap nhat duoc nhat ky %s", row_id)


def _normalize_payload(payload: dict[str, Any], *, creating: bool) -> dict[str, Any]:
    out: dict[str, Any] = {}
    result = str(payload.get("result") or "").strip().lower()
    if creating or "result" in payload:
        if result not in CALL_RESULTS:
            raise CallCenterError("Kết quả cuộc gọi không hợp lệ.")
        out["result"] = result
    if creating or "note" in payload:
        out["note"] = _clean(payload.get("note"), _NOTE_MAX)
    if creating or "callback_at" in payload or "callbackAt" in payload:
        raw = payload.get("callback_at", payload.get("callbackAt"))
        dt = _parse_dt(raw)
        if raw and dt is None:
            raise CallCenterError("Ngày giờ hẹn gọi lại không hợp lệ.")
        out["callback_at"] = dt.isoformat() if dt else None
    if "discovery" in payload:
        src = payload.get("discovery") or {}
        if not isinstance(src, dict):
            raise CallCenterError("Thông tin khai thác nhu cầu không hợp lệ.")
        disc = {k: v for k in DISCOVERY_KEYS if (v := _clean(src.get(k), _FIELD_MAX))}
        code = disc.get("need")
        if code and code not in {o["code"] for o in need_options()}:
            raise CallCenterError("Nhu cầu phải chọn trong danh sách (Website / AI / Marketing / Khác).")
        if code == OTHER_NEED_CODE and not disc.get("need_other"):
            raise CallCenterError('Chọn "Khác" thì cần ghi rõ nhu cầu vào ô ghi chú.')
        if code != OTHER_NEED_CODE:
            disc.pop("need_other", None)
        out["discovery"] = disc
    if creating:
        out["started_at"] = _clean_started_at(payload.get("started_at", payload.get("startedAt")))
    return out


def _clean_started_at(raw: Any) -> str | None:
    """Moc bam nut Goi (gio may nhan vien gui len, dung cho canh bao mem 'chua ghi nhan sau 5 phut' o Task 4).
    Khong tin tuyet doi: tuong lai -> bo, cu hon 24h -> bo; chi dung de canh bao, khong anh huong quyen/KPI cung."""
    dt = _parse_dt(raw)
    now = _utcnow()
    if dt is None or dt > now + timedelta(minutes=1) or dt < now - _STARTED_MAX_AGE:
        return None
    return dt.isoformat()


def _validate_business(data: dict[str, Any], *, creating: bool, known_discovery: dict[str, Any] | None = None) -> None:
    """Quy tac nhap lieu theo tai lieu quy trinh. `known_discovery` = khai thac da co o cac cuoc goi truoc (de Nong khong
    bat nhap lai nhung gi da hoi)."""
    result = data.get("result")
    label = CC_STATUS_LABELS.get(result or "", result or "")
    if result in TERMINAL_RESULTS:
        data["callback_at"] = None  # ket qua dong -> khong con lich goi
    if result in callback_required_results() and result not in TERMINAL_RESULTS and not data.get("callback_at"):
        raise CallCenterError(f'Kết quả "{label}" cần chọn ngày giờ hẹn gọi lại cụ thể.')
    min_len = note_min_length()
    if result in note_required_results() and len((data.get("note") or "").strip()) < min_len:
        if result == "no_need":
            raise CallCenterError(f"Không nhu cầu: bắt buộc ghi lý do (tối thiểu {min_len} ký tự).")
        if result == "won":
            raise CallCenterError(f'Kết quả "Đã chốt" cần ghi chú đặt lịch/đơn/thanh toán (tối thiểu {min_len} ký tự).')
        raise CallCenterError(f'Kết quả "{label}" cần ghi chú tối thiểu {min_len} ký tự (khách nói gì, cần làm gì tiếp).')
    if result == "hot":
        disc = {**(known_discovery or {}), **(data.get("discovery") or {})}
        missing = [name for key, name in (("need", "Nhu cầu"), ("expectation", "Mong muốn")) if not str(disc.get(key) or "").strip()]
        if missing:
            raise CallCenterError(f"Lead Nóng bắt buộc có {' và '.join(missing)} trong phần Khai thác nhu cầu.")
    cb = _parse_dt(data.get("callback_at"))
    if creating and cb and cb < _utcnow() - timedelta(minutes=1):
        raise CallCenterError("Ngày giờ hẹn gọi lại phải ở tương lai.")


def _find_by_key(key: str) -> dict[str, Any] | None:
    rows = _rows(
        lambda: _db().table(CALLS_TABLE).select("*").eq("instance", settings.crm_instance).eq("idempotency_key", key).limit(1).execute()
    )
    return rows[0] if rows else None


def _next_call_no(lead_id: str) -> int:
    rows = _rows(lambda: _db().table(CALLS_TABLE).select("call_no").eq("lead_id", lead_id).order("call_no", desc=True).limit(1).execute())
    return int(rows[0]["call_no"]) + 1 if rows else 1


def _is_unique_violation(exc: Exception) -> bool:
    text = str(exc).lower()
    return "23505" in text or "duplicate key" in text or "unique" in text


def _lead_for(lead_id: str, user: dict[str, Any]) -> dict[str, Any]:
    from app.modules.all_platform.services.crm_lead_service import get_lead

    return get_lead(lead_id, user)  # 404/403 + co _view_only_by_calls


def _present_call(row: dict[str, Any]) -> dict[str, Any]:
    names = _user_names({row.get("caller_id"), row.get("edited_by")})
    return _call_row(row, names, _utcnow(), edit_window_minutes())


def log_call(lead_id: str, payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """Ghi 1 cuoc goi (thu cong). Cung idempotency_key -> tra lai ban ghi cu (replayed=True), khong dem trung."""
    lead = _lead_for(lead_id, user)
    state = get_cc_state(lead_id)
    if state is None:
        raise CallCenterError("Chức năng Call Center chưa được kích hoạt trên CSDL (cần áp migration 206).")
    key = _clean(payload.get("idempotency_key") or payload.get("idempotencyKey"), 120)

    # Lap lai cung khoa: tra ket qua cu KHONG kiem tra lai (ke ca khi sau do lead bi khoa) - dung ngu nghia idempotency.
    if key:
        existing = _find_by_key(key)
        if existing:
            if existing.get("lead_id") != lead_id:
                raise CallCenterConflict("Khóa chống trùng đã được dùng cho Lead khác.")
            return {"call": _present_call(existing), "replayed": True, "callCenter": _state_summary(get_cc_state(lead_id))}

    denial = call_denial(user, lead, state)
    if denial:
        if denial[0] == "do_not_contact":
            raise CallCenterConflict(denial[1])
        raise PermissionError(denial[1])

    data = _normalize_payload(payload, creating=True)
    _validate_business(data, creating=True, known_discovery=(state or {}).get("cc_discovery") or {})

    for _attempt in range(4):
        row = {
            "instance": settings.crm_instance, "lead_id": lead_id, "call_no": _next_call_no(lead_id), "caller_id": user.get("id"),
            "channel": adapters.get_call_provider(payload.get("channel")).name, "result": data["result"], "note": data.get("note"),
            "callback_at": data.get("callback_at"), "discovery": data.get("discovery") or {}, "idempotency_key": key,
            "started_at": data.get("started_at"),
        }
        try:
            res = execute_supabase_query(lambda: _db().table(CALLS_TABLE).insert(row).execute())
            saved = res.data[0]
            break
        except Exception as exc:  # noqa: BLE001
            if not _is_unique_violation(exc):
                raise
            if key:
                existing = _find_by_key(key)
                if existing:  # 2 request dong thoi cung khoa: ben thua tra ket qua ben thang
                    return {"call": _present_call(existing), "replayed": True, "callCenter": _state_summary(get_cc_state(lead_id))}
            # trung call_no (2 nguoi cung ghi): thu lai voi so ke tiep
    else:
        raise CallCenterConflict("Không ghi được cuộc gọi do trùng số lần gọi, vui lòng thử lại.")

    before = (state or {}).get("cc_status")
    patch = recompute_lead_state(lead_id)
    _log_activity(
        lead_id, "cc_call_logged", user.get("id"), data.get("note"),
        {"call_id": saved["id"], "call_no": saved["call_no"], "result": data["result"], "callback_at": data.get("callback_at"), "idempotency_key": key},
        from_status=before, to_status=patch.get("cc_status"),
    )
    _sync_need_to_lead(lead, patch.get("cc_discovery"), user.get("id"))
    return {"call": _present_call(saved), "replayed": False, "callCenter": _state_summary({**(state or {}), **patch})}


def update_call(lead_id: str, call_id: str, payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """Sua cuoc goi. Trong cua so (mac dinh 5 phut tu luc tao): nguoi da ghi. Sau do: chi truong nhom/leader/admin (co log)."""
    lead = _lead_for(lead_id, user)
    state = get_cc_state(lead_id)
    rows = _rows(lambda: _db().table(CALLS_TABLE).select("*").eq("id", call_id).eq("lead_id", lead_id).limit(1).execute())
    if not rows:
        raise CallCenterError("Không tìm thấy cuộc gọi.")
    call = rows[0]
    created = _parse_dt(call.get("created_at")) or _utcnow()
    locked = _utcnow() > created + timedelta(minutes=edit_window_minutes())
    uid = str(user.get("id") or "")

    if locked:
        if not can_edit_after_lock(user, lead):
            raise PermissionError(
                f"Cuộc gọi đã khóa sau {_fmt_minutes(edit_window_minutes())}. Chỉ trưởng nhóm / leader / admin được sửa."
            )
    else:
        denial = call_denial(user, lead, state, for_edit=True)
        if denial:
            raise PermissionError(denial[1])
        if str(call.get("caller_id") or "") != uid and not has_full_crm_access(user):
            raise PermissionError("Chỉ người đã ghi cuộc gọi này được sửa trong thời gian cho phép.")

    data = _normalize_payload(payload, creating=False)
    merged = {**{"result": call.get("result"), "note": call.get("note"), "callback_at": call.get("callback_at")}, **data}
    merged_disc = data["discovery"] if "discovery" in data else (call.get("discovery") or {})
    _validate_business({**merged, "discovery": merged_disc}, creating=False, known_discovery=(state or {}).get("cc_discovery") or {})
    patch = {k: merged[k] for k in ("result", "note", "callback_at") if k in merged}
    if "discovery" in data:
        patch["discovery"] = data["discovery"]
    changed = {k: v for k, v in patch.items() if _norm(call.get(k)) != _norm(v)}
    if not changed:
        return {"call": _present_call(call), "changed": False, "callCenter": _state_summary(state)}
    patch["edited_at"] = _utcnow().isoformat()
    patch["edited_by"] = uid or None
    patch["updated_at"] = patch["edited_at"]
    execute_supabase_query(lambda: _db().table(CALLS_TABLE).update(patch).eq("id", call_id).execute())
    fresh = _rows(lambda: _db().table(CALLS_TABLE).select("*").eq("id", call_id).limit(1).execute())[0]

    new_state = recompute_lead_state(lead_id)
    _sync_need_to_lead(lead, new_state.get("cc_discovery"), uid or None)
    if locked:
        _log_activity(
            lead_id, "cc_call_edited_after_lock", uid or None, f"Sửa cuộc gọi lần {call.get('call_no')} sau khi khóa",
            {
                "call_id": call_id, "call_no": call.get("call_no"), "edited_at": patch["edited_at"], "edited_by": uid,
                "old": {k: call.get(k) for k in changed}, "new": {k: patch.get(k) for k in changed},
            },
            from_status=(state or {}).get("cc_status"), to_status=new_state.get("cc_status"),
        )
    return {"call": _present_call(fresh), "changed": True, "locked": locked, "callCenter": _state_summary({**(state or {}), **new_state})}


def _sync_need_to_lead(lead: dict[str, Any], discovery: dict[str, Any] | None, actor_id: str | None) -> None:
    """Dong bo Nhu cau sang crm_leads.qualification_need CHI KHI qualification_need dang trong (khong bao gio ghi de).
    Khac nhau thi giu gia tri cu; build_overview_block tra ca hai de UI hien thi."""
    text = need_text(discovery)
    if not text or str(lead.get("qualification_need") or "").strip():
        return
    try:
        execute_supabase_query(
            lambda: _db().table("crm_leads").update({"qualification_need": text}).eq("id", lead["id"]).eq("instance", settings.crm_instance).execute()
        )
        lead["qualification_need"] = text
        _log_activity(lead["id"], "cc_need_synced", actor_id, None, {"qualification_need": text})
    except Exception:  # noqa: BLE001 - dong bo phu khong duoc lam hong viec ghi cuoc goi
        logger.exception("Khong dong bo duoc Nhu cau sang qualification_need cho lead %s", lead.get("id"))


def _norm(value: Any) -> Any:
    if isinstance(value, str) and (dt := _parse_dt(value)) and "T" in value:
        return dt.isoformat()
    return value


def mark_wrong_number(lead_id: str, user: dict[str, Any], note: str | None = None) -> dict[str, Any]:
    """Danh dau Sai so / Khong dang ky KHONG can ghi cuoc goi (tai lieu: so sai -> khong goi). Khong tang so lan goi.
    Ghi activity log (ai, luc nao). Bam lai khi da o Sai so -> khong ghi trung. Mot cuoc goi sau do se doi trang thai khac."""
    lead = _lead_for(lead_id, user)
    state = get_cc_state(lead_id)
    if state is None:
        raise CallCenterError("Chức năng Call Center chưa được kích hoạt trên CSDL (cần áp migration 206).")
    denial = call_denial(user, lead, state, allow_wrong_number=True)
    if denial:
        if denial[0] == "do_not_contact":
            raise CallCenterConflict(denial[1])
        raise PermissionError(denial[1])
    if state.get("cc_status") == "wrong_number":
        return {"changed": False, "callCenter": _state_summary(state)}
    now_iso = _utcnow().isoformat()
    execute_supabase_query(
        lambda: _db().table("crm_leads").update({"cc_wrong_marked_at": now_iso, "cc_wrong_marked_by": user.get("id")}).eq("id", lead_id).eq("instance", settings.crm_instance).execute()
    )
    patch = recompute_lead_state(lead_id)
    _log_activity(
        lead_id, "cc_marked_wrong_number", user.get("id"), _clean(note, _NOTE_MAX),
        {"marked_at": now_iso, "marked_by": user.get("id")}, from_status=state.get("cc_status"), to_status=patch.get("cc_status"),
    )
    return {"changed": True, "callCenter": _state_summary({**state, **patch, "cc_wrong_marked_at": now_iso})}


HOT_HANDOVER_FIELDS = (("name", "Tên"), ("phone", "Số điện thoại"), ("need", "Nhu cầu"), ("available_time", "Giờ khách rảnh"))


def hot_handover_check(lead: dict[str, Any], state: dict[str, Any] | None) -> dict[str, Any]:
    """Ban giao Lead NONG can du 4 thong tin: ten, SDT, nhu cau, gio khach ranh. Chi ap dung khi trang thai CC = Nong.
    Nhu cau tinh dat neu co o khai thac Call Center HOAC o ho so Lead (qualification_need)."""
    st = state or {}
    if st.get("cc_status") != "hot":
        return {"applies": False, "missing": []}
    disc = st.get("cc_discovery") or {}
    have = {
        "name": bool(str(lead.get("lead_name") or "").strip()),
        "phone": bool(str(lead.get("phone") or "").strip()),
        "need": bool(need_text(disc) or str(lead.get("qualification_need") or "").strip()),
        "available_time": bool(str(disc.get("available_time") or "").strip()),
    }
    return {"applies": True, "missing": [label for key, label in HOT_HANDOVER_FIELDS if not have[key]]}


def assert_hot_handover_ready(lead: dict[str, Any]) -> None:
    """Goi tu luong ban giao cu (assign_lead): chan ban giao Lead Nong thieu thong tin, bao ro thieu muc nao.
    Khong dong vao checklist SQL cua man ban giao. Migration 206 chua ap -> bo qua (hanh vi cu)."""
    state = get_cc_state(lead["id"])
    if state is None:
        return
    check = hot_handover_check(lead, state)
    if check["applies"] and check["missing"]:
        raise ValueError(f"Lead Nóng chưa đủ thông tin để bàn giao, còn thiếu: {', '.join(check['missing'])}.")


def clear_wrong_number(lead_id: str, user: dict[str, Any], note: str | None = None) -> dict[str, Any]:
    """Go danh dau Sai so (chi trong nhom/leader/admin): dung khi danh dau nham hoac khach doi so dung. Co log ai/luc nao."""
    lead = _lead_for(lead_id, user)
    if lead.get("_view_only_by_calls") or not can_edit_after_lock(user, lead):
        raise PermissionError("Chỉ trưởng nhóm / leader / admin được gỡ đánh dấu Sai số.")
    state = get_cc_state(lead_id) or {}
    if state.get("cc_status") != "wrong_number":
        raise CallCenterError("Lead này không ở trạng thái Sai số.")
    execute_supabase_query(
        lambda: _db().table("crm_leads").update({"cc_wrong_marked_at": None, "cc_wrong_marked_by": None}).eq("id", lead_id).eq("instance", settings.crm_instance).execute()
    )
    patch = recompute_lead_state(lead_id)
    _log_activity(
        lead_id, "cc_wrong_number_cleared", user.get("id"), _clean(note, _NOTE_MAX),
        {"cleared_by": user.get("id"), "previous_marked_at": _iso(state.get("cc_wrong_marked_at"))}, from_status="wrong_number", to_status=patch.get("cc_status"),
    )
    return {"callCenter": _state_summary({**state, **patch, "cc_wrong_marked_at": None})}


def clear_do_not_contact(lead_id: str, user: dict[str, Any], note: str | None = None) -> dict[str, Any]:
    """Go co 'Khong lien he lai' (chi trong nhom/leader/admin). Cac cuoc goi DNC cu khong con tinh."""
    lead = _lead_for(lead_id, user)
    if not can_edit_after_lock(user, lead):
        raise PermissionError("Chỉ trưởng nhóm / leader / admin được gỡ cờ Không liên hệ lại.")
    state = get_cc_state(lead_id) or {}
    if not state.get("cc_do_not_contact"):
        raise CallCenterError("Lead này không ở trạng thái Không liên hệ lại.")
    now_iso = _utcnow().isoformat()
    execute_supabase_query(lambda: _db().table("crm_leads").update({"cc_dnc_cleared_at": now_iso}).eq("id", lead_id).eq("instance", settings.crm_instance).execute())
    patch = recompute_lead_state(lead_id)
    _log_activity(lead_id, "cc_dnc_cleared", user.get("id"), _clean(note, _NOTE_MAX), {"cleared_at": now_iso}, from_status="do_not_contact", to_status=patch.get("cc_status"))
    return {"callCenter": _state_summary({**state, **patch, "cc_dnc_cleared_at": now_iso})}


# ── nhan tin (dry-run) ───────────────────────────────────────────────────────────────────────
_MSG_CLAIMING = {"sending", "sent", "dry_run"}  # trang thai "giu cho" idempotency_key (failed / duplicate_ignored thi khong)


def _message_rows(lead_id: str, limit: int = 300) -> list[dict[str, Any]]:
    return _rows(
        lambda: _db().table("crm_lead_activity_log").select("id, actor_id, note, metadata, created_at")
        .eq("lead_id", lead_id).eq("action", "cc_message").order("created_at", desc=True).limit(limit).execute()
    )


def _claim_rows(lead_id: str, key: str) -> list[dict[str, Any]]:
    """Cac dong cung idempotency_key cua Lead, xep theo thoi gian tao (dong DAU TIEN dang giu cho moi thang)."""
    rows = [r for r in _message_rows(lead_id) if ((r.get("metadata") or {}).get("idempotency_key") == key)]
    return sorted(rows, key=lambda r: (str(r.get("created_at") or ""), str(r.get("id") or "")))


def _claim_winner(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    return next((r for r in rows if (r.get("metadata") or {}).get("status") in _MSG_CLAIMING), None)


def _message_result(row: dict[str, Any], *, replayed: bool = False) -> dict[str, Any]:
    meta = row.get("metadata") or {}
    return {
        "status": meta.get("status"), "adapter": meta.get("adapter"), "channel": meta.get("channel"),
        "delivered": bool(meta.get("delivered")), "replayed": replayed,
    }


def zalo_block_reason(lead: dict[str, Any]) -> str | None:
    """Ly do CHAN gui Zalo that toi Lead nay (che do thu: SDT chua nam trong danh sach cho phep). None = duoc gui."""
    from app.modules.all_platform.services.crm_call_center_zalo import phone_key

    key = phone_key(lead.get("phone"))
    if not key:
        return "Lead chưa có số điện thoại hợp lệ để gửi Zalo."
    if zalo_allowlist_only() and key not in zalo_allowlist():
        return "Chế độ thử: số của Lead chưa nằm trong danh sách được phép nhận Zalo (zalo_allowlist). Tin chưa được gửi."
    return None


def _zalo_rate_check() -> None:
    """Gioi han toc do gui Zalo THAT (chung 1 tai khoan dung chung): dem tin sent/sending trong 1 phut va 1 gio gan nhat."""
    per_min, per_hour = zalo_rate_limits()
    now = _utcnow()
    since = (now - timedelta(hours=1)).isoformat()
    rows = _rows(
        lambda: _db().table("crm_lead_activity_log").select("created_at, metadata").eq("action", "cc_message").gte("created_at", since).limit(2000).execute()
    )
    times = sorted(
        t for t in (
            _parse_dt(r.get("created_at")) for r in rows
            if (r.get("metadata") or {}).get("adapter") == "zalo" and (r.get("metadata") or {}).get("status") in ("sent", "sending")
        ) if t
    )
    last_min = [t for t in times if t > now - timedelta(minutes=1)]
    if per_min and len(last_min) >= per_min:
        wait = max(1, int(60 - (now - last_min[0]).total_seconds()) + 1)
        raise CallCenterConflict(f"Đã đạt giới hạn gửi Zalo ({per_min} tin/phút). Thử lại sau khoảng {wait} giây.")
    if per_hour and len(times) >= per_hour:
        raise CallCenterConflict(f"Đã đạt giới hạn gửi Zalo ({per_hour} tin/giờ). Thử lại sau.")


def send_message(lead_id: str, payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """Nhan tin cho khach. Mac dinh dry-run (khong gui that). Zalo THAT chi khi crm_cc_settings.message_adapter='zalo'.

    Chinh sach (thu tu): idempotency_key (bam 2 lan khong gui 2 tin) -> quyen / Khong lien he lai / Sai so -> kenh hop le ->
    allowlist (che do thu) -> gioi han toc do -> gui. SMS / Email luon dry-run."""
    lead = _lead_for(lead_id, user)
    state = get_cc_state(lead_id)
    key = _clean(payload.get("idempotency_key") or payload.get("idempotencyKey"), 120)
    if key:  # lap lai cung khoa -> tra ket qua cu, KHONG gui lai
        winner = _claim_winner(_claim_rows(lead_id, key))
        if winner:
            return _message_result(winner, replayed=True)
    denial = call_denial(user, lead, state)
    if denial:
        if denial[0] == "do_not_contact":
            raise CallCenterConflict(denial[1])
        raise PermissionError(denial[1])
    channel = str(payload.get("channel") or "").strip().lower()
    if channel not in adapters.MESSAGE_CHANNELS:
        raise CallCenterError("Kênh nhắn tin không hợp lệ (Zalo / SMS / Email).")
    content = _clean(payload.get("content"), _NOTE_MAX)
    if not content:
        raise CallCenterError("Nhập nội dung tin nhắn.")

    real = message_mode() == "zalo" and channel == "zalo"
    if real:
        reason = zalo_block_reason(lead)
        if reason:
            _log_activity(lead_id, "cc_message_blocked", user.get("id"), content, {"channel": channel, "adapter": "zalo", "reason": reason})
            raise CallCenterConflict(reason)
        _zalo_rate_check()
    known_conv = next(((r.get("metadata") or {}).get("zalo_conversation_id") for r in _message_rows(lead_id, 50) if (r.get("metadata") or {}).get("zalo_conversation_id")), None)
    adapter = adapters.get_message_adapter(
        "zalo" if real else "dry_run", channel,
        **({"configured_account": get_setting("zalo_account_id", None), "known_conv": known_conv} if real else {}),
    )
    meta = {"channel": channel, "adapter": adapter.name, "idempotency_key": key, "status": "sending", "delivered": False}
    row_id = _log_activity(lead_id, "cc_message", user.get("id"), content, meta)
    if real and not row_id:
        raise CallCenterError("Không ghi được nhật ký gửi tin nên chưa gửi. Thử lại sau.")
    if key and row_id:  # giao tranh 2 request cung luc: dong tao SOM NHAT thang, dong con lai bo qua
        winner = _claim_winner(_claim_rows(lead_id, key))
        if winner and winner.get("id") != row_id:
            _update_activity_meta(row_id, {"status": "duplicate_ignored"})
            return _message_result(winner, replayed=True)
    try:
        result = adapter.send(lead=lead, channel=channel, content=content, actor_id=user.get("id"))
    except Exception as exc:  # noqa: BLE001
        _update_activity_meta(row_id, {"status": "failed", "error": str(exc)[:200]})
        from app.modules.all_platform.services.crm_call_center_zalo import ZaloUnavailable

        if isinstance(exc, ZaloUnavailable):
            raise CallCenterError(str(exc)) from None
        raise
    final = {"status": result.get("status"), "delivered": bool(result.get("delivered"))}
    for k in ("zalo_account_id", "zalo_conversation_id"):
        if result.get(k):
            final[k] = result[k]
    _update_activity_meta(row_id, final)
    if real:
        from app.modules.all_platform.services.crm_call_center_zalo import invalidate_read_cache

        invalidate_read_cache(lead_id)
    return {"status": result.get("status"), "adapter": adapter.name, "channel": channel, "delivered": bool(result.get("delivered")), "replayed": False}


def list_messages(lead_id: str, limit: int = 30, *, lead: dict[str, Any] | None = None, include_zalo: bool = False) -> dict[str, Any]:
    """Hoi thoai cua Lead: tin Call Center (gui tu Lead 360) + (neu include_zalo) tin trong hoi thoai Zalo cua Lead,
    gop theo thoi gian (moi nhat truoc), moi dong co nhan kenh. Tra {items, zalo:{state}}."""
    try:
        rows = _message_rows(lead_id, 200)
    except Exception:  # noqa: BLE001
        return {"items": [], "zalo": {"state": "off"}}
    rows = [r for r in rows if (r.get("metadata") or {}).get("status") != "duplicate_ignored"]
    names = _user_names({r.get("actor_id") for r in rows})
    items: list[dict[str, Any]] = [
        {
            "at": _iso(r.get("created_at")), "actor": names.get(r.get("actor_id") or ""), "content": r.get("note"),
            "channel": (r.get("metadata") or {}).get("channel"), "status": (r.get("metadata") or {}).get("status"),
            "direction": "out", "source": "call_center",
        }
        for r in rows
    ]
    zalo_info: dict[str, Any] = {"state": "off"}
    if include_zalo and lead is not None:
        from app.modules.all_platform.services.crm_call_center_zalo import read_lead_messages

        known = next(((r.get("metadata") or {}).get("zalo_conversation_id") for r in rows if (r.get("metadata") or {}).get("zalo_conversation_id")), None)
        res = read_lead_messages(lead, configured_account=get_setting("zalo_account_id", None), known_conv=known, limit=limit)
        zalo_info = {"state": res.get("state"), **({"reason": res["reason"]} if res.get("reason") else {})}
        sent = [(_parse_dt(i["at"]), (i["content"] or "").strip()) for i in items if i["channel"] == "zalo" and i["status"] in ("sent", "sending")]
        for m in res.get("messages") or []:
            at = _parse_dt(m.get("at"))
            if m.get("direction") == "out" and any(t and at and c == m["content"].strip() and abs((t - at).total_seconds()) < 600 for t, c in sent):
                continue  # chinh tin vua gui tu Call Center (da co o tren)
            items.append({
                "at": _iso(m.get("at")), "actor": m.get("sender"), "content": m["content"], "channel": "zalo",
                "status": "sent" if m.get("direction") == "out" else "received", "direction": m.get("direction"), "source": "zalo_inbox",
            })
    items.sort(key=lambda i: str(i.get("at") or ""), reverse=True)
    return {"items": items[: max(limit, 1)], "zalo": zalo_info}


# ── tong hop cho Lead 360 ────────────────────────────────────────────────────────────────────
def _message_notice(lead: dict[str, Any]) -> str | None:
    """Thong bao truoc khi gui (hien tren form): Zalo that nhung Lead nay se bi chan o che do thu."""
    try:
        return zalo_block_reason(lead)
    except Exception:  # noqa: BLE001
        return None


def _state_summary(state: dict[str, Any] | None) -> dict[str, Any]:
    s = state or {}
    status = s.get("cc_status") or "new"
    return {
        "status": status, "statusLabel": CC_STATUS_LABELS.get(status, status), "statusAt": _iso(s.get("cc_status_at")),
        "callCount": int(s.get("cc_call_count") or 0), "nextCallAt": _iso(s.get("cc_next_call_at")),
        "doNotContact": bool(s.get("cc_do_not_contact")), "discovery": s.get("cc_discovery") or {},
        "sourceDetail": s.get("source_detail") or {},
        "wrongMarkedAt": _iso(s.get("cc_wrong_marked_at")),
    }


def build_overview_block(lead: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """Khoi `callCenter` cho GET /leads/{id}/overview. DB chua co migration -> available=False (UI an card)."""
    state = get_cc_state(lead["id"])
    if state is None:
        return {"available": False}
    block = {
        "available": True,
        **_state_summary(state),
        "statuses": [{"code": c, "label": l} for c, l in CC_STATUS_LABELS.items()],
        "results": [{"code": c, "label": CC_STATUS_LABELS[c]} for c in CALL_RESULTS],
        "channels": [{"code": c, "label": l} for c, l in adapters.MESSAGE_CHANNELS.items()],
        "permissions": build_permissions(user, lead, state),
        "rules": {
            "noteMinLength": note_min_length(), "noteRequiredResults": sorted(note_required_results()),
            "callbackRequiredResults": sorted(callback_required_results()), "needOptions": need_options(),
        },
        "leadNeed": _clean(lead.get("qualification_need"), _FIELD_MAX),
        "needText": need_text(state.get("cc_discovery")),
        "handoverCheck": hot_handover_check(lead, state),
        "provider": adapters.get_call_provider().describe(),
        "messageMode": message_mode(),
        "calls": list_calls(lead["id"]),
    }
    view_only = bool(lead.get("_view_only_by_calls"))
    msgs = list_messages(lead["id"], lead=lead, include_zalo=not view_only)  # view-only: khong lo noi dung Zalo cua khach
    block["messages"] = msgs["items"]
    block["zalo"] = msgs["zalo"]
    block["messageNotice"] = _message_notice(lead) if block["messageMode"] == "zalo" else None
    return block
