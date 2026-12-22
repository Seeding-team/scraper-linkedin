"""CRM/Pipeline permission helpers.

Nguyen tac phan quyen (thay cho phan quyen thuan role admin/leader/member
truoc day):

  - admin, leader: toan quyen (khong doi).
  - "Sale": nguoi thuoc 1 team co teams.team_type = 'sale' (migration 049) -
    duoc nang len ngang leader CHO RIENG Pipeline + Phan tich CRM, KHONG
    dua theo TEN team (ten team la text tu do, khong dang tin cay).
  - member thuong: doc (xem) toan bo Pipeline nhu moi nguoi, nhung chi
    sua/xoa deal do chinh minh tao (leaded_by) hoac duoc giao (sdr_id).
"""

from __future__ import annotations

import time
from typing import Any

from app.core.config import settings
from app.core.supabase_client import execute_supabase_query, get_supabase_client

_SALE_TEAM_TYPE = "sale"

_TEAM_TYPES_CACHE_TTL_SECONDS = 60.0
_TEAM_TYPES_CACHE: dict[str, tuple[float, set[str]]] = {}


def get_user_team_types(user_id: str | None) -> set[str]:
    """Tra ve tap hop team_type cua moi team ma user_id (app_users.id) dang
    la thanh vien (qua member_of_teams.id_member - luon la app_users.id,
    khong phai members.id - xem add_team_member/create_team)."""
    if not user_id:
        return set()

    now = time.monotonic()
    cached = _TEAM_TYPES_CACHE.get(user_id)
    if cached and cached[0] > now:
        return cached[1]

    try:
        supabase = get_supabase_client()
        mot_result = execute_supabase_query(
            lambda: supabase.table("member_of_teams").select("id_teams").eq("id_member", user_id).execute()
        )
        team_ids = list({r["id_teams"] for r in (mot_result.data or []) if r.get("id_teams")})
        if not team_ids:
            team_types: set[str] = set()
        else:
            teams_result = execute_supabase_query(
                lambda: supabase.table("teams").select("team_type").in_("id", team_ids).execute()
            )
            team_types = {r.get("team_type") for r in (teams_result.data or []) if r.get("team_type")}
    except Exception:
        # Loi tam thoi (mat ket noi...) -> coi nhu khong co team nao, an toan
        # hon la crash toan bo request Pipeline.
        team_types = set()

    _TEAM_TYPES_CACHE[user_id] = (now + _TEAM_TYPES_CACHE_TTL_SECONDS, team_types)
    if len(_TEAM_TYPES_CACHE) > 1000:
        for key in list(_TEAM_TYPES_CACHE.keys())[:-1000]:
            _TEAM_TYPES_CACHE.pop(key, None)
    return team_types


def clear_team_types_cache(user_id: str | None = None) -> None:
    if user_id:
        _TEAM_TYPES_CACHE.pop(user_id, None)
    else:
        _TEAM_TYPES_CACHE.clear()


def is_sale_member(user_id: str | None) -> bool:
    return _SALE_TEAM_TYPE in get_user_team_types(user_id)


# Danh ba HR (`members`, migration 043) - TEN team la text tu do (khac han
# `teams.team_type` o tren, doc lap hoan toan). Tai khoan co Member lien ket
# (linked_user_id) thuoc team "Sale" thi full CRM access BAT KE role he thong
# - quyet dinh rieng cua user (2026-09), khong lien quan gi toi co che
# teams/team_type='sale' da co san. Team "Marketing": CHI Leader duoc nang
# (da co san qua role=="leader"), Member Marketing KHONG tu dong duoc full
# access - phai duoc admin cap tay quote_business_role thi moi co (di qua
# nhanh has_quote_business_role o duoi).
_FULL_ACCESS_MEMBER_TEAMS = {"Sale"}

_MEMBER_TEAM_CACHE_TTL_SECONDS = 60.0
_MEMBER_TEAM_CACHE: dict[str, tuple[float, str | None]] = {}


def get_linked_member_team(user_id: str | None) -> str | None:
    """Team (text tu do trong bang `members`) cua Member dang lien ket voi
    tai khoan dang nhap user_id nay, neu co. None neu chua lien ket/khong co
    team. Cache ngan (60s) - cung nhip voi get_user_team_types o tren."""
    if not user_id:
        return None

    now = time.monotonic()
    cached = _MEMBER_TEAM_CACHE.get(user_id)
    if cached and cached[0] > now:
        return cached[1]

    try:
        supabase = get_supabase_client()
        result = execute_supabase_query(
            lambda: supabase.table("members").select("team").eq("linked_user_id", user_id).limit(1).execute()
        )
        rows = result.data or []
        team = (rows[0].get("team") or None) if rows else None
    except Exception:
        team = None

    _MEMBER_TEAM_CACHE[user_id] = (now + _MEMBER_TEAM_CACHE_TTL_SECONDS, team)
    if len(_MEMBER_TEAM_CACHE) > 1000:
        for key in list(_MEMBER_TEAM_CACHE.keys())[:-1000]:
            _MEMBER_TEAM_CACHE.pop(key, None)
    return team


def clear_member_team_cache(user_id: str | None = None) -> None:
    if user_id:
        _MEMBER_TEAM_CACHE.pop(user_id, None)
    else:
        _MEMBER_TEAM_CACHE.clear()


def has_quote_business_role(user: dict[str, Any] | None, target: str) -> bool:
    """True neu user da duoc gan vai tro nghiep vu bao gia `target`
    ('presale'/'sale'). `both` hop le cho ca hai vai tro, doc lap voi system
    role admin/leader/member."""
    if target not in ("presale", "sale"):
        return False
    value = str((user or {}).get("quote_business_role") or "").strip().lower()
    return value == target or value == "both"


def has_full_crm_access(user: dict[str, Any] | None) -> bool:
    """True neu user duoc xem/sua toan bo CRM: admin, leader, thanh vien
    team_type='sale', da duoc gan vai tro nghiep vu bao gia (presale/sale/
    both), hoac Member lien ket thuoc team "Sale"/"Marketing" (danh ba HR,
    xem _FULL_ACCESS_MEMBER_TEAMS - luat rieng, khong lien quan teams/
    team_type). Quote business role la nguon quyen CRM chung, khong bat
    buoc phai nam trong team sale."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role in ("admin", "leader"):
        return True
    # Phan quyen theo CRM Team: user da gan Nhom quyen voi scope 'team' KHONG phai "full" du co vai tro nghiep vu
    # sale/presale hay thuoc team Sale cu - chi duoc doc/ghi du lieu thuoc CRM Team cua minh (xem can_access_by_scope).
    if get_effective_permissions(user).get("scope") == "team":
        return False
    if has_quote_business_role(user, "sale") or has_quote_business_role(user, "presale"):
        return True
    if is_sale_member(user.get("id")):
        return True
    return get_linked_member_team(user.get("id")) in _FULL_ACCESS_MEMBER_TEAMS


def can_write_deal(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """True neu user duoc sua/xoa deal `lead` nay: co full CRM access, hoac
    la nguoi tao (leaded_by) / duoc giao (sdr_id) deal do."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if not lead:
        return False
    uid = str(user.get("id") or "")
    if not uid:
        return False
    if str(lead.get("leaded_by") or "") == uid or str(lead.get("sdr_id") or "") == uid:
        return True
    return can_access_by_scope(user, lead.get("leaded_by"), lead.get("sdr_id"))


def can_approve_quote(user: dict[str, Any] | None) -> bool:
    """SUA LAI (Phase 3 review/approve, ghi de quyet dinh cu o "Phase 1 Nang
    cap Trung tam bao gia" tung xac nhan la `bool(user)` - xem git blame/
    comment cu neu can doi lai): duyet bao gia CHI danh cho admin hoac user
    co co `can_approve_quotes=True` (cot that tren app_users, da co san tu
    truoc, chua tung duoc doc o day). Member thuong (khong co co nay) se
    KHONG con duyet duoc nua - day la thay doi hanh vi that, khong phai chi
    sua bug hien thi. CHI ap dung cho quyen BAO GIA - KHONG dung ham nay cho
    quyen Deal/Pipeline (`has_full_crm_access`/`can_write_deal` khong lien
    quan, giu nguyen)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role == "admin":
        return True
    return bool(user.get("can_approve_quotes"))


def is_web_intake_user(user: dict[str, Any] | None) -> bool:
    """True nếu user là user kỹ thuật của tích hợp Web Intake (Project 2). Chỉ dùng để cấp các ngoại lệ TỐI THIỂU bên dưới."""
    expected = (getattr(settings, "web_intake_user_id", "") or "").strip()
    return bool(expected and user and str(user.get("id") or "") == expected)


def _is_web_intake_owner(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """User Web Intake + báo giá do CHÍNH nó tạo (qua form web). Không áp dụng cho báo giá của ai khác, không bao giờ
    cấp quyền duyệt/phát hành/gửi/xoá (những quyền đó không nằm trong allowlist của khoá và vẫn cần JWT thật)."""
    if not quote or not is_web_intake_user(user):
        return False
    created_by = str(quote.get("created_by") or quote.get("createdById") or "")
    if not created_by or created_by != str(user.get("id") or ""):
        return False
    # Chỉ khi báo giá còn là bản nháp ở "Yêu cầu mới": nội bộ đã nhận xử lý (chuyển bước) thì khách không sửa nữa.
    stage = str(quote.get("processingStage") or quote.get("processing_stage") or "request")
    return stage == "request" and str(quote.get("status") or "draft") == "draft"


def can_edit_technical_quote(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """True neu user duoc sua phan KY THUAT (scope/cost/checklist) cua 1
    quote: chinh nguoi duoc gan `technical_owner_id`, hoac admin/leader/
    sale-team (full CRM access). Nguoi chi la quote_owner (phu trach gia ban)
    khong tu dong co quyen nay neu khong dong thoi la technical_owner."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if _is_web_intake_owner(user, quote):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    return (
        str(quote.get("technicalOwnerId") or quote.get("technical_owner_id") or "") == uid
        and has_quote_business_role(user, "presale")
    )


# ── Quyen doc/sua GIA VON / GIA BAN / LOI NHUAN - 3 NHOM RIENG (sua lai sau
# khi bi bac bo lan 1 vi dung 1 ham strip_cost_fields_for_user() gop chung ca
# 3 nhom, khien Sale (quote_owner) mat luon quyen XEM gia von da chot cua
# Presale - Sale KHONG THE hoan thanh markup neu khong thay duoc gia von lam
# co so). Nguyen tac: KHONG dung 1 boolean chung cho nhieu nhom field - moi
# nhom co ham VIEW rieng (va EDIT rieng neu can), khong ham nao duoc suy ra tu
# ham khac. Leader/sale-team KHONG con tu dong duoc xem gia von/loi nhuan chi
# vi system role (has_full_crm_access) nua - phai la chinh technical_owner
# (cost)/quote_owner (pricing/profit) hoac admin. Day la thay doi CO CHU DICH
# so voi can_edit_technical_quote/can_edit_quote_pricing ben duoi (van giu
# nguyen has_full_crm_access cho SUA - da la hanh vi da chot tu truoc, khong
# dong trong pham vi sua lan nay) - CHI cac ham *_view_* moi that nghiem ngat
# hon nhu vay, theo dung yeu cau "Leader khong tu dong thay cost/profit".


def _group_quote_permission_grants_all(user: dict[str, Any] | None, field: str) -> bool:
    """"Nhom quyen" (migration 155, OPT-IN): True CHI khi user da duoc gan
    Nhom quyen VA field do (`quote_cost_permission`/`quote_sell_permission`/
    `quote_release_permission`) = 'all' - dung de THEM 1 duong cap quyen MOI
    (giong admin/leader, xem/sua duoc MOI bao gia du khong phai
    technical_owner/quote_owner) cho 1 role khong phai he thong admin/leader
    (vd 1 nhan su van hanh cao cap). CO CHU DICH KHONG xu ly 'none'/
    'read_only'/'assigned' o day - 3 gia tri do da dung DUNG hanh vi mac
    dinh hien co (xem docstring tung ham *_view_*/*_edit_* quote_cost/
    quote_pricing) nen KHONG can code them; chi 'all' la duong cap MOI thuc
    su, tranh dong vao logic han che (restrictive) da rat nhieu lan sua loi
    truoc day trong file nay."""
    if not user or not field:
        return False
    eff = get_effective_permissions(user)
    group = eff.get("group")
    if not group:
        return False
    return group.get(field) == "all"


def can_view_quote_cost(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """Nhom A - TECHNICAL/COST fields (costPrice/costTotal/costNotApplicable):
    admin hoac leader (moi Leader Dev deu la Presale, can xem gia von cua ca
    team khong chi quote minh dang phu trach - yeu cau rieng, doi lai gioi han
    truoc do "leader phai la chinh technical_owner/quote_owner cua QUOTE DO"),
    HOAC chinh technical_owner (Presale duoc gan quote nay), HOAC chinh
    quote_owner (Sale duoc gan quote nay - Sale PHAI xem duoc gia von Presale
    da chot, o che do READ-ONLY, de hoan thanh markup - xem can_edit_quote_cost()
    rieng cho quyen SUA, khac hoan toan quyen XEM nay)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role in ("admin", "leader"):
        return True
    if _group_quote_permission_grants_all(user, "quote_cost_permission"):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    technical_owner_id = str(quote.get("technicalOwnerId") or quote.get("technical_owner_id") or "")
    quote_owner_id = str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "")
    return (
        (uid == technical_owner_id and has_quote_business_role(user, "presale"))
        or (uid == quote_owner_id and has_quote_business_role(user, "sale"))
    )


def can_edit_quote_cost(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """Quyen SUA gia von trong quote.

    defaultCostPriceVnd trong San pham & Dich vu chi la gia von mac dinh de
    prefill. Trong Yeu cau bao gia, gia von la gia thuc te theo case va duoc
    sua rieng boi nguoi tham gia bao gia: admin/leader/full CRM, Presale duoc
    gan technical_owner, hoac Sale duoc gan quote_owner.
    """
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if _group_quote_permission_grants_all(user, "quote_cost_permission"):
        return True
    if _is_web_intake_owner(user, quote):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    technical_owner_id = str(quote.get("technicalOwnerId") or quote.get("technical_owner_id") or "")
    quote_owner_id = str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "")
    return (
        (uid == technical_owner_id and has_quote_business_role(user, "presale"))
        or (uid == quote_owner_id and has_quote_business_role(user, "sale"))
    )


def can_view_quote_pricing(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """SUA LAI LAN 3 (theo yeu cau that: "leader thay full, khong han che" -
    truoc day leader KHONG tu dong xem duoc Markup neu khong dong thoi la
    chinh quote_owner cua quote do, gay nghich ly: leader co quyen SUA
    markup/gia ban qua can_edit_quote_pricing() (di qua has_full_crm_access())
    nhung lai KHONG xem duoc gia tri dang co - da doi lai giong het pattern
    can_view_quote_cost(): admin/leader luon xem duoc, khong phu thuoc co
    phai quote_owner cua quote do hay khong. Nhom B THAT SU CHI la PRICING
    NOI BO (hien tai la field `markupPercent` - chien luoc markup cua Sale,
    KHONG phai so hien thi cho khach). Presale thuong (khong phai leader,
    chi la technical_owner, khong dong thoi la quote_owner) VAN KHONG duoc
    xem markupPercent - gioi han nay giu nguyen, chi mo rong cho leader.

    PHAN BIET RO voi nhom C "Customer commercial" (unitPrice/discountPercent/
    discountAmount/amountAfterDiscount/vatRate/totalAmount/netRevenue/
    customerPriceBeforeVat/payment terms trong quote.data) - nhom C KHONG gac
    o day, hien thi BINH THUONG cho bat ky ai xem duoc quote (kha nang xem
    tong the da chan boi can_edit_quote/endpoint rieng), vi day la so THAT SU
    xuat hien tren ban bao gia gui khach, khong phai chien luoc noi bo."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role in ("admin", "leader"):
        return True
    if _group_quote_permission_grants_all(user, "quote_sell_permission"):
        return True
    if _is_web_intake_owner(user, quote):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    return (
        uid == str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "")
        and has_quote_business_role(user, "sale")
    )


def can_view_quote_profitability(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """Nhom C - PROFITABILITY fields (grossProfit/grossMarginPercent): admin
    HOAC leader (SUA LAI LAN 2, cung ly do voi can_view_quote_pricing() o
    tren - "leader thay full, khong han che") HOAC chinh quote_owner (Sale -
    nguoi can margin de hoan thien gia, dung yeu cau "Gia von da chot ->
    Markup -> Gia khach -> Gross profit -> Margin" tren CUNG 1 workspace).
    Presale thuong (chi la technical_owner, khong dong thoi la quote_owner/
    leader) VAN KHONG nam trong yeu cau xem loi nhuan - neu sau nay can mo
    rong tiep thi sua CHINH o day, khong suy tu can_view_quote_cost()."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role in ("admin", "leader"):
        return True
    if _group_quote_permission_grants_all(user, "quote_sell_permission"):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    return (
        uid == str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "")
        and has_quote_business_role(user, "sale")
    )


def can_edit_quote_pricing(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """True neu user duoc sua phan GIA BAN (markup/chiet khau/thanh toan) cua
    1 quote: chinh nguoi duoc gan `quote_owner_id`, hoac admin/leader/
    sale-team (full CRM access) - giu nguyen hanh vi SUA da chot tu truoc,
    KHONG doi trong lan sua permission-view nay."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if _group_quote_permission_grants_all(user, "quote_sell_permission"):
        return True
    if _is_web_intake_owner(user, quote):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    return (
        str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "") == uid
        and has_quote_business_role(user, "sale")
    )


def can_transition_quote_stage(user: dict[str, Any] | None, quote: dict[str, Any] | None, target_stage: str) -> bool:
    """Quyen chuyen processing_stage - phan theo dung nguoi phu trach dung
    buoc: chuyen SANG 'technical' hoac dang o buoc 'technical' (request-
    >technical do nguoi tao/quan ly deal thuc hien, tuong duong can_edit_quote
    cu) can quyen ky thuat; chuyen SANG 'pricing' (technical->pricing, tuc
    BAN GIAO) can quyen ky thuat (nguoi ky thuat la nguoi bam ban giao); chuyen
    SANG 'review' (pricing->review, HOAN TAT gia ban) can quyen gia ban."""
    if not user:
        return False
    if is_web_intake_user(user):  # khách web không tự chuyển bước; nội bộ phân công và xử lý trong CRM
        return False
    if has_full_crm_access(user):
        return True
    if target_stage in ("technical", "pricing"):
        return can_edit_technical_quote(user, quote)
    if target_stage == "review":
        return can_edit_quote_pricing(user, quote)
    return False


def can_edit_quote(user: dict[str, Any] | None, quote: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """True neu user duoc xem/sua 1 bao gia CHUA duyet: nguoi tao bao gia,
    nguoi quan ly/phu trach deal gan voi bao gia (leaded_by/sdr_id), nguoi co
    full CRM access (admin/leader/sale-team), hoac nguoi co quyen duyet bao gia
    (can duoc xem/sua truoc khi quyet dinh duyet). KHONG tu dong cho phep chi
    vi la nguoi tao deal khac - phai gan dung deal cua bao gia nay."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    # Quyen duyet KHONG vuot scope team: user bi gioi han theo CRM Team chi duyet/xem bao gia thuoc team minh.
    if can_approve_quote(user) and get_scope_visible_user_ids(user) is None:
        return True
    uid = str(user.get("id") or "")
    if not uid:
        return False
    if quote and str(quote.get("created_by") or quote.get("createdById") or "") == uid:
        return True
    if lead and (str(lead.get("leaded_by") or "") == uid or str(lead.get("sdr_id") or "") == uid):
        return True
    return can_access_by_scope(
        user,
        (quote or {}).get("created_by"), (quote or {}).get("createdById"),
        (quote or {}).get("quoteOwnerId"), (quote or {}).get("quote_owner_id"),
        (quote or {}).get("technicalOwnerId"), (quote or {}).get("technical_owner_id"),
        (lead or {}).get("leaded_by"), (lead or {}).get("sdr_id"),
    )


def can_manage_quote_email_settings(user: dict[str, Any] | None) -> bool:
    """True CHI khi role == admin hoac role == leader - dung tap trung o day
    (khong inline rai rac trong router) cho toan bo API cau hinh kenh gui
    email bao gia (GET/PUT/xoa credential/test IMAP/test SMTP/bat-tat kenh).
    Member (du la quote_owner/technical_owner cua bat ky bao gia nao) KHONG
    duoc quan ly cau hinh nay - day la quyen QUAN TRI kenh gui, TACH BIET
    hoan toan voi quyen GUI 1 bao gia cu the (`can_send_quote_email`)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    return role in ("admin", "leader")


def can_send_quote_email(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """True neu user duoc GUI 1 bao gia cu the qua email cho khach. THU HEP
    lai (khac ban dau) theo dung yeu cau nghiep vu:
      - admin: luon duoc.
      - leader: duoc, trong pham vi quan ly (dung role=='leader' truc tiep,
        KHONG dung has_full_crm_access() vi ham do gop ca thanh vien
        team_type='sale' - 1 sale member THUONG khong tu dong co quyen gui
        bao gia neu khong phai quote owner).
      - quote_owner_id: duoc (nguoi phu trach GIA BAN - nguoi thuc su chot
        so voi khach truoc khi gui).
      - technical_owner_id: KHONG tu co quyen (chi phu trach scope/cost noi
        bo, khong phai nguoi chot gia gui khach).
      - created_by/nguoi tao yeu cau: KHONG tu co quyen, TRU KHI dong thoi
        la quote_owner_id (tranh 1 nguoi tao bao gia ho nguoi khac roi tu y
        gui thang cho khach).
    Field mo rong rieng (permission gui bao gia dang tren app_users, vd
    `can_send_quotes`) CHUA co that trong schema - KHONG bia ra, chi kiem tra
    khi cot do THAT SU ton tai tren user dict (opt-in, an toan neu chua co)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    if role == "admin":
        return True
    if role == "leader":
        return True
    if user.get("can_send_quotes") is True:
        return True
    if _group_quote_permission_grants_all(user, "quote_release_permission"):
        return True
    uid = str(user.get("id") or "")
    if not uid or not quote:
        return False
    return (
        str(quote.get("quoteOwnerId") or quote.get("quote_owner_id") or "") == uid
        and has_quote_business_role(user, "sale")
    )


def can_view_project(user: dict[str, Any] | None) -> bool:
    """Bat ky ai dang nhap deu XEM duoc Du an (can cho dropdown chon Du an
    khi tao bao gia) - DTO tra ve van phai dung allowlist (khong lo
    manager_id/team_id neu khong can), rieng biet voi quyen quan tri."""
    return bool(user)


def can_manage_project(user: dict[str, Any] | None, project: dict[str, Any] | None = None) -> bool:
    """Quan ly Du an theo quyen CRM chung: admin/leader/member co vai tro bao
    gia (sale/presale/both) duoc them/sua; member thuong chi sua du an minh
    tao hoac duoc gan quan ly."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if not project:
        return False
    uid = str(user.get("id") or "")
    if not uid:
        return False
    return str(project.get("createdById") or project.get("created_by") or "") == uid or \
        str(project.get("managerId") or project.get("manager_id") or "") == uid


def can_manage_quote_approval_rules(user: dict[str, Any] | None) -> bool:
    """SUA LAI theo yeu cau that: "Quy tắc phê duyệt chỉ được Admin cài đặt
    thôi" - CHI role == admin (leader KHONG con quan ly duoc nua, khac voi
    truoc day). Dung tap trung cho toan bo API cau hinh Rule engine duyet bao
    gia (GET active khong can ham nay - Member/Leader van xem duoc ket qua;
    CHI PUT/sua rule moi can quyen nay). Tach biet hoan toan voi
    `can_manage_quote_email_settings` (van la Admin/Leader, khong doi)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    return role == "admin"


def can_manage_lead_classification_rules(user: dict[str, Any] | None) -> bool:
    """Dieu kien phan loai Lead (SQL/Nuoi duong/Khong dat chuan, migration 152)
    - "chỉ có admin mới được tick chọn" (yeu cau rieng cua leader) - CHI role
    == admin, dung cung pattern voi can_manage_quote_approval_rules(). GET
    khong can ham nay - moi nguoi dang nhap deu xem duoc rule dang ap dung;
    CHI PUT/sua rule moi bat buoc admin."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    return role == "admin"


def can_manage_price_book(user: dict[str, Any] | None) -> bool:
    """Bang gia VPS Zone - CRUD Draft/publish version cho Admin VA Leader
    (yeu cau rieng, mo rong tu ban dau CHI Admin - Leader cung duoc quan ly
    bang gia chuan, giong quyen Leader o cac khu vuc CRM khac, khong con
    gioi han rieng 1 minh Admin nua)."""
    if not user:
        return False
    role = str(user.get("role") or "").strip().lower()
    return role in ("admin", "leader")


def can_manage_service_catalog_pricing(user: dict[str, Any] | None) -> bool:
    """Bo gia MAC DINH cua danh muc chung (service_catalog_item_pricing,
    migration 107) - quan ly (them/sua o trang "San pham & dich vu") CHI
    Admin (mirror can_manage_price_book) - khong lien quan 1 quote cu the
    nao nen dung kiem tra role toan cuc, khong the dung
    can_view_quote_cost(user, quote) o day (chua co quote de kiem)."""
    return can_manage_shared_master_data(user)


def can_manage_shared_master_data(user: dict[str, Any] | None) -> bool:
    """Quyen quan tri master data dung chung CRM/Quote (categories,
    service_catalog, quote_forms/issuer companies, vendor import, MSC sync):
    bat ky user da dang nhap nao cung duoc them/sua/xoa (mo full quyen theo
    yeu cau 2026-11-02)."""
    return user is not None


def can_view_price_book_cost(user: dict[str, Any] | None, quote: dict[str, Any] | None) -> bool:
    """Xem gia von/vendor/ty gia cua san pham Bang gia VPS Zone TRONG BOI CANH
    1 quote dang mo (Quote Workspace picker luon mo tu 1 quote cu the, nen
    LUON co `quote` de truyen vao - KHONG bao gio goi ham nay o boi canh
    ngoai 1 quote nao). Co chu dich TAI SU DUNG y het can_view_quote_cost()
    (Nhom A - COST fields) thay vi bia them role "presale"/"sale" khong ton
    tai trong he thong nay - dung nguyen tac: admin/leader luon duoc, hoac
    chinh technical_owner_id (Presale duoc gan quote nay), hoac chinh
    quote_owner_id (Sale duoc gan quote nay, xem READ-ONLY). Neu goi khi CHUA
    co quote (vd trang quan ly Bang gia VPS Zone o "San pham & dich vu", ngoai
    Quote Workspace) thi `quote=None` -> chi admin/leader duoc xem, khop dung
    hanh vi can_view_quote_cost() khi thieu quote."""
    return can_view_quote_cost(user, quote)


def can_pin_quote(user: dict[str, Any] | None) -> bool:
    """"Ghim báo giá lên đầu" (Quote Center) - CHI Admin (khong phai Leader,
    khac voi da so quyen quan tri khac o file nay) theo dung yeu cau nguoi
    dung: "Chỉ Admin được ghim/bỏ ghim". Khong dung has_full_crm_access
    (se cho ca Leader/sale-team) - day la 1 trong so it quyen CHI rieng
    admin, giu tach biet ro rang khoi cac ham *_admin_leader khac."""
    if not user:
        return False
    return str(user.get("role") or "").strip().lower() == "admin"


def can_edit_contract(user: dict[str, Any] | None, contract: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """True neu user duoc xem/sua 1 hop dong: nguoi tao hop dong, nguoi quan
    ly/phu trach deal gan voi hop dong nay (leaded_by/sdr_id), hoac nguoi co
    full CRM access (admin/leader/sale-team). Cung logic can_edit_quote."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    uid = str(user.get("id") or "")
    if not uid:
        return False
    if contract and str(contract.get("createdById") or "") == uid:
        return True
    if lead and (str(lead.get("leaded_by") or "") == uid or str(lead.get("sdr_id") or "") == uid):
        return True
    return can_access_by_scope(
        user,
        (contract or {}).get("createdById"), (contract or {}).get("ownerId"),
        (lead or {}).get("leaded_by"), (lead or {}).get("sdr_id"),
    )


def can_write_lead(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """True neu user duoc sua/xoa 1 Lead (`crm_leads`): co full CRM access
    (admin/leader/sale-team), hoac la SDR duoc giao lead do (sdr_id). Cung
    style/quyet dinh voi can_write_deal - chi khac field so sanh (sdr_id thay
    vi leaded_by/sdr_id, vi Lead luon co dung 1 nguoi phu trach la SDR)."""
    if not user:
        return False
    if has_full_crm_access(user):
        return True
    if not lead:
        return False
    uid = str(user.get("id") or "")
    if not uid:
        return False
    if str(lead.get("sdr_id") or "") == uid:
        return True
    return can_access_by_scope(user, lead.get("sdr_id"), lead.get("qualification_ae_id"), lead.get("created_by"), team_id=lead.get("team_id"))


def can_view_lead(user: dict[str, Any] | None, lead: dict[str, Any] | None) -> bool:
    """True neu user duoc xem 1 Lead: co the sua (xem tu nhien duoc), hoac la
    AE duoc gan o buoc qualify (qualification_ae_id), hoac la nguoi phu
    trach/tao deal ma lead nay da duoc convert sang (converted_deal_id ->
    customer_leads.leaded_by/sdr_id) - Sale/AE nhan deal tu 1 lead van can
    xem lai lead goc de biet lich su qualify truoc do."""
    if not user:
        return False
    if can_write_lead(user, lead):
        return True
    if not lead:
        return False
    uid = str(user.get("id") or "")
    if not uid:
        return False
    if str(lead.get("qualification_ae_id") or "") == uid:
        return True
    converted_deal = lead.get("_converted_deal")
    if converted_deal and (str(converted_deal.get("leaded_by") or "") == uid or str(converted_deal.get("sdr_id") or "") == uid):
        return True
    if converted_deal and can_access_by_scope(user, converted_deal.get("leaded_by"), converted_deal.get("sdr_id")):
        return True
    # Call Center (Task 1): nhan vien tung ghi cuoc goi cho lead nay van XEM duoc sau khi lead da ban giao cho Sale
    # (READ-ONLY - can_write_lead khong doi). Co `_called_by_user` chi duoc dat boi get_lead() khi mo MOT lead
    # (tra DB 1 lan), khong bao gio trong vong lap danh sach.
    if lead.get("_called_by_user"):
        return True
    return False


# Luu y: quyen ho so `crm_customers` (sua/xem) KHONG dat o day - da co san,
# dung, va dang duoc dung that trong crm_customer_service.py
# (can_edit_customer/can_view_customer/_customer_ids_visible_to), cung logic
# chot voi sep (admin/leader toan quyen; owner_id duoc sua; Sale chi co deal
# lien quan duoc XEM khong duoc SUA; created_by chi audit) nhung can 1 truy
# van DB rieng (_customer_ids_visible_to) de loc danh sach hang loat cho
# list_customers - khong hop voi chu ky ham (user, customer, linked_deals)
# dung chung cho deal/quote/contract o file nay. Khong nhan doi 1 ban thu 2
# khong dung o day de tranh 2 nguon quyen lech nhau theo thoi gian.


# ── "Nhom quyen" (crm_permission_groups) + "Team CRM" (crm_teams/
# crm_team_members) - migration 155. Enforcement o day la OPT-IN THEO TUNG
# USER: chi ap dung khi user.permission_group_id CO gia tri (admin chu dong
# gan qua tab "Tai khoan CRM" moi) - user chua duoc gan gi thi MOI ham o TREN
# (has_full_crm_access va cac ham can_*) hoat dong CHINH XAC nhu truoc gio,
# khong doi hanh vi dang chay that (xem CLAUDE.md/plan phien lam viec them
# Nhom quyen/Team CRM, 2026-09-28).

_CRM_TEAM_OF_USER_CACHE_TTL_SECONDS = 60.0
_CRM_TEAM_OF_USER_CACHE: dict[str, tuple[float, str | None]] = {}
_CRM_TEAM_MEMBERS_CACHE_TTL_SECONDS = 60.0
_CRM_TEAM_MEMBERS_CACHE: dict[str, tuple[float, set[str]]] = {}
_CRM_PERMISSION_GROUP_CACHE_TTL_SECONDS = 60.0
_CRM_PERMISSION_GROUP_CACHE: dict[str, tuple[float, dict | None]] = {}


def clear_crm_permission_enforcement_cache() -> None:
    """Goi khi 1 Nhom quyen/Team CRM duoc sua qua UI moi, de thay doi co hieu
    luc ngay (khong doi toi khi cache 60s het han)."""
    _CRM_TEAM_OF_USER_CACHE.clear()
    _CRM_TEAMS_OF_USER_CACHE.clear()
    _CRM_TEAM_MEMBERS_CACHE.clear()
    _CRM_PERMISSION_GROUP_CACHE.clear()


def _get_permission_group_cached(group_id: str | None) -> dict | None:
    if not group_id:
        return None
    now = time.monotonic()
    cached = _CRM_PERMISSION_GROUP_CACHE.get(group_id)
    if cached and cached[0] > now:
        return cached[1]
    try:
        supabase = get_supabase_client()
        result = execute_supabase_query(
            lambda: supabase.table("crm_permission_groups").select("*").eq("id", group_id).limit(1).execute()
        )
        group = result.data[0] if result.data else None
    except Exception:
        group = None
    _CRM_PERMISSION_GROUP_CACHE[group_id] = (now + _CRM_PERMISSION_GROUP_CACHE_TTL_SECONDS, group)
    return group


def get_crm_team_id_for_user(user_id: str | None) -> str | None:
    if not user_id:
        return None
    now = time.monotonic()
    cached = _CRM_TEAM_OF_USER_CACHE.get(user_id)
    if cached and cached[0] > now:
        return cached[1]
    try:
        supabase = get_supabase_client()
        result = execute_supabase_query(
            lambda: supabase.table("crm_team_members").select("crm_team_id").eq("user_id", user_id).limit(1).execute()
        )
        team_id = result.data[0].get("crm_team_id") if result.data else None
        if not team_id:
            leader_result = execute_supabase_query(
                lambda: supabase.table("crm_teams").select("id").eq("leader_user_id", user_id).eq("status", "active").limit(1).execute()
            )
            team_id = leader_result.data[0].get("id") if leader_result.data else None
    except Exception:
        team_id = None
    _CRM_TEAM_OF_USER_CACHE[user_id] = (now + _CRM_TEAM_OF_USER_CACHE_TTL_SECONDS, team_id)
    return team_id


_CRM_TEAMS_OF_USER_CACHE: dict[str, tuple[float, set[str]]] = {}


def get_crm_team_ids_for_user(user_id: str | None) -> set[str]:
    """TAP HOP tat ca CRM Team (bang crm_teams, KHONG phai `teams` cu) ma user thuoc: lam thanh vien
    (crm_team_members) HOAC la leader (crm_teams.leader_user_id, status active). User nhieu team -> union."""
    if not user_id:
        return set()
    now = time.monotonic()
    cached = _CRM_TEAMS_OF_USER_CACHE.get(user_id)
    if cached and cached[0] > now:
        return cached[1]
    try:
        supabase = get_supabase_client()
        mem = execute_supabase_query(
            lambda: supabase.table("crm_team_members").select("crm_team_id").eq("user_id", user_id).execute()
        )
        lead = execute_supabase_query(
            lambda: supabase.table("crm_teams").select("id").eq("leader_user_id", user_id).eq("status", "active").execute()
        )
        team_ids = {r["crm_team_id"] for r in (mem.data or []) if r.get("crm_team_id")} | {r["id"] for r in (lead.data or []) if r.get("id")}
    except Exception:
        team_ids = set()
    _CRM_TEAMS_OF_USER_CACHE[user_id] = (now + _CRM_TEAM_OF_USER_CACHE_TTL_SECONDS, team_ids)
    return team_ids


def get_crm_team_member_ids(crm_team_id: str | None) -> set[str]:
    if not crm_team_id:
        return set()
    now = time.monotonic()
    cached = _CRM_TEAM_MEMBERS_CACHE.get(crm_team_id)
    if cached and cached[0] > now:
        return cached[1]
    try:
        supabase = get_supabase_client()
        result = execute_supabase_query(
            lambda: supabase.table("crm_team_members").select("user_id").eq("crm_team_id", crm_team_id).execute()
        )
        member_ids = {row["user_id"] for row in (result.data or []) if row.get("user_id")}
        team_result = execute_supabase_query(
            lambda: supabase.table("crm_teams").select("leader_user_id").eq("id", crm_team_id).limit(1).execute()
        )
        leader_id = team_result.data[0].get("leader_user_id") if team_result.data else None
        if leader_id:
            member_ids.add(leader_id)
    except Exception:
        member_ids = set()
    _CRM_TEAM_MEMBERS_CACHE[crm_team_id] = (now + _CRM_TEAM_MEMBERS_CACHE_TTL_SECONDS, member_ids)
    return member_ids


def get_effective_permissions(user: dict[str, Any] | None) -> dict[str, Any]:
    """Resolve quyen hieu luc cua 1 user tu Nhom quyen (+ override rieng, neu
    co). Tra ve `{"modules": None, "scope": None, "group": None}` (KHONG co
    Nhom quyen nao duoc gan - fallback nguyen xi hanh vi cu o cac ham can_*/
    has_full_crm_access phia tren) neu `user.permission_group_id` rong hoac
    khong tim thay nhom tuong ung."""
    empty = {"modules": None, "scope": None, "group": None}
    if not user:
        return empty
    group_id = user.get("permission_group_id")
    if not group_id:
        return empty
    group = _get_permission_group_cached(group_id)
    if not group:
        return empty

    if user.get("permission_override"):
        modules = set(user.get("permission_overrides") or [])
    else:
        modules = set(group.get("modules") or [])
    scope = user.get("data_scope") or group.get("default_scope") or "system"
    return {"modules": modules, "scope": scope, "group": group}


def has_module_access(user: dict[str, Any] | None, module: str) -> bool:
    """True neu user duoc VAO module nay (Lead/Customer/Deal/Quote/Product/
    Report/Account/Setting). User CHUA duoc gan Nhom quyen (opt-in) luon True
    - khong chan nav/API cua ai chua duoc admin dong cham toi qua man hinh
    moi."""
    eff = get_effective_permissions(user)
    if eff["modules"] is None:
        return True
    return module in eff["modules"]


def can_access_by_scope(user: dict[str, Any] | None, *owner_ids: Any, team_id: Any = None) -> bool:
    """User bi gioi han scope (team/personal/deal_assigned) co duoc cham vao ban ghi nay khong: TRUE neu 1 trong cac
    `owner_ids` (nguoi phu trach/tao ban ghi hoac cua deal cha) nam trong tap user cua scope, HOAC `team_id` (CRM Team,
    crm_leads.team_id - KHONG phai `teams` cu cua customer_leads/projects) la 1 trong cac CRM Team cua user.
    User khong bi gioi han scope (admin/leader/Nhom quyen system-workspace/chua gan Nhom quyen) -> luon False o day
    (noi goi da xu ly bang has_full_crm_access) de ham nay chi la duong cap quyen THEM theo team."""
    scope_ids = get_scope_visible_user_ids(user)
    if scope_ids is None:
        return False
    for oid in owner_ids:
        if oid and str(oid) in scope_ids:
            return True
    if team_id and get_effective_permissions(user).get("scope") == "team":
        return str(team_id) in get_crm_team_ids_for_user(str((user or {}).get("id") or ""))
    return False


def filter_rows_by_scope(user: dict[str, Any] | None, rows: list[dict[str, Any]], owner_keys: tuple[str, ...], deal_key: str = "dealId") -> list[dict[str, Any]]:
    """Loc 1 danh sach ban ghi (bao gia/hop dong...) theo scope cua user: giu dong khi 1 trong `owner_keys` (nguoi tao/
    phu trach) HOAC nguoi phu trach deal cha (sdr_id/leaded_by cua customer_leads) nam trong tap scope.
    scope None (khong gioi han) -> tra nguyen danh sach."""
    scope_ids = get_scope_visible_user_ids(user)
    if scope_ids is None:
        return rows
    deal_ids = list({str(r.get(deal_key)) for r in rows if r.get(deal_key)})
    deal_owner: dict[str, set[str]] = {}
    if deal_ids:
        try:
            supabase = get_supabase_client()
            res = execute_supabase_query(
                lambda: supabase.table("customer_leads").select("id, sdr_id, leaded_by").in_("id", deal_ids).eq("instance", settings.crm_instance).execute()
            )
            for d in res.data or []:
                deal_owner[str(d["id"])] = {str(x) for x in (d.get("sdr_id"), d.get("leaded_by")) if x}
        except Exception:
            deal_owner = {}
    kept = []
    for r in rows:
        if any(r.get(k) and str(r[k]) in scope_ids for k in owner_keys):
            kept.append(r)
        elif r.get(deal_key) and (deal_owner.get(str(r[deal_key]), set()) & scope_ids):
            kept.append(r)
    return kept


def get_scope_visible_user_ids(user: dict[str, Any] | None) -> set[str] | None:
    """None = KHONG gioi han them theo Nhom quyen (giu nguyen logic
    has_full_crm_access/_visible_lead_ids/_customer_ids_visible_to/Pipeline
    universal nhu hien tai) - ap dung cho user chua gan Nhom quyen, HOAC scope
    hieu luc la 'system'/'workspace' ('workspace' chua co du lieu workspace
    rieng de loc them o app goc mot-instance - xem gioi han da neu trong
    plan). Tra ve 1 set user_id (app_users.id) neu scope='personal'/
    'deal_assigned' (chi minh - Lead/Customer/Deal khong co khai niem "duoc
    gan" nao khac sdr_id/leaded_by/owner_id, nen 2 scope nay dong nhat cho 3
    module do) hoac 'team' (ca Team CRM) - noi goi PHAI giao (intersect)
    thanh phan sdr_id/leaded_by/owner_id hien co voi set nay, KHONG thay the
    hoan toan logic loc cu."""
    eff = get_effective_permissions(user)
    scope = eff["scope"]
    if scope is None or scope in ("system", "workspace"):
        return None
    uid = str((user or {}).get("id") or "")
    if scope in ("personal", "deal_assigned"):
        return {uid} if uid else set()
    if scope == "team":
        team_ids = get_crm_team_ids_for_user(uid)
        if not team_ids:
            # Chua duoc gan Team CRM nao - an toan hon la chi thay cua minh,
            # khong phai rong hoan toan (tranh 1 man hinh trang khong ro ly do).
            return {uid} if uid else set()
        members: set[str] = set()
        for team_id in team_ids:  # nhieu team -> UNION
            members |= get_crm_team_member_ids(team_id)
        return members or ({uid} if uid else set())
    return None
