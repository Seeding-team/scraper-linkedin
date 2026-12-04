"""Quote Forms + Quotes schemas — real báo giá module gắn với customer_leads (CRM deal)."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, Field, field_validator


class PaymentPlanRowInput(BaseModel):
    id: str
    phase: str = ""
    percent: float = Field(default=0, ge=0, le=100, allow_inf_nan=False)
    condition: str = ""
    note: str = ""


def normalize_quote_data(data):
    """Keep quote snapshot fields; payment amounts are derived, never persisted."""
    if data is None or "paymentPlan" not in data:
        return data
    if not isinstance(data["paymentPlan"], list):
        raise ValueError("paymentPlan must be a list")
    return {**data, "paymentPlan": [PaymentPlanRowInput.model_validate(row).model_dump()
                                  for row in data["paymentPlan"]]}


def optional_uuid_or_none(value):
    """Normalize optional UUID fields before they reach PostgREST/Postgres.

    Browser selects often send "" for "not selected"; Postgres UUID columns do
    not accept empty strings. Keep real UUID strings unchanged, but consistently
    turn empty/blank strings into None across quote create/update/assignment
    payloads.
    """
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    return value


class QuoteFormCreateRequest(BaseModel):
    name: str
    description: Optional[str] = None
    status: str = "active"
    layout_type: str = "cloudgate_standard_quote"
    schema_version: int = 1
    schema_json: dict[str, Any]
    issuer_company_id: Optional[str] = None

    _normalize_optional_uuid = field_validator("issuer_company_id", mode="before")(optional_uuid_or_none)


class QuoteFormUpdateRequest(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    status: Optional[str] = None
    layout_type: Optional[str] = None
    schema_version: Optional[int] = None
    schema_json: Optional[dict[str, Any]] = None
    issuer_company_id: Optional[str] = None

    _normalize_optional_uuid = field_validator("issuer_company_id", mode="before")(optional_uuid_or_none)


class IssuerCompanyCreateRequest(BaseModel):
    code: str
    legal_name: str
    brand_name: Optional[str] = None
    address: Optional[str] = None
    contact_name: Optional[str] = None
    position_category_id: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    website: Optional[str] = None
    tax_code: Optional[str] = None
    logo_url: Optional[str] = None
    default_quote_form_id: Optional[str] = None
    status: str = "active"
    sort_order: int = 0
    # (I) "Điều khoản thanh toán" mac dinh cua don vi phat hanh - SNAPSHOT 1 lan
    # vao custom block 'payment_terms' cua bao gia luc tao (xem
    # apply_issuer_payment_terms_snapshot trong supabase_quote_service.py),
    # KHONG doc song - sua o day chi anh huong bao gia MOI tao sau do.
    payment_terms: Optional[str] = None

    _normalize_optional_uuid = field_validator("default_quote_form_id", mode="before")(optional_uuid_or_none)


class IssuerCompanyUpdateRequest(BaseModel):
    code: Optional[str] = None
    legal_name: Optional[str] = None
    brand_name: Optional[str] = None
    address: Optional[str] = None
    contact_name: Optional[str] = None
    position_category_id: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    website: Optional[str] = None
    tax_code: Optional[str] = None
    logo_url: Optional[str] = None
    default_quote_form_id: Optional[str] = None
    status: Optional[str] = None
    sort_order: Optional[int] = None
    payment_terms: Optional[str] = None

    _normalize_optional_uuid = field_validator("default_quote_form_id", mode="before")(optional_uuid_or_none)


class QuoteItemInput(BaseModel):
    # BUG THAT DA GAP (Muc cha/Section mat rowType sau save): truoc day model
    # nay KHONG co field row_type - FE (SeedingQuoteRepository.toQuoteItemPayload)
    # LUON gui dung `row_type: 'section'|'item'` trong JSON, nhung Pydantic
    # AM THAM bo qua key la (extra field khong khai bao) khi parse request,
    # nen moi lan luu (PUT /quotes/{id} hoac POST /quotes) deu xoa mat
    # row_type truoc khi toi RPC quote_update/create_quote - RPC (migration
    # 104) doc `v_item->>'row_type'` ra NULL, mac dinh coi la 'item' thuong.
    # Them field nay de model_dump() giu dung gia tri FE da gui.
    row_type: Optional[str] = None
    description: str = ""
    service_description: Optional[str] = None
    warranty_scope: Optional[str] = None
    @field_validator("warranty_scope")
    @classmethod
    def normalize_warranty_scope(cls, value):
        return value.strip() or None if value is not None else None

    unit: Optional[str] = None
    quantity: float = 0
    unit_price: Optional[float] = Field(default=None, ge=0)
    discount_percent: float = Field(default=0, ge=0, le=100)
    discount_amount: Optional[float] = Field(default=None, ge=0)
    vat_rate: float = Field(default=0, ge=0, le=100)
    # VAT literal tu Excel Import (xem allow_vat_amount_override trong
    # supabase_quote_service.py) - CANH BAO: neu khong khai bao o day, Pydantic
    # se AM THAM bo field nay (y het bug row_type/price_book_item_id/billing_cycle
    # da ghi o tren) - FE co gui dung (SeedingQuoteRepository.ts toQuoteItemPayload)
    # nhung se bi xoa truoc khi toi create_quote/update_quote, lam mat gia tri VAT
    # goc tu Excel va quay lai tinh theo % moi lan Luu.
    vat_amount: Optional[float] = Field(default=None, ge=0)
    children: list["QuoteItemInput"] = Field(default_factory=list)
    # Danh mục dịch vụ: truy vết + snapshot USD/VND/tỷ giá tại thời điểm chọn dịch vụ.
    # Đông cứng ngay khi tạo/sửa báo giá - sửa catalog sau này không ảnh hưởng số liệu cũ.
    catalog_item_id: Optional[str] = None
    bundle_snapshot: Optional[list[dict[str, Any]] | dict[str, Any]] = None
    list_price_usd: Optional[float] = None
    unit_price_usd: Optional[float] = None
    exchange_rate: Optional[float] = None
    unit_price_vnd: Optional[float] = None
    # Gia von/markup noi bo (migration 086) - None = chua nhap (bao gia cu
    # hoac chua ai dien), KHONG bia du lieu. RPC tu ep markup_percent=NULL neu
    # cost_price rong (xem quote_update, migration 086).
    cost_price: Optional[float] = Field(default=None, ge=0)
    markup_percent: Optional[float] = None
    # true = hang muc nay khong co gia von de nhap (vd phi ho tro, dich vu
    # thu ho) - cho phep bo qua yeu cau "bat buoc gia von" khi ban giao sang
    # xu ly gia (migration 090), KHAC voi cost_price=None mac dinh (= "chua
    # nhap", VAN bi chan ban giao).
    cost_not_applicable: bool = False
    # BUG THAT DA GAP (phat hien khi test snapshot USD Bang gia VPS Zone,
    # migration 106): 3 field nay da co san tren DB (quote_items) va da duoc
    # FE gui dung trong toQuoteItemPayload() (SeedingQuoteRepository.ts) tu
    # luong tao moi (POST /quotes), nhung model nay (dung CHUNG cho ca POST
    # LAN PUT/update) chua khai bao - Pydantic AM THAM bo qua (extra field
    # khong khai bao) moi lan sua bao gia qua Quote Workspace (PUT), khien
    # MOI hang muc them tu "Bảng giá VPS Zone" mat het lien ket toi
    # price_book_items goc lan toan bo snapshot audit-trail (costMode/
    # unitPriceUsd/exchangeRate/costUsd/customerPriceUsd...) ngay khi Luu -
    # giong het bug row_type da sua o tren.
    price_book_item_id: Optional[str] = None
    price_book_version_id: Optional[str] = None
    price_book_snapshot: Optional[dict[str, Any]] = None
    cost_override_reason: Optional[str] = None
    cost_override_by: Optional[str] = None
    cost_override_at: Optional[str] = None
    cost_price_original: Optional[float] = Field(default=None, ge=0)
    # Gia von GOC bang VND (migration 169) - chi gui o bao gia USD de doi lai VND
    # khong troi do lam tron. Gia ban goc VND dung lai unit_price_vnd co san.
    cost_price_vnd: Optional[float] = Field(default=None, ge=0)
    # Chu ky "tra thang/tra nam" (migration 189) - dung chung moi nhom san
    # pham co ca 2 gia tu danh muc (vd Markee Chat MCHAT-AGENT). CANH BAO: neu
    # khong khai bao o day, Pydantic se AM THAM bo field nay (y het bug
    # row_type/price_book_item_id da ghi o tren) - moi lan Luu bao gia se mat
    # sach du lieu Chu ky da chon, ca 2 ham quote.py/supabase_quote_service.py
    # vua them cung vo tac dung.
    billing_cycle: Optional[str] = None
    billing_term_months: Optional[float] = Field(default=None, ge=1)
    catalog_monthly_price_vnd: Optional[float] = Field(default=None, ge=0)
    catalog_annual_commit_monthly_price_vnd: Optional[float] = Field(default=None, ge=0)

    _normalize_optional_uuid = field_validator(
        "catalog_item_id",
        "price_book_item_id",
        "price_book_version_id",
        "cost_override_by",
        mode="before",
    )(optional_uuid_or_none)


class QuoteCreateRequest(BaseModel):
    deal_id: Optional[str] = None
    quote_form_id: str
    issuer_company_id: Optional[str] = None
    data: dict[str, Any] = {}
    items: list[QuoteItemInput] = []
    # Du an + SLA that (migration 097) - ca 2 deu tuy chon luc tao.
    project_id: Optional[str] = None
    sla_due_at: Optional[str] = None
    # "Loai bao gia" (migration 112) - multi-select code cua
    # category_type='crm_quote_type', chon duoc tu Buoc 1 luc tao.
    quote_type_codes: Optional[list[str]] = None
    # Tien te cap Quote (migration 169): 'VND' (mac dinh) | 'USD'. exchange_rate = so
    # VND cho 1 USD, bat buoc/duoc dong bang khi currency khac VND (neu bo trong dung
    # ty gia he thong - xem quote_exchange_rate_service).
    currency: Optional[str] = None
    exchange_rate: Optional[float] = Field(default=None, gt=0)
    # "Gia da gom VAT" (migration 204): 'exclusive' (mac dinh, HANH VI CU) |
    # 'inclusive'. Khong gui = 'exclusive'.
    price_mode: Optional[str] = None

    _normalize_data = field_validator("data")(normalize_quote_data)
    _normalize_optional_uuid = field_validator(
        "deal_id",
        "issuer_company_id",
        "project_id",
        mode="before",
    )(optional_uuid_or_none)

    @field_validator("price_mode")
    @classmethod
    def _validate_price_mode(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and value not in ("exclusive", "inclusive"):
            raise ValueError("price_mode phải là 'exclusive' hoặc 'inclusive'.")
        return value


class QuoteUpdateRequest(BaseModel):
    """status/public_token/public_enabled KHÔNG còn client-settable qua đây -
    chỉ đổi được qua endpoint /approve (xem quote.py) sau khi qua kiểm tra
    quyền duyệt riêng."""

    data: Optional[dict[str, Any]] = None
    items: Optional[list[QuoteItemInput]] = None
    issuer_company_id: Optional[str] = None
    # "Mẫu ăn theo Đơn vị phát hành" (feedback 2026-09-24) - CHI dung de DOI
    # sang 1 mau khac (gia tri that su, khong co y nghia "bo gan" nhu project_id/
    # sla_due_at), nen KHONG can model_fields_set o router - exclude_none=True
    # mac dinh (payload.model_dump()) la du: khong gui/gui null = khong doi.
    quote_form_id: Optional[str] = None
    project_id: Optional[str] = None
    sla_due_at: Optional[str] = None
    # Giam gia tong cap quote (migration 106, muc 6.9) - None co y nghia THAT
    # su ("khong ap dung giam gia", khac voi "khong gui gi"), nen phai dung
    # model_fields_set o router (giong het project_id/sla_due_at) de phan
    # biet 2 truong hop nay.
    overall_discount_percent: Optional[float] = None
    # "Loai bao gia" (migration 112) - multi-select, cung dung model_fields_set
    # o router (list rong [] la gia tri that su hop le "bo chon het", khac
    # "khong gui gi").
    quote_type_codes: Optional[list[str]] = None
    # Doi tien te cua bao gia DRAFT: phai gui kem toan bo `items` da quy doi.
    currency: Optional[str] = None
    exchange_rate: Optional[float] = Field(default=None, gt=0)
    # "Gia da gom VAT" (migration 204) - KHONG can gui kem items (khong
    # rescale unitPrice gi ca, chi doi cach dien giai - khac han currency).
    price_mode: Optional[str] = None

    _normalize_data = field_validator("data")(normalize_quote_data)
    _normalize_optional_uuid = field_validator(
        "issuer_company_id",
        "quote_form_id",
        "project_id",
        mode="before",
    )(optional_uuid_or_none)

    @field_validator("price_mode")
    @classmethod
    def _validate_price_mode(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and value not in ("exclusive", "inclusive"):
            raise ValueError("price_mode phải là 'exclusive' hoặc 'inclusive'.")
        return value


class QuoteStageUpdateRequest(BaseModel):
    """Phase 2 workspace - chuyen buoc xu ly noi bo (chi tien, xem
    quote_set_processing_stage RPC, migration 085)."""

    stage: str


class QuoteOwnersUpdateRequest(BaseModel):
    """Gan nguoi phu trach ky thuat/bao gia - field khong duoc gui (None +
    khong nam trong model_fields_set) nghia la "khong doi", con gui null that
    su nghia la "bo gan" (xem router: dung model_fields_set de phan biet)."""

    technical_owner_id: Optional[str] = None
    quote_owner_id: Optional[str] = None

    _normalize_optional_uuid = field_validator(
        "technical_owner_id",
        "quote_owner_id",
        mode="before",
    )(optional_uuid_or_none)


class QuoteVersionReasonRequest(BaseModel):
    reason: str


class QuoteCancelRequest(BaseModel):
    reason: str


class QuoteSoftDeleteRequest(BaseModel):
    reason: Optional[str] = None


class QuotePublicAccessRestrictionUpdateRequest(BaseModel):
    """"Giới hạn xem link báo giá bằng Email hoặc Số điện thoại" (migration
    118, thay the QuotePublicEmailGateUpdateRequest cu chi ho tro email).
    `mode`: 'none' | 'email' | 'phone' - CHI 1 che do co hieu luc, tranh bug
    "tat gioi han nhung van hoi Email" do truoc day dung 1 boolean rieng
    song song voi danh sach email."""

    mode: str
    allowed_emails: list[str] = []
    allowed_phones: list[str] = []


class QuotePrintLayoutPrefsUpdateRequest(BaseModel):
    """Nut "Lưu" o toolbar in (huong giay + do rong cot da keo tay) tren
    QuoteDetailPage - trang NOI BO da dang nhap (KHONG phai trang public
    khong xac thuc /baogia/[token] - xem thao luan trong PublicQuotePage.tsx).
    Endpoint chi ghi DUNG 1 khoa `data.printLayoutPrefs`, khong dung RPC
    quote_update (RPC do recompute lai toan bo p_items/tong tien, thua va co
    rui ro cho thao tac chi luu 1 tuy chinh hien thi nay) - xem
    set_print_layout_prefs. `column_widths`: map { columnKey: widthPx }."""

    orientation: str
    column_widths: dict[str, float] = {}


class QuoteHardDeleteRequest(BaseModel):
    """Xac nhan hard-delete - client PHAI gui lai quote_number that (backend
    doi chieu voi ban ghi that truoc khi xoa, khong chi tin ID)."""

    quote_number: str
    reason: str
    request_id: Optional[str] = None


class QuoteRequestChangesRequest(BaseModel):
    target_stage: str
    reason: str


class QuoteApproveRequest(BaseModel):
    """Section 5 - Admin duyet ngoai le theo version. `exception_reason` CHI
    bat buoc (backend tu kiem tra, khong tin FE) khi evaluation ruleset gan
    nhat cua quote nay result != 'pass' (fail/insufficient_data/chua danh
    gia). Duyet binh thuong (rule pass, hoac chua cau hinh rule engine) thi
    field nay bo qua du co gui hay khong."""

    exception_reason: Optional[str] = None


class QuoteHandoffChecklistUpdateRequest(BaseModel):
    scope_confirmed: bool = False
    scope_note: Optional[str] = None
    cost_confirmed: bool = False
    cost_note: Optional[str] = None
    timeline_confirmed: bool = False
    timeline_note: Optional[str] = None
    assumption_confirmed: bool = False
    assumption_note: Optional[str] = None
    handoff_note: Optional[str] = None
