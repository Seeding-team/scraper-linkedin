from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import datetime
from typing import Any

from app.core.config import settings
from app.core.supabase_client import execute_supabase_query, get_supabase_client
from app.modules.all_platform.services.crm_customer_service import (
    _clean_text,
    _customer_ids_visible_to,
    _validate_source,
    normalize_email,
    normalize_phone,
)
from app.modules.all_platform.services.crm_permission_service import (
    can_view_lead,
    can_write_lead,
    has_full_crm_access,
    get_crm_team_ids_for_user,
    get_effective_permissions,
    get_scope_visible_user_ids,
    get_crm_team_member_ids,
)
from app.modules.all_platform.services.crm_position_service import apply_position_category

logger = logging.getLogger(__name__)

LEAD_COLUMNS = (
    "id, lead_name, company_name, tax_code, position, position_category_id, "
    "position_label_snapshot, phone, phone_normalized, email, "
    "email_normalized, zalo, facebook, telegram, website, source, status, "
    "score, sdr_id, team_id, project_name, deal_stage, note, qualification_need, qualification_icp_fit, "
    "qualification_estimated_value, qualification_decision_maker, "
    "qualification_expected_timeline, qualification_ae_id, next_step, "
    "follow_up_date, converted_customer_id, converted_contact_id, "
    "converted_deal_id, converted_by, converted_at, created_by, created_at, "
    "updated_at, instance, origin_instance, handover_links, handover_by, handover_at"
)

# sdr_id/qualification_ae_id la UUID nullable - frontend co the gui "" thay vi
# null (cung ly do voi _NULLABLE_UUID_COLUMNS trong customer_lead_service.py).
_NULLABLE_UUID_COLUMNS = ("sdr_id", "team_id", "qualification_ae_id", "created_by")

LEAD_STATUS_MAP = {
    "new_lead": "mql",
    "qualifying": "mql",
    "qualified": "sql",
    "converted": "sql",
    "nurture": "nurturing",
    "disqualified": "unqualified",
}

LEAD_STATUS_FILTERS = {
    "mql": ["mql", "new_lead", "qualifying"],
    "sql": ["sql", "qualified", "converted"],
    "nurturing": ["nurturing", "nurture"],
    "unqualified": ["unqualified", "disqualified"],
}

# Chieu NGUOC LAI voi LEAD_STATUS_MAP - dung khi GHI (create_lead/update_lead).
# Client gui status theo vocab HIEN THI don gian (mql/sql/nurturing/unqualified
# - xem STATUS_OPTIONS trong LeadsDirectory.tsx va CrmLeadCreate.status mac
# dinh "mql"), phai doi ve vocab NOI BO truoc khi ghi xuong DB - cot
# crm_leads.status chi nhan new_lead/qualifying/qualified/nurture/converted/
# disqualified (CHECK constraint, migration 078). BUG THAT DA GAP: create_lead()
# va update_lead() truoc day dung NHAM LEAD_STATUS_MAP (chieu noi bo -> hien
# thi) o day, khien status="mql" (gia tri mac dinh cua CrmLeadCreate) bi ghi
# thang vao DB va vi pham CHECK constraint ngay lan tao/sua lead dau tien.
_STATUS_DISPLAY_TO_INTERNAL_MAP = {
    "mql": "new_lead",
    "sql": "qualified",
    "nurturing": "nurture",
    "unqualified": "disqualified",
}

# Toan bo 4 instance hop le trong he thong (markee = Main, 3 con lai la clone
# doc lap) - cung 1 "vu tru" voi VALID_TARGET_INSTANCES cua
# crm_customer_cross_workspace_service.py/cross_workspace_quote_service.py.
# TRUOC DAY co dinh ("cloudgate", "SECURITYZONE") voi gia dinh SAI la ham
# copy_lead_to_instance() chi chay tren Main - nhung file nay dung CHUNG cho
# ca 3 clone (settings.crm_instance khac nhau tuy noi dang chay), nen danh
# sach dich hop le phai LOAI TRU dung instance HIEN TAI dang chay (xem
# _valid_lead_copy_targets()), khong phai 1 cap co dinh giong nhau moi noi.
_ALL_LEAD_INSTANCES = ("markee", "cloudgate", "SECURITYZONE", "timetech")


def _valid_lead_copy_targets() -> tuple[str, ...]:
    return tuple(inst for inst in _ALL_LEAD_INSTANCES if inst != settings.crm_instance)


def _normalize_lead_status(row: dict[str, Any]) -> dict[str, Any]:
    raw = str(row.get("status") or "mql")
    row["legacy_status"] = raw if raw != LEAD_STATUS_MAP.get(raw, raw) else row.get("legacy_status")
    row["status"] = LEAD_STATUS_MAP.get(raw, raw)
    return row


class DuplicateLeadError(ValueError):
    def __init__(self, matches: list[dict[str, Any]]) -> None:
        super().__init__("Lead da ton tai voi so dien thoai hoac email nay.")
        self.matches = matches


def _serialize_datetimes(payload: dict[str, Any]) -> dict[str, Any]:
    """CrmLeadUpdate.follow_up_date la `datetime` (Pydantic tu parse chuoi ISO
    client gui len), nhung supabase-py json.dumps thang dict nay -> no vo voi
    "Object of type datetime is not JSON serializable" ngay khi ai do thuc su
    gui follow_up_date. Doi nguoc ve chuoi ISO ngay truoc khi ghi.
    """
    for key, value in list(payload.items()):
        if isinstance(value, datetime):
            payload[key] = value.isoformat()
    return payload


def _normalize_uuid_fields(payload: dict[str, Any]) -> dict[str, Any]:
    for col in _NULLABLE_UUID_COLUMNS:
        if payload.get(col) == "":
            payload[col] = None
    return payload


def _normalize_payload(payload: dict[str, Any], actor_id: str | None = None) -> dict[str, Any]:
    out = {key: _clean_text(value) if isinstance(value, str) else value for key, value in payload.items()}
    out["email_normalized"] = normalize_email(out.get("email"))
    out["phone_normalized"] = normalize_phone(out.get("phone"))
    _normalize_uuid_fields(out)
    _serialize_datetimes(out)
    if actor_id:
        # created_by chi de audit - khong bao gio tin gia tri client gui len.
        out["created_by"] = actor_id
    return out


def is_valid_email(value: Any) -> bool:
    text = str(value or "").strip()
    return bool(re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", text))


def _website_domain(value: str | None) -> str | None:
    text = _clean_text(value)
    if not text:
        return None
    text = text.lower()
    text = text.replace("https://", "").replace("http://", "")
    if text.startswith("www."):
        text = text[4:]
    text = text.rstrip("/")
    text = text.split("/")[0]
    return text or None


def _visible_lead_ids(user: dict[str, Any]) -> set[str] | None:
    """None = xem duoc tat ca (full CRM access). Nguoc lai, tra ve tap id
    crm_leads.id nguoi nay duoc xem: lead duoc giao (sdr_id) hoac gan lam AE
    luc qualify (qualification_ae_id), CONG THEM lead da convert sang 1 deal
    ma nguoi nay phu trach (leaded_by/sdr_id tren customer_leads) - Sale/AE
    nhan deal tu 1 lead van can xem lai lead goc.

    Ap dung dong nhat cho list_leads/company_match/KPI (yeu cau nghiep vu:
    "khong lam lo du lieu team khac qua search, KPI hoac company matching").

    "Nhom quyen"/Team CRM (migration 155, OPT-IN theo tung user - xem
    crm_permission_service.get_scope_visible_user_ids): neu user da duoc gan
    Nhom quyen VA scope hieu luc la 'personal'/'team', owner_ids duoi day mo
    rong tu [uid] thanh ca Team CRM cua user do (KHONG doi gi neu user chua
    duoc gan Nhom quyen nao - van la [uid] nhu truoc gio)."""
    scope_user_ids = get_scope_visible_user_ids(user)
    if has_full_crm_access(user) and scope_user_ids is None:
        return None
    uid = str(user.get("id") or "")
    owner_ids = list(scope_user_ids) if scope_user_ids is not None else ([uid] if uid else [])
    if not owner_ids:
        return set()

    supabase = get_supabase_client()
    visible: set[str] = set()
    own_filter_parts = [f"sdr_id.eq.{o}" for o in owner_ids] + [f"qualification_ae_id.eq.{o}" for o in owner_ids]
    if scope_user_ids is not None and get_effective_permissions(user).get("scope") == "team":
        # Phan quyen theo CRM Team: Lead gan truc tiep CRM Team (crm_leads.team_id - KHONG phai teams cu) hoac do thanh vien team tao.
        own_filter_parts += [f"team_id.eq.{t}" for t in get_crm_team_ids_for_user(uid)] + [f"created_by.eq.{o}" for o in owner_ids]
    own_filter = ",".join(own_filter_parts)
    own = execute_supabase_query(
        lambda: supabase.table("crm_leads")
        .select("id")
        .eq("instance", settings.crm_instance)
        .or_(own_filter)
        .execute()
    )
    visible.update(row["id"] for row in own.data or [] if row.get("id"))

    deal_filter = ",".join([f"leaded_by.eq.{o}" for o in owner_ids] + [f"sdr_id.eq.{o}" for o in owner_ids])
    deal_res = execute_supabase_query(
        lambda: supabase.table("customer_leads").select("id").eq("instance", settings.crm_instance).or_(deal_filter).execute()
    )
    deal_ids = [row["id"] for row in deal_res.data or [] if row.get("id")]
    if deal_ids:
        conv = execute_supabase_query(
            lambda: supabase.table("crm_leads").select("id").eq("instance", settings.crm_instance).in_("converted_deal_id", deal_ids).execute()
        )
        visible.update(row["id"] for row in conv.data or [] if row.get("id"))
    return visible


def _mark_deal_out(rows: list[dict[str, Any]]) -> None:
    """Gan `deal_out` THAT tu backend: Lead da convert ma Co hoi (customer_leads.deal_stage) = 'lost' -> OUT.
    OUT tach rieng voi 'Khong dat chuan' (unqualified/disqualified - Lead bi loai TRUOC khi convert)."""
    deal_ids = list({row["converted_deal_id"] for row in rows if row.get("converted_deal_id")})
    lost: set[str] = set()
    if deal_ids:
        supabase = get_supabase_client()
        for i in range(0, len(deal_ids), 200):
            chunk = deal_ids[i:i + 200]
            res = execute_supabase_query(
                lambda c=chunk: supabase.table("customer_leads").select("id").in_("id", c).eq("deal_stage", "lost").eq("instance", settings.crm_instance).execute()
            )
            lost.update(r["id"] for r in res.data or [])
    for row in rows:
        row["deal_out"] = bool(row.get("converted_deal_id") and row["converted_deal_id"] in lost)


def _kpi(leads: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "total": len(leads),
        "mql": sum(1 for row in leads if row.get("status") == "mql"),
        "sql": sum(1 for row in leads if row.get("status") == "sql" and not row.get("deal_out")),
        "out": sum(1 for row in leads if row.get("deal_out")),
        "nurturing": sum(1 for row in leads if row.get("status") == "nurturing"),
        "unqualified": sum(1 for row in leads if row.get("status") == "unqualified"),
    }


def list_leads(
    user: dict[str, Any],
    *,
    search: str | None = None,
    status: str | None = None,
    source: str | None = None,
    sdr_id: str | None = None,
    team: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    supabase = get_supabase_client()
    query = supabase.table("crm_leads").select(_lead_select_columns()).eq("instance", settings.crm_instance)
    if search:
        # Ngoai ten/cong ty/SDT/email: tim ca theo MA KH (crm_customers.customer_code) va MA LIEN HE
        # (crm_contacts.contact_code) - partial, o backend (lead -> khach/lien he da convert).
        or_parts = [
            f"lead_name.ilike.%{search}%", f"company_name.ilike.%{search}%",
            f"phone.ilike.%{search}%", f"email.ilike.%{search}%",
        ]
        # Ma Lead rieng (lead_code, LD0152): ilike theo ma; go tat "152"/"LD152" -> khop dung LD0152.
        if _lead_code_v2_exists():
            or_parts.append(f"lead_code.ilike.%{search}%")
            short_code = _expand_short_lead_code(search)
            if short_code:
                or_parts.append(f"lead_code.eq.{short_code}")
        if _lead_code_column_exists():  # ma lien he cu (LHxxxxxx) van tim duoc
            or_parts.append(f"contact_code.ilike.%{search}%")
        for table, code_col, lead_col in (
            ("crm_customers", "customer_code", "converted_customer_id"),
            ("crm_contacts", "contact_code", "converted_contact_id"),
        ):
            try:
                code_rows = execute_supabase_query(
                    lambda t=table, c=code_col, q=search: supabase.table(t).select("id").eq("instance", settings.crm_instance).ilike(c, f"%{q}%").limit(200).execute()
                ).data or []
            except Exception:  # cot ma chua ton tai o DB nay -> bo qua nhanh tim theo ma, van tim theo ten/SDT/email
                code_rows = []
            if code_rows:
                or_parts.append(f"{lead_col}.in.({','.join(str(r['id']) for r in code_rows)})")
        query = query.or_(",".join(or_parts))
    if status:
        # 'out' = Lead da convert co Co hoi OUT (loc theo deal_out o duoi, nen o day lay nhom da convert/sql)
        status_values = LEAD_STATUS_FILTERS.get("sql" if status == "out" else status, [status])
        query = query.in_("status", status_values)
    if source:
        query = query.eq("source", source)
    if sdr_id:
        # Loc theo nguoi phu trach: SDR cua lead HOAC Sale phu trach (qualification_ae_id, o drawer "Sale phu trach").
        # Truoc day chi so sdr_id nen lead co Sale phu trach la nguoi nay ma sdr_id khac thi loc khong ra.
        if re.fullmatch(r"[0-9a-fA-F-]{36}", sdr_id):
            query = query.or_(f"sdr_id.eq.{sdr_id},qualification_ae_id.eq.{sdr_id}")
        else:
            query = query.eq("sdr_id", sdr_id)

    res = execute_supabase_query(lambda: query.order("updated_at", desc=True).execute())
    rows = [_normalize_lead_status(row) for row in (res.data or [])]
    visible = _visible_lead_ids(user)
    if visible is not None:
        rows = [row for row in rows if row.get("id") in visible]
    _mark_deal_out(rows)
    if status == "out":
        rows = [row for row in rows if row.get("deal_out")]
    elif status == "sql":
        rows = [row for row in rows if not row.get("deal_out")]  # Lead OUT khong con tinh la SQL dang xu ly

    if team:
        # "Team" = Team CRM THAT (crm_teams/crm_team_members, migration 155) -
        # fix 2026-10-03 (dong bo voi crm_customer_service.py): truoc day dung
        # phong ban HR text (members.team) thay vi Team CRM that nen dropdown
        # "Tất cả Team" hien sai danh sach + loc sai nguoi.
        crm_team_member_ids = get_crm_team_member_ids(team)
        rows = [
            row for row in rows
            if str(row.get("sdr_id") or "") in crm_team_member_ids
            or str(row.get("qualification_ae_id") or "") in crm_team_member_ids
            or str(row.get("team_id") or "") == str(team)
        ]

    total = len(rows)
    start = (page - 1) * page_size
    page_rows = rows[start:start + page_size]
    for row in page_rows:
        row["can_write"] = can_write_lead(user, row)
    return {"items": page_rows, "total": total, "page": page, "page_size": page_size, "kpi": _kpi(rows)}


def get_lead(lead_id: str, user: dict[str, Any]) -> dict[str, Any]:
    # BUG THAT DA GAP: .single() nem APIError tho (PGRST116) khi 0 dong khop -
    # khien nhanh "if not lead" ben duoi thanh dead code. Doi sang .maybe_single().
    supabase = get_supabase_client()
    res = execute_supabase_query(
        lambda: supabase.table("crm_leads").select(_lead_select_columns()).eq("id", lead_id).eq("instance", settings.crm_instance).maybe_single().execute()
    )
    lead = res.data if res else None
    if not lead:
        raise ValueError("Khong tim thay lead.")
    lead = _normalize_lead_status(lead)
    if not can_view_lead(user, lead):
        # Neu lead da convert, thu nap deal lien quan de kiem tra quyen xem
        # qua deal (xem docstring can_view_lead) truoc khi tu choi hang.
        if lead.get("converted_deal_id"):
            deal_res = execute_supabase_query(
                lambda: supabase.table("customer_leads")
                .select("id, leaded_by, sdr_id")
                .eq("id", lead["converted_deal_id"])
                .eq("instance", settings.crm_instance)
                .execute()
            )
            deal_rows = deal_res.data or []
            lead["_converted_deal"] = deal_rows[0] if deal_rows else None
        if not can_view_lead(user, lead):
            # Call Center: nhan vien tung ghi cuoc goi van xem duoc (READ-ONLY) sau khi lead da ban giao.
            # Chi tra DB khi that su bi tu choi, va chi cho MOT lead (khong nam trong vong lap danh sach).
            from app.modules.all_platform.services.crm_call_center_service import viewer_has_called

            if viewer_has_called(lead_id, str((user or {}).get("id") or "")):
                lead["_called_by_user"] = True
                lead["_view_only_by_calls"] = True
        if not can_view_lead(user, lead):
            raise PermissionError("Khong co quyen xem lead nay.")
    lead.pop("_converted_deal", None)
    lead.pop("_called_by_user", None)
    lead["can_write"] = can_write_lead(user, lead)
    return lead


def _duplicate_query(
    email_normalized: str | None,
    phone_normalized: str | None,
    exclude_id: str | None = None,
    raw_phone_digits: str | None = None,
) -> list[dict[str, Any]]:
    supabase = get_supabase_client()
    matches: dict[str, dict[str, Any]] = {}
    if email_normalized:
        res = execute_supabase_query(
            lambda: supabase.table("crm_leads").select(LEAD_COLUMNS).eq("email_normalized", email_normalized).eq("instance", settings.crm_instance).execute()
        )
        for row in res.data or []:
            matches[row["id"]] = _normalize_lead_status(row)
    if phone_normalized:
        res = execute_supabase_query(
            lambda: supabase.table("crm_leads").select(LEAD_COLUMNS).eq("phone_normalized", phone_normalized).eq("instance", settings.crm_instance).execute()
        )
        for row in res.data or []:
            matches[row["id"]] = _normalize_lead_status(row)
    # Fallback so sanh chuoi so tho (bo het ky tu khong phai chu so) khi SDT
    # nhap vao KHONG chuan hoa duoc (vn_phone_to_e164 tra None vi sai do dai/
    # dinh dang) - vd du lieu seed/cu co san bi thieu 1 so ("090303811", 9 ky
    # tu thay vi 10). Neu chi dua vao phone_normalized, ca 2 ben (SDT vua nhap
    # va SDT da luu) deu None nen khong bao gio khop duoc, dan den bo lot
    # trung lap hoan toan am tham (bug thuc te nguoi dung phat hien). Chi chay
    # khi phone_normalized rong (SDT hop le da duoc query o tren roi) VA co it
    # nhat vai chu so de tranh quet toan bo bang voi chuoi rong.
    if not phone_normalized and raw_phone_digits and len(raw_phone_digits) >= 6:
        res = execute_supabase_query(
            lambda: supabase.table("crm_leads").select(LEAD_COLUMNS).eq("instance", settings.crm_instance).not_.is_("phone", "null").execute()
        )
        for row in res.data or []:
            stored_digits = "".join(ch for ch in str(row.get("phone") or "") if ch.isdigit())
            if stored_digits and stored_digits == raw_phone_digits:
                matches[row["id"]] = _normalize_lead_status(row)
    if exclude_id:
        matches.pop(exclude_id, None)
    return list(matches.values())


def duplicate_check(user: dict[str, Any], phone: str | None, email: str | None) -> list[dict[str, Any]]:
    raw_digits = "".join(ch for ch in str(phone or "") if ch.isdigit())
    matches = _duplicate_query(normalize_email(email), normalize_phone(phone), raw_phone_digits=raw_digits)
    visible = _visible_lead_ids(user)
    if visible is not None:
        matches = [row for row in matches if row.get("id") in visible]
    # BUG THAT DA GAP (phat hien 2026-10-31 khi test wizard "+ Tao co hoi" tu
    # Omnichannel Inbox bang Playwright that): _duplicate_query() doc thang
    # LEAD_COLUMNS tu crm_leads, KHONG qua get_lead()/list_leads() nen thieu
    # han field can_write - FE (mapLead()) doc thieu field nay se mac dinh ve
    # false, lam MOI input trong LeadDetailDrawer bi khoa disabled het khi mo
    # 1 Lead tim thay qua duplicate-check (vd luong resume cua
    # QuickCreateOpportunityFromInbox) dung MA KHONG co cach nao sua duoc.
    for row in matches:
        row["can_write"] = can_write_lead(user, row)
    return matches


def _validate_owner(owner_id: str | None) -> None:
    """sdr_id must always be an active app_users row; never trust display text
    or an arbitrary UUID supplied by a client/import file."""
    if not owner_id:
        return
    supabase = get_supabase_client()
    res = execute_supabase_query(
        lambda: supabase.table("app_users")
        .select("id, is_active")
        .eq("id", owner_id)
        .eq("is_active", True)
        .limit(1)
        .execute()
    )
    if not (res.data or []):
        raise ValueError("Nguoi phu trach Lead khong ton tai hoac da ngung hoat dong.")


def company_match(user: dict[str, Any], tax_code: str | None, website: str | None, name: str | None) -> list[dict[str, Any]]:
    """Tim crm_customers khop theo tax_code chinh xac, domain website (bo
    protocol/www/dau '/' cuoi ca 2 phia truoc khi so sanh), hoac ten fuzzy
    (ilike - kiem tra DB nay chua bat pg_trgm nen dung ilike thuong, khong
    them extension moi). Loc theo cung visibility voi list_leads/KPI de
    khong lo du lieu khach hang team khac qua company matching."""
    supabase = get_supabase_client()
    matches: dict[str, dict[str, Any]] = {}
    tax_code_clean = _clean_text(tax_code)
    if tax_code_clean:
        res = execute_supabase_query(
            lambda: supabase.table("crm_customers").select("*").eq("tax_code", tax_code_clean).eq("instance", settings.crm_instance).execute()
        )
        for row in res.data or []:
            row["match_reason"] = "tax_code"
            matches[row["id"]] = row

    domain = _website_domain(website)
    if domain:
        res = execute_supabase_query(
            lambda: supabase.table("crm_customers").select("*").ilike("website", f"%{domain}%").eq("instance", settings.crm_instance).execute()
        )
        for row in res.data or []:
            if row["id"] in matches:
                continue
            if _website_domain(row.get("website")) == domain:
                row["match_reason"] = "website"
                matches[row["id"]] = row

    name_clean = _clean_text(name)
    if name_clean:
        res = execute_supabase_query(
            lambda: supabase.table("crm_customers").select("*").ilike("customer_name", f"%{name_clean}%").eq("instance", settings.crm_instance).execute()
        )
        for row in res.data or []:
            if row["id"] in matches:
                continue
            row["match_reason"] = "name"
            matches[row["id"]] = row

    results = list(matches.values())
    visible = _customer_ids_visible_to(user)
    if visible is not None:
        results = [row for row in results if row.get("id") in visible]
    return results


def create_lead(payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    actor_id = str(user.get("id") or "")
    allow_duplicate = bool(payload.pop("allow_duplicate", False))
    allow_no_contact = bool(payload.pop("allow_no_contact", False))
    data = _normalize_payload(payload, actor_id=actor_id)
    if not data.get("lead_name"):
        raise ValueError("Vui long nhap ten Lead.")
    if not allow_no_contact and not data.get("phone") and not data.get("email"):
        raise ValueError("Can nhap so dien thoai hoac email.")
    if data.get("phone") and not data.get("phone_normalized"):
        raise ValueError("So dien thoai khong hop le.")
    if data.get("email"):
        if not is_valid_email(data["email"]):
            raise ValueError("Email khong hop le.")
    duplicate_rows = _duplicate_query(
        data.get("email_normalized"),
        data.get("phone_normalized"),
        raw_phone_digits="".join(ch for ch in str(data.get("phone") or "") if ch.isdigit()),
    )
    if duplicate_rows and not allow_duplicate:
        raise DuplicateLeadError(duplicate_rows)
    _validate_source(data.get("source"))
    apply_position_category(data)
    # Khong tin sdr_id client gui len tru khi actor co full CRM access (cung
    # quy tac voi owner_id tren crm_customers.create_customer()).
    if not (has_full_crm_access(user) and data.get("sdr_id")):
        data["sdr_id"] = actor_id or None
    _validate_owner(data.get("sdr_id"))
    # GD3: Team member tu tao Lead -> mac dinh nguoi phu trach = chinh minh + CRM Team cua minh (khong can tu ban giao).
    # User khong thuoc CRM Team nao (vd Marketing tao Lead de ban giao) khong bi gan tu dong.
    if actor_id and not data.get("qualification_ae_id"):
        from app.modules.all_platform.services.crm_permission_service import get_crm_team_id_for_user

        own_team = get_crm_team_id_for_user(actor_id)
        if own_team:
            data["qualification_ae_id"] = actor_id
            data.setdefault("team_id", own_team)
    if data.get("status") in ("sql", "qualified", "converted"):
        raise ValueError("Khong duoc tao lead voi status SQL/converted truc tiep - phai qua Convert Lead.")
    raw_status = str(data.get("status") or "mql")
    data["status"] = _STATUS_DISPLAY_TO_INTERNAL_MAP.get(raw_status, raw_status)
    data["instance"] = settings.crm_instance
    # Workspace GOC - khong bao gio tin gia tri client gui len, va KHONG DOI
    # sau nay du Lead co bi copy sang site khac (xem copy_lead_to_instance).
    data["origin_instance"] = settings.crm_instance
    logger.info(
        "tenant_write table=crm_leads operation=insert settings.crm_instance=%s resolved_instance=%s",
        settings.crm_instance,
        data["instance"],
    )
    supabase = get_supabase_client()
    res = execute_supabase_query(lambda: supabase.table("crm_leads").insert(data).execute())
    return get_lead(res.data[0]["id"], user)


def update_lead(lead_id: str, payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    current = get_lead(lead_id, user)
    if not can_write_lead(user, current):
        raise PermissionError("Khong co quyen sua lead nay.")
    data = {key: _clean_text(value) if isinstance(value, str) else value for key, value in payload.items()}
    # The qualification drawer also owns project_id (picking an EXISTING
    # Project via a picker), which only makes sense once a Deal/Customer
    # exists - keep that one Deal-only by stripping it before writing
    # crm_leads, then sync below if a converted deal exists. team_id is a Team
    # CRM id (crm_teams) on crm_leads, while customer_leads.team_id still points
    # at the legacy KPI teams table, so it must remain Lead-only here. Mapping
    # it into the Deal update makes the whole sync fail on the FK and causes the
    # UI to look correct until a hard refresh reloads the unsynced Deal.
    # project_name/deal_stage are real crm_leads fields (persist even before
    # conversion), so they must remain in `data`.
    _DEAL_ONLY_UPDATE_FIELDS = ("project_id",)
    deal_only_updates = {
        key: data.pop(key)
        for key in _DEAL_ONLY_UPDATE_FIELDS
        if key in data
    }
    if "email" in data:
        data["email_normalized"] = normalize_email(data.get("email"))
    if "phone" in data:
        data["phone_normalized"] = normalize_phone(data.get("phone"))
    _normalize_uuid_fields(data)
    _serialize_datetimes(data)
    _validate_source(data.get("source"))
    apply_position_category(data, current_position_category_id=current.get("position_category_id"))

    # Quy tac cot loi: update_lead la PLAIN UPDATE, KHONG BAO GIO duoc tao
    # Customer/Contact/Deal - kem ca chuyen status sang 'qualified'. Rieng
    # status='converted' chi duoc phep di qua convert_lead() (RPC lam dung
    # viec tao ho so + danh dau converted trong 1 transaction).
    if data.get("status") == "converted":
        raise ValueError("Khong duoc tu doi status sang converted - phai goi Convert Lead.")
    if "status" in data:
        raw_status = str(data.get("status") or "")
        if raw_status == "sql" and not current.get("converted_deal_id"):
            raise ValueError("Lead chi duoc chuyen sang SQL thong qua luong Tao co hoi.")
        data["status"] = _STATUS_DISPLAY_TO_INTERNAL_MAP.get(raw_status, raw_status)
    if not (has_full_crm_access(user) and "sdr_id" in data):
        data.pop("sdr_id", None)
    # SDR luon theo Sale phu trach: chon/doi Sale phu trach (qualification_ae_id) thi sdr_id = nguoi do, khong can chon
    # SDR rieng (tranh lech SDR/Sale, vd SDR=Minh nhung Sale=Mai). Dat SAU buoc loai sdr_id o tren vi day la he qua cua
    # viec gan Sale phu trach (nguoi duoc phep sua lead), khong phai tu y doi SDR.
    if data.get("qualification_ae_id"):
        _validate_owner(data["qualification_ae_id"])
        data["sdr_id"] = data["qualification_ae_id"]
    # "Marketing" (cot created_by, hien o LeadsDirectory) - cho phep doi TAY
    # sau khi tao (feedback leader 2026-09-27: "cho thêm marketing cũng đổi
    # được"), cung 1 rule quyen voi sdr_id o tren - CHI full CRM access moi
    # doi duoc. Luc TAO Lead (create_lead/_normalize_payload) van luon ep
    # created_by = actor_id that, khong an huong boi thay doi nay.
    if not (has_full_crm_access(user) and "created_by" in data):
        data.pop("created_by", None)

    data.pop("id", None)
    data.pop("converted_customer_id", None)
    data.pop("converted_contact_id", None)
    data.pop("converted_deal_id", None)
    data.pop("converted_by", None)
    data.pop("converted_at", None)

    supabase = get_supabase_client()
    res = execute_supabase_query(lambda: supabase.table("crm_leads").update(data).eq("id", lead_id).eq("instance", settings.crm_instance).execute())
    if not res.data:
        raise ValueError("Khong tim thay lead.")

    # Dong bo sang Co hoi (Deal) da duoc convert tu Lead nay, neu co - chi update
    # cac truong "xac minh" tuong ung, KHONG bao gio doi deal_stage/status (xem
    # docstring update_customer_lead: "Update thong thuong, khong phai stage
    # change"). Chi map truong nao THAT SU co trong payload goc de tranh 1 lan
    # save chi doi 1 truong lai ghi de cac truong khac cua Deal bang gia tri cu/
    # None. Import tre giong delete_lead() o duoi de tranh vong import.
    converted_deal_id = current.get("converted_deal_id")
    if converted_deal_id:
        _LEAD_TO_DEAL_FIELD_MAP = {
            "qualification_need": "service_package",
            "qualification_estimated_value": "estimated_budget",
            "next_step": "next_step",
            "follow_up_date": "follow_up_date",
            "qualification_ae_id": "sdr_id",
            "project_name": "project_name",
            "deal_stage": "deal_stage",
        }
        deal_updates = {
            deal_field: data[lead_field]
            for lead_field, deal_field in _LEAD_TO_DEAL_FIELD_MAP.items()
            if lead_field in data
        }
        deal_updates.update(deal_only_updates)
        # Sale/Presale da duoc validate o Lead (can_write + _validate_owner). Validate Deal chi cho Sale/Both nen se
        # chan Presale (vd Re-assign sau convert cho Presale) -> ghi thang sdr_id, khong qua validate Deal.
        if "sdr_id" in deal_updates:
            try:
                execute_supabase_query(lambda: supabase.table("customer_leads").update({"sdr_id": deal_updates.pop("sdr_id") or None}).eq("id", converted_deal_id).eq("instance", settings.crm_instance).execute())
            except Exception:
                logger.warning("Khong dong bo sdr Lead %s sang Deal %s.", lead_id, converted_deal_id, exc_info=True)
        if deal_updates:
            try:
                from app.modules.all_platform.services.customer_lead_service import update_customer_lead
                update_customer_lead(converted_deal_id, deal_updates, actor=user)
            except Exception:
                logger.warning(
                    "Khong the dong bo Lead %s sang Deal %s sau khi luu xac minh (bo qua, Lead da luu thanh cong).",
                    lead_id,
                    converted_deal_id,
                    exc_info=True,
                )

    # Lead da chuyen doi: ten/SDT/email/cong ty sua o day -> Lien he, Khach hang, Co hoi, Bao gia sinh ra tu lead doi theo.
    try:
        from app.modules.all_platform.services.crm_cascade_sync_service import propagate_lead_change
        propagate_lead_change(current, res.data[0])
    except Exception:
        logger.warning("Khong the dong bo Lead %s xuong khach hang/lien he/bao gia (bo qua).", lead_id, exc_info=True)

    return get_lead(lead_id, user)


class LeadLinkedError(ValueError):
    """Lead da sinh ra du lieu downstream (Co hoi/Bao gia/Hop dong/Lien he/
    Khach hang) - KHONG con chan xoa (feedback 2026-09-23), chi la tin hieu
    "can hoi xac nhan truoc". summary = so dem tung loai se bi xoa kem."""

    def __init__(self, message: str, links: dict[str, Any], summary: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.links = links
        self.summary = summary or {}


def delete_lead(lead_id: str, user: dict[str, Any], confirm_cascade: bool = False) -> None:
    """Xoa 1 Lead. KHONG chan quyen (feedback 2026-09-23: "ai muốn xóa thì
    xóa, nhớ hỏi trước khi xóa") - chi gioi han trong tenant hien tai.

    Lead da convert: "tương tự lead và cái nào nó liên quan" - xoa KEM du lieu
    sinh ra tu Lead (Co hoi + Bao gia/Hop dong cua no, Nguoi lien he; Khach
    hang chi xoa neu khong con du lieu nao khac - xem
    crm_delete_cascade_service._lead_related). confirm_cascade=False ma con du
    lieu lien quan -> raise LeadLinkedError kem summary, KHONG xoa gi."""
    # Import tre de tranh vong import (cascade service -> supabase_quote_service).
    from app.modules.all_platform.services.crm_delete_cascade_service import (
        CascadeConfirmRequired,
        delete_lead_cascade,
        get_in_tenant,
    )

    current = get_in_tenant(
        "crm_leads", lead_id,
        "id, lead_name, status, converted_customer_id, converted_contact_id, converted_deal_id",
    )
    if not current:
        raise ValueError("Khong tim thay lead.")
    links = {
        "customer_id": current.get("converted_customer_id") or None,
        "contact_id": current.get("converted_contact_id") or None,
        "deal_id": current.get("converted_deal_id") or None,
    }
    try:
        delete_lead_cascade(current, user.get("id"), confirm_cascade)
    except CascadeConfirmRequired as exc:
        raise LeadLinkedError(str(exc), links, exc.summary) from exc


def delete_leads_bulk(lead_ids: list[str], user: dict[str, Any], confirm_cascade: bool = False) -> dict[str, Any]:
    """
    Chức năng: Xóa hàng loạt Lead (Bulk Delete) được tick chọn từ danh sách.
    Thay đổi: Bổ sung phương thức xóa theo lô, xử lý an toàn từng Lead qua delete_lead().
    - Không chặn quyền; Lead còn dữ liệu liên quan cần confirm_cascade=True (FE đã hỏi xác nhận).
    - Áp dụng nguyên tắc: Lỗi ở 1 Lead không làm gián đoạn việc xóa các Lead hợp lệ còn lại.
    - Trả về danh sách deleted_ids (thành công) và failed (thất bại kèm lý do).
    """
    deleted_ids: list[str] = []
    failed: list[dict[str, Any]] = []
    for lead_id in lead_ids:
        lead_id_str = str(lead_id or "").strip()
        if not lead_id_str:
            continue
        try:
            delete_lead(lead_id_str, user, confirm_cascade=confirm_cascade)
            deleted_ids.append(lead_id_str)
        except Exception as exc:
            failed.append({
                "lead_id": lead_id_str,
                "message": str(exc),
                "requiresCascadeConfirm": isinstance(exc, LeadLinkedError),
                "summary": exc.summary if isinstance(exc, LeadLinkedError) else None,
            })
    return {"deleted_ids": deleted_ids, "failed": failed}


def copy_lead_to_instance(lead_id: str, target_instance: str, user: dict[str, Any]) -> dict[str, Any]:
    """Admin-only: TAO 1 BAN SAO cua 1 Lead (dau moi tho, CHUA convert) sang 1
    workspace khac trong 4 instance (markee/cloudgate/SECURITYZONE/timetech) -
    Lead GOC van giu nguyen o workspace hien tai (khong xoa/doi instance ban
    goc, khac voi "chuyen han"). Danh sach dich hop le LOAI TRU dung instance
    dang chay ham nay (xem _valid_lead_copy_targets()). KHONG cascade gi ca -
    Lead chua convert thi chua sinh ra Khach hang/Lien he/Co hoi nao ca (xem
    migration 078). Chan neu da convert: luc do ban sao se khong co y nghia vi
    da co du lieu downstream rieng cua workspace goc."""
    valid_targets = _valid_lead_copy_targets()
    if target_instance not in valid_targets:
        raise ValueError(f"Workspace \"{target_instance}\" khong hop le.")
    current = get_lead(lead_id, user)
    if current.get("_view_only_by_calls"):
        raise PermissionError("Bạn chỉ được xem lịch sử cuộc gọi của Lead này - không có quyền sao chép.")
    if current.get("status") == "sql" or current.get("converted_customer_id"):
        raise ValueError(
            "Lead đã ở giai đoạn SQL (đã qualify) hoặc đã chuyển đổi thành Khách hàng - không thể sao chép sang workspace khác."
        )
    supabase = get_supabase_client()
    # Lay lai dong RAW (khong qua _normalize_lead_status trong get_lead() -
    # ham do doi 'status' sang vocab hien thi vd 'mql', khong dung duoc de
    # insert lai vi se vi pham CHECK constraint cua cot status).
    raw_res = execute_supabase_query(
        lambda: supabase.table("crm_leads")
        .select(LEAD_COLUMNS)
        .eq("id", lead_id)
        .eq("instance", settings.crm_instance)
        .maybe_single()
        .execute()
    )
    raw = raw_res.data if raw_res else None
    if not raw:
        raise ValueError("Không tìm thấy Lead ở workspace hiện tại.")
    # Chan copy VE DUNG workspace da tao ra Lead nay ban dau (du dang dung o
    # site nao) - tranh trung lap khi bi copy qua lai nhieu vong (BUG THAT DA
    # GAP: Markee -> CloudGate -> copy nguoc lai Markee tao ban trung o dung
    # noi da tao ra no). origin_instance khong bao gio doi (xem create_lead()),
    # fallback ve instance hien tai cho du lieu cu chua backfill (khong xay
    # ra tren du lieu that vi migration 128 da backfill toan bo).
    origin_instance = raw.get("origin_instance") or raw.get("instance")
    if target_instance == origin_instance:
        raise ValueError(
            "Không thể sao chép Lead về đúng workspace đã tạo ra nó ban đầu."
        )
    copy_data = {
        key: value
        for key, value in raw.items()
        if key
        not in (
            "id",
            "created_at",
            "updated_at",
            "converted_customer_id",
            "converted_contact_id",
            "converted_deal_id",
            "converted_by",
            "converted_at",
            "lead_code",  # ban sao o workspace khac nhan ma Lead RIENG (DB tu sinh)
            "contact_code",  # ban sao o workspace khac nhan ma RIENG (DB tu sinh), khong dung lai ma goc
        )
    }
    copy_data["instance"] = target_instance
    res = execute_supabase_query(lambda: supabase.table("crm_leads").insert(copy_data).execute())
    return res.data[0]


def copy_leads_to_instance(assignments: list[dict[str, Any]], user: dict[str, Any]) -> dict[str, Any]:
    """Ban nhieu (bulk) cua copy_lead_to_instance() - sao chep NHIEU Lead cung
    luc, MOI Lead duoc chon 1 workspace dich RIENG (khong bat buoc cung 1
    workspace cho ca lo - vd Lead A -> CloudGate, Lead B -> SecurityZone
    trong CUNG 1 lan bam). `assignments` la danh sach
    [{"lead_id": ..., "target_instance": ...}, ...]. Loi o 1 Lead (da
    convert, dung origin, khong tim thay...) KHONG chan cac Lead con lai -
    tra ve ket qua tung Lead rieng (thanh cong/that bai + ly do) de FE hien
    thi day du, giong tinh than "khong de 1 dong xau lam hong ca lo"."""
    copied: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    for item in assignments:
        lead_id = str(item.get("lead_id") or "")
        target_instance = str(item.get("target_instance") or "")
        try:
            if not lead_id or not target_instance:
                raise ValueError("Thiếu lead_id hoặc target_instance.")
            copied.append(copy_lead_to_instance(lead_id, target_instance, user))
        except Exception as exc:
            failed.append({"lead_id": lead_id, "message": str(exc)})
    return {"copied": copied, "failed": failed}


def _request_hash(payload: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode("utf-8")).hexdigest()


_LEAD_CODE_COLUMN: dict[str, bool] = {}


def _lead_code_column_exists() -> bool:
    """crm_leads.contact_code (migration 178) da ton tai chua - chi cache khi co (tranh loi neu deploy truoc migration)."""
    if _LEAD_CODE_COLUMN.get("ok"):
        return True
    try:
        get_supabase_client().table("crm_leads").select("contact_code").limit(1).execute()
        _LEAD_CODE_COLUMN["ok"] = True
        return True
    except Exception:  # noqa: BLE001
        return False


def _lead_code_v2_exists() -> bool:
    """crm_leads.lead_code (migration 207/245, ma LDxxxx) da ton tai chua - chi cache khi co."""
    if _LEAD_CODE_COLUMN.get("v2"):
        return True
    try:
        get_supabase_client().table("crm_leads").select("lead_code").limit(1).execute()
        _LEAD_CODE_COLUMN["v2"] = True
        return True
    except Exception:  # noqa: BLE001
        return False


def _expand_short_lead_code(search: str | None) -> str | None:
    """Go tat "152" / "LD152" / "ld0152" -> "LD0152" (dang that trong DB, lpad 4). Khac -> None."""
    m = re.fullmatch(r"(?:LD)?0*(\d{1,9})", (search or "").strip(), flags=re.IGNORECASE)
    return f"LD{int(m.group(1)):04d}" if m and int(m.group(1)) > 0 else None


def _lead_select_columns() -> str:
    """LEAD_COLUMNS + ma Lead (lead_code, LDxxxx) de UI hien thi - chi khi cot da ton tai (migration 207/245)."""
    return f"{LEAD_COLUMNS}, lead_code" if _lead_code_v2_exists() else LEAD_COLUMNS


def _lead_contact_code(lead_id: str) -> str | None:
    """Ma lien he (LHxxxxxx) DB tu sinh luc tao Lead."""
    if not _lead_code_column_exists():
        return None
    try:
        rows = execute_supabase_query(
            lambda: get_supabase_client().table("crm_leads").select("contact_code").eq("id", lead_id).limit(1).execute()
        ).data or []
        return (rows[0].get("contact_code") or None) if rows else None
    except Exception:  # noqa: BLE001
        return None


def _apply_convert_codes(data: dict[str, Any], payload: dict[str, Any], lead_code: str | None) -> None:
    """Sau convert: (1) Contact TAO MOI tu Lead giu NGUYEN contact_code cua Lead (khong sinh ma moi);
    (2) Customer sinh customer_code NGAY luc convert (neu chua co)."""
    supabase = get_supabase_client()
    contact = data.get("contact") if isinstance(data.get("contact"), dict) else None
    if contact and contact.get("id") and lead_code and not _clean_text(payload.get("contact_id")) and contact.get("contact_code") != lead_code:
        try:
            execute_supabase_query(
                lambda: supabase.table("crm_contacts").update({"contact_code": lead_code}).eq("id", contact["id"]).eq("instance", settings.crm_instance).execute()
            )
            contact["contact_code"] = lead_code
        except Exception as exc:  # noqa: BLE001 - khong chan convert, nhung log ro de doi soat
            logger.error("convert: khong giu duoc contact_code %s cho contact %s: %s", lead_code, contact.get("id"), exc)
    customer = data.get("customer") if isinstance(data.get("customer"), dict) else None
    if customer and customer.get("id"):
        try:  # ten viet tat cho khach doanh nghiep vua tao luc convert (khong ghi de gia tri da co)
            from app.modules.all_platform.services.crm_short_name_service import ensure_short_name

            ensure_short_name(customer["id"])
        except Exception as exc:  # noqa: BLE001
            logger.warning("convert: khong dien duoc ten viet tat cho %s: %s", customer.get("id"), exc)
        try:
            from app.modules.all_platform.services.supabase_project_service import _resolve_customer_code

            customer["customer_code"] = _resolve_customer_code(customer["id"])
        except Exception as exc:  # noqa: BLE001
            logger.error("convert: khong sinh duoc customer_code cho %s: %s", customer.get("id"), exc)


def convert_lead(lead_id: str, payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    current = get_lead(lead_id, user)
    if not can_write_lead(user, current):
        raise PermissionError("Khong co quyen chuyen doi lead nay.")

    actor_id = str(user.get("id") or "")
    customer = payload.get("customer")
    if customer:
        customer = _normalize_payload(dict(customer), actor_id=actor_id)
        apply_position_category(customer)
        # Khach hang MOI tao tu lead: owner = Sale phu trach cua lead (de Team/Owner o danh sach Khach hang dung team Sale),
        # khong phai nguoi bam chuyen doi/nguoi tao lead. Chi dien khi FE chua gui owner_id va Sale hop le (dang hoat dong).
        # Sale phu trach nam trong payload deal.sdr_id (FE chon trong CUNG form xac minh, chua chac da luu vao lead);
        # fallback qualification_ae_id da luu tren lead.
        ae_owner = _clean_text((payload.get("deal") or {}).get("sdr_id")) or _clean_text(current.get("qualification_ae_id"))
        if ae_owner and not _clean_text(customer.get("owner_id")):
            try:
                _validate_owner(ae_owner)
                customer["owner_id"] = ae_owner
            except Exception:
                logger.warning("convert_lead: bo qua owner=Sale phu trach %s (khong hop le)", ae_owner)
    deal = dict(payload.get("deal") or {})
    # Truoc day hard-code "dealing", bo qua FE gui gi (feedback WIP full-flow:
    # them field "Giai đoạn" cho SDR chon truoc khi tao Deal) - gio ton trong
    # gia tri FE gui (da khoa trong 1 dropdown PIPELINE_COLUMNS hop le o FE),
    # chi fallback "dealing" khi thieu/rong dung nhu truoc.
    deal["deal_stage"] = deal.get("deal_stage") or "dealing"
    # "Dự án" (feedback leader, WIP full-flow man Xac minh Lead) - FE go ten
    # Du an MOI (chua co project_id) qua field "project_name". Customer o day
    # co the la KHACH HANG MOI (chua co id truoc khi RPC crm_convert_lead
    # chay xong) nen KHONG the tao Project truoc nhu create_customer_lead() -
    # phai doi RPC tra ve customer_id THAT roi moi tao Project + patch nguoc
    # vao Deal (xem doan sau _write follow-up ben duoi, cung mau voi
    # position_category_id migration 079).
    project_name = (deal.pop("project_name", None) or "").strip()
    apply_position_category(deal)
    contact = payload.get("contact")
    if contact:
        contact = dict(contact)
        apply_position_category(contact)

    update_customer_flag = bool(payload.get("update_customer"))
    customer_id_arg = _clean_text(payload.get("customer_id"))

    args = {
        "p_lead_id": lead_id,
        "p_customer": customer,
        "p_customer_id": _clean_text(payload.get("customer_id")),
        "p_contact": contact,
        "p_contact_id": _clean_text(payload.get("contact_id")),
        "p_deal": deal,
        "p_actor_id": actor_id,
        "p_idempotency_key": _clean_text(payload.get("idempotency_key"))
        or _request_hash({"lead_id": lead_id, "customer": customer, "deal": deal, "contact": contact, "actor": actor_id}),
        "p_update_customer": bool(payload.get("update_customer")),
        "p_instance": settings.crm_instance,
    }
    supabase = get_supabase_client()
    logger.info(
        "tenant_write rpc=crm_convert_lead settings.crm_instance=%s resolved_instance=%s",
        settings.crm_instance,
        settings.crm_instance,
    )
    lead_code = _lead_contact_code(lead_id)
    res = execute_supabase_query(lambda: supabase.rpc("crm_convert_lead", args).execute())
    data = res.data or {}
    _apply_convert_codes(data, payload, lead_code)
    try:  # GD3: lich su ban giao + email cho nguoi nhan (tu xu ly thi bo qua). Loi o day KHONG lam hong convert da thanh cong.
        from app.modules.all_platform.services.crm_lead_handover_service import record_convert_handover

        record_convert_handover(current, data, payload, user, lead_code)
    except Exception as exc:  # noqa: BLE001
        logger.warning("convert: ghi nhan ban giao that bai cho lead %s: %s", lead_id, exc)
    if isinstance(data.get("lead"), dict):
        _normalize_lead_status(data["lead"])
    if isinstance(data.get("deal"), dict):
        from app.modules.all_platform.services.customer_lead_service import normalize_deal_stage

        data["deal"]["legacy_deal_stage"] = data["deal"].get("deal_stage")
        data["deal"]["deal_stage"] = normalize_deal_stage(data["deal"].get("deal_stage"))

    # migration 079 — crm_convert_lead (migration 078 SQL, unmodified here)
    # doesn't know about position_category_id/position_label_snapshot yet;
    # stamp them via explicit follow-up updates on whatever rows it created.
    # Deal + a brand-new contact are always fresh; the customer row is only
    # stamped when this call actually created/updated it (mirrors the RPC's
    # own "leave existing profile alone unless p_update_customer" rule).
    new_deal_id = (data.get("deal") or {}).get("id")
    new_customer_id_for_project = (data.get("customer") or {}).get("id")
    # PVCC tu MSC (crm_scope_items) dang gan Lead -> gan them vao Co hoi vua tao (bao gia / MSC dung lai). Loi o day khong chan convert.
    if new_deal_id:
        try:
            execute_supabase_query(
                lambda: supabase.table("crm_scope_items")
                .update({"deal_id": new_deal_id})
                .eq("lead_id", lead_id)
                .eq("instance", settings.crm_instance)
                .execute()
            )
        except Exception as exc:  # bang chua co (chua chay migration) hoac loi tam thoi
            logger.warning("Khong gan duoc PVCC vao Co hoi %s: %s", new_deal_id, exc)
    # "Dự án" go ten moi (project_name, xem chu thich o tren) - tao THAT sau
    # khi biet customer_id (co the la khach hang vua tao trong chinh RPC nay),
    # roi patch project_id nguoc vao Deal. project_id CO SAN (chon tu du an
    # da co) da duoc RPC (migration 153) tu xu ly + validate ben trong roi,
    # nen o day CHI xu ly truong hop go ten MOI.
    if project_name and not deal.get("project_id") and new_customer_id_for_project:
        from app.modules.all_platform.services.supabase_project_service import create_project

        new_project = create_project({"name": project_name, "customer_id": new_customer_id_for_project}, actor_id)
        if new_deal_id and new_project.get("id"):
            execute_supabase_query(
                lambda: supabase.table("customer_leads")
                .update({"project_id": new_project["id"]})
                .eq("id", new_deal_id)
                .eq("instance", settings.crm_instance)
                .execute()
            )
            data["deal"]["project_id"] = new_project["id"]
    if new_deal_id and deal.get("position_category_id"):
        execute_supabase_query(
            lambda: supabase.table("customer_leads")
            .update({
                "position_category_id": deal.get("position_category_id"),
                "position_label_snapshot": deal.get("position_label_snapshot"),
            })
            .eq("id", new_deal_id)
            .eq("instance", settings.crm_instance)
            .execute()
        )
    new_contact_id = (data.get("contact") or {}).get("id")
    if new_contact_id and contact and not _clean_text(payload.get("contact_id")) and contact.get("position_category_id"):
        execute_supabase_query(
            lambda: supabase.table("crm_contacts")
            .update({
                "position_category_id": contact.get("position_category_id"),
                "position_label_snapshot": contact.get("position_label_snapshot"),
            })
            .eq("id", new_contact_id)
            .eq("instance", settings.crm_instance)
            .execute()
        )
    new_customer_id = (data.get("customer") or {}).get("id")
    customer_was_written = not customer_id_arg or update_customer_flag
    if new_customer_id and customer_was_written and customer and customer.get("position_category_id"):
        execute_supabase_query(
            lambda: supabase.table("crm_customers")
            .update({
                "position_category_id": customer.get("position_category_id"),
                "position_label_snapshot": customer.get("position_label_snapshot"),
            })
            .eq("id", new_customer_id)
            .eq("instance", settings.crm_instance)
            .execute()
        )
    return data
