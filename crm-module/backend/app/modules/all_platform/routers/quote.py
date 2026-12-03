"""Quote Forms + Quotes endpoints — real báo giá gắn với customer_leads (CRM deal).

CRUD nội bộ dùng auth hiện có (get_current_user). Endpoint public (form/quote qua
token) không yêu cầu auth — dùng cho trang public không đăng nhập.
"""

from __future__ import annotations

import re
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.core.supabase_client import friendly_supabase_error_message
from app.modules.all_platform.auth_deps import get_current_user, is_web_intake_user
from app.modules.all_platform.schemas import (
    BaseResponse,
    QuoteCreateRequest,
    QuoteFormCreateRequest,
    QuoteFormUpdateRequest,
    QuoteUpdateRequest,
    QuoteStageUpdateRequest,
    QuoteOwnersUpdateRequest,
    QuoteVersionReasonRequest,
    QuoteHandoffChecklistUpdateRequest,
    QuoteCancelRequest,
    QuoteSoftDeleteRequest,
    QuoteHardDeleteRequest,
    QuoteRequestChangesRequest,
    QuoteApproveRequest,
    QuotePublicAccessRestrictionUpdateRequest,
    QuotePrintLayoutPrefsUpdateRequest,
    QuoteFormCatalogLinksSetRequest,
    IssuerCompanyCreateRequest,
    IssuerCompanyUpdateRequest,
)
from app.modules.all_platform.services import (
    QuoteNotFoundError,
    approve_quote,
    publish_quote,
    cancel_quote,
    revoke_public_quote,
    enable_public_quote,
    set_public_access_restriction,
    set_print_layout_prefs,
    PublicQuoteVerificationRequiredError,
    soft_delete_quote,
    restore_quote,
    hard_delete_quote,
    request_quote_changes,
    create_quote,
    create_quote_form,
    create_quote_version,
    delete_quote_form,
    duplicate_quote_form,
    get_public_quote,
    get_public_quote_form,
    get_quote,
    get_access_suggestions,
    refresh_excel_full_sheets,
    get_quote_form,
    list_quote_forms,
    list_quote_versions,
    list_quotes,
    list_quotes_by_phase,
    share_quote_form,
    update_and_approve_quote,
    update_quote,
    update_quote_form,
    get_quote_form_catalog_links,
    set_quote_form_catalog_links,
    get_service_catalog_options_for_form,
    list_issuer_companies,
    create_issuer_company,
    update_issuer_company,
    send_quote_to_telegram,
    get_quote_telegram_log,
    set_quote_processing_stage,
    assign_quote_owner,
    get_quote_handoff_checklist,
    save_quote_handoff_checklist,
    list_quote_activity_log,
    log_quote_version_reason,
)
from app.modules.all_platform.services.supabase_quote_service import apply_quote_field_permissions, flatten_quote_items
from app.modules.all_platform.services.crm_permission_service import (
    can_approve_quote,
    can_edit_quote,
    can_edit_technical_quote,
    can_edit_quote_cost,
    can_edit_quote_pricing,
    can_transition_quote_stage,
    can_manage_quote_email_settings,
    can_send_quote_email,
    can_manage_quote_approval_rules,
    can_manage_shared_master_data,
    has_module_access,
    filter_rows_by_scope,
    get_scope_visible_user_ids,
)
from app.modules.all_platform.services import quote_rule_evaluation_service
from app.modules.all_platform.services.customer_lead_service import get_customer_lead_by_id

quote_forms_router = APIRouter()
def _optional_current_user(request: Request, authorization: str | None = Header(default=None)) -> dict | None:
    """Router-level chi de GIOI HAN khoa Web Intake - KHONG duoc ep dang nhap cho moi endpoint (link bao gia cong khai /quotes/public/{token}
    cua khach + render PDF khong co phien dang nhap). Thieu/sai credential -> None; endpoint can xac thuc van tu Depends(get_current_user)."""
    try:
        return get_current_user(request, authorization)
    except HTTPException as exc:
        if exc.status_code == 401:
            return None
        raise


def _web_intake_quote_scope(request: Request, user: dict | None = Depends(_optional_current_user)) -> None:
    """Khoá Web Intake chỉ được đụng vào báo giá do CHÍNH user kỹ thuật đó tạo (kể cả đọc báo giá đã duyệt — vốn mọi user
    đăng nhập đều xem được). JWT người dùng thường không bị ảnh hưởng."""
    if user is None or not is_web_intake_user(user):
        return
    quote_id = request.path_params.get("quote_id")
    if not quote_id:
        return
    try:
        quote = get_quote(quote_id)
    except Exception:
        raise HTTPException(status_code=404, detail="Không tìm thấy báo giá.")
    if str(quote.get("createdById") or "") != str(user.get("id") or ""):
        raise HTTPException(status_code=403, detail="Forbidden")


quotes_router = APIRouter(dependencies=[Depends(_web_intake_quote_scope)])


def _require_master_data_manager(user: dict) -> None:
    if not can_manage_shared_master_data(user):
        raise HTTPException(status_code=403, detail="Forbidden: CRM master data manager role required")


# ── Quote Forms ────────────────────────────────────────────────────────────

@quote_forms_router.get("")
def quote_forms_list(status: str | None = Query(None), _user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=list_quote_forms(status))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.get("/public/{token}")
def quote_forms_get_public(token: str) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=get_public_quote_form(token))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))


@quote_forms_router.get("/{form_id}")
def quote_forms_get(form_id: str, _user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=get_quote_form(form_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.post("")
def quote_forms_create(payload: QuoteFormCreateRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        data = create_quote_form(payload.model_dump())
        return BaseResponse(success=True, message="Đã tạo mẫu báo giá", data=data)
    except HTTPException:
        raise
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.put("/{form_id}")
def quote_forms_update(form_id: str, payload: QuoteFormUpdateRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        dump = payload.model_dump(exclude_none=True)
        if "issuer_company_id" in payload.model_fields_set:
            dump["issuer_company_id"] = payload.issuer_company_id
        data = update_quote_form(form_id, dump)
        return BaseResponse(success=True, message="Đã lưu mẫu báo giá", data=data)
    except HTTPException:
        raise
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.delete("/{form_id}")
def quote_forms_delete(form_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        data = delete_quote_form(form_id)
        return BaseResponse(success=True, data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.post("/{form_id}/duplicate")
def quote_forms_duplicate(form_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        data = duplicate_quote_form(form_id)
        return BaseResponse(success=True, data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.post("/{form_id}/share")
def quote_forms_share(form_id: str, enabled: bool = True, user: dict = Depends(get_current_user)) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        data = share_quote_form(form_id, enabled)
        return BaseResponse(success=True, data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.get("/{form_id}/catalog-links")
def quote_forms_get_catalog_links(form_id: str, _user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=get_quote_form_catalog_links(form_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quote_forms_router.put("/{form_id}/catalog-links")
def quote_forms_set_catalog_links(
    form_id: str, payload: QuoteFormCatalogLinksSetRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    _require_master_data_manager(user)
    # Workspace isolation (task 2026-10-14): trước đây catalog_item_ids được
    # insert thẳng không tồn tại/ownership check — giờ mỗi id phải thuộc
    # workspace của deploy (403 nếu khác). Nằm NGOÀI try: HTTPException 403
    # không bị `except Exception` nuốt thành 200 success=False.
    from app.modules.all_platform.services import supabase_service_catalog_service as _catalog_service

    _catalog_service.ensure_catalog_items_in_scope(list(payload.catalog_item_ids))
    try:
        data = set_quote_form_catalog_links(form_id, payload.catalog_item_ids)
        return BaseResponse(success=True, message="Đã lưu danh mục dịch vụ áp dụng", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


# ── Quotes ─────────────────────────────────────────────────────────────────

@quotes_router.get("")
def quotes_list(deal_id: str | None = Query(None), user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        rows = list_quotes(deal_id)
        if is_web_intake_user(user):  # khoá Web Intake chỉ thấy báo giá do chính nó tạo
            rows = [q for q in rows if str(q.get("createdById") or "") == str(user.get("id") or "")]
        rows = filter_rows_by_scope(user, rows, ("createdById", "quoteOwnerId", "technicalOwnerId"))
        data = [apply_quote_field_permissions(quote, user) for quote in rows]
        return BaseResponse(success=True, data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/by-phase")
def quotes_list_by_phase(
    phase: str | None = Query(None),
    search: str | None = Query(None),
    customer_id: str | None = Query(None),
    project_id: str | None = Query(None),
    technical_owner_id: str | None = Query(None),
    quote_owner_id: str | None = Query(None),
    owner_id: str | None = Query(None),
    mine: bool = Query(False),
    team_id: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    sla: str | None = Query(None, description="'overdue' | 'due_soon' - Section 7 KPI SLA, loc TRUOC pagination"),
    quote_type: list[str] | None = Query(None, description="code cua crm_quote_type, co the truyen nhieu lan (OR); '__unclassified__' = chua gan Loai bao gia nao"),
    page: int = Query(1),
    page_size: int = Query(10),
    _user: dict = Depends(get_current_user),
) -> BaseResponse:
    """Danh sach Quote Center THAT: gom theo version_chain_id, loc theo
    phase (presale/sale_markup/admin_review/ready_to_send/sent) suy tu
    processing_stage/status/sent_at that. TOAN BO filter (customer/project/
    owner/team/mine/thoi gian/tim kiem/sla) ap dung o day TRUOC pagination -
    khong con filter tren du lieu 1 trang da tra ve."""
    if not has_module_access(_user, "Quote"):
        return BaseResponse(success=False, message="Forbidden: không có quyền truy cập module Quote")
    try:
        # "Nhom quyen" (migration 155, OPT-IN theo tung user): user da duoc
        # gan Nhom quyen VA scope hieu luc la 'personal'/'deal_assigned'/
        # 'team' se bi gioi han THEM theo dung tap user_id duoc phep xem
        # (`get_scope_visible_user_ids`, dung LAI cung ham voi Lead/Customer/
        # Deal) - ap dung DOC LAP voi filter `mine` client tu chon (khong the
        # bypass bang cach bo tick `mine`). None = user chua duoc gan Nhom
        # quyen nao, hoac scope 'system'/'workspace' - khong gioi han them.
        scope_user_ids = get_scope_visible_user_ids(_user)
        result = list_quotes_by_phase(
            phase=phase,
            search=search,
            customer_id=customer_id,
            project_id=project_id,
            technical_owner_id=technical_owner_id,
            quote_owner_id=quote_owner_id,
            owner_id=owner_id,
            mine_user_id=_user.get("id") if mine else None,
            scope_user_ids=scope_user_ids,
            team_id=team_id,
            date_from=date_from,
            date_to=date_to,
            sla=sla,
            quote_types=quote_type,
            page=page,
            page_size=page_size,
        )
        result["items"] = [apply_quote_field_permissions(quote, _user) for quote in result.get("items") or []]
        return BaseResponse(success=True, data=result)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/public/{token}")
def quotes_get_public(
    token: str, email: str | None = Query(None), phone: str | None = Query(None)
) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=get_public_quote(token, email, phone))
    except PublicQuoteVerificationRequiredError as e:
        # "Giới hạn xem link bằng Email hoặc Số điện thoại" (migration 118) -
        # message la sentinel rieng ("quote_public_email_required"/
        # "quote_public_phone_not_allowed"...) de FE phan biet duoc voi loi
        # thong thuong ("chua phat hanh"...) va hien dung man hinh xac minh
        # theo DUNG phuong thuc dang bat (`method`), khong bao gio hien ca 2.
        # `invalid` cho FE biet co phai la lan dau (chua nhap) hay da nhap
        # sai/khong duoc phep, de hien thong bao phu hop.
        return BaseResponse(
            success=False,
            message=str(e),
            data={"requiresVerification": True, "method": e.method, "invalid": e.invalid},
        )
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))


@quotes_router.put("/{quote_id}/public-access-restriction")
def quotes_update_public_access_restriction(
    quote_id: str, payload: QuotePublicAccessRestrictionUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Doi che do gioi han xem link cong khai cua 1 quote: 'none'/'email'/
    'phone' (migration 118) - dung cung quyen voi cac thao tac link khac
    (Khoá/Mở lại link) tren chinh quote nay."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền sửa cấu hình link báo giá này")
        data = set_public_access_restriction(
            quote_id, user.get("id"), payload.mode, payload.allowed_emails, payload.allowed_phones
        )
        return BaseResponse(success=True, message="Đã lưu cấu hình giới hạn xem link", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.put("/{quote_id}/print-layout-prefs")
def quotes_update_print_layout_prefs(
    quote_id: str, payload: QuotePrintLayoutPrefsUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Nut "Lưu" o toolbar in (huong giay doc/ngang + do rong cot da keo tay)
    tren QuoteDetailPage - trang NOI BO da dang nhap (KHONG phai trang public
    khong xac thuc /baogia/[token] - xem thao luan trong PublicQuotePage.tsx
    ve ly do KHONG dat nut Luu o do). Dung cung quyen voi cac thao tac sua
    bao gia khac (can_edit_quote) - endpoint nay CHI ghi dung 1 khoa
    `data.printLayoutPrefs` (xem set_print_layout_prefs), KHONG the dung de
    sua gia/khach hang/hang muc/duyet du payload co gui them field nao khac
    (QuotePrintLayoutPrefsUpdateRequest chi khai bao dung 2 field)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền sửa báo giá này")
        data = set_print_layout_prefs(quote_id, user.get("id"), payload.orientation, payload.column_widths)
        return BaseResponse(success=True, message="Đã lưu tùy chỉnh in", data=apply_quote_field_permissions(data, user))
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/edit-permission")
def quotes_get_edit_permission(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Chi doc quyen SUA bao gia nay cho nguoi dang dang nhap - dung boi trang
    cong khai /baogia/{token} (PublicQuotePage.tsx) de QUYET DINH CO HIEN nut
    "Luu" tuy chinh in hay khong (vd Sale mo lai chinh link cua minh de chinh
    huong giay/do rong cot truoc khi gui khach). Endpoint nay CHI la lop
    hien-thi (client dung de an/hien nut) - quyen THAT SU van duoc chinh
    PUT /{quote_id}/print-layout-prefs tu kiem tra lai bang can_edit_quote,
    khong tin ket qua GET nay. 401 neu khong co session hop le (get_current_user)
    - dung y het hanh vi "khach vang lai khong thay nut" mac dinh."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        return BaseResponse(success=True, data={"canEdit": can_edit_quote(user, quote, lead)})
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/service-catalog-options")
def quotes_service_catalog_options(form_id: str = Query(..., alias="formId"), _user: dict = Depends(get_current_user)) -> BaseResponse:
    """Danh sách gói (bundle) + dịch vụ thành phần (component) khả dụng cho 1 mẫu
    báo giá, dùng dựng dropdown khi điền báo giá. Phải đăng ký TRƯỚC /{quote_id}
    để không bị FastAPI khớp nhầm "service-catalog-options" thành quote_id."""
    try:
        return BaseResponse(success=True, data=get_service_catalog_options_for_form(form_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


class ExchangeRateSaveRequest(BaseModel):
    rate: float
    note: Optional[str] = None


@quotes_router.get("/exchange-rate")
def quotes_exchange_rate_get(_user: dict = Depends(get_current_user)) -> BaseResponse:
    """Ty gia USD->VND he thong cho luong bao gia (rate=None neu chua cau hinh).
    Dang ky TRUOC /{quote_id} de khong bi khop nham."""
    try:
        from app.modules.all_platform.services import quote_exchange_rate_service
        return BaseResponse(success=True, data=quote_exchange_rate_service.get_usd_vnd_rate())
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/exchange-rate/refresh")
def quotes_exchange_rate_refresh(user: dict = Depends(get_current_user)) -> BaseResponse:
    """Nut "Cap nhat ty gia": lay NGAY tu nguon uy tin (tygiausd.org - USD thi truong tu do ban ra, du phong ExchangeRate-API), ghi de
    ca override thu cong (quay lai che do tu dong). Nguon loi → GIU rate gan nhat va tra kem `error`
    (FE cho nhap tay). Khong dong toi bao gia da tao (snapshot da chot)."""
    _require_master_data_manager(user)
    try:
        from app.modules.all_platform.services import quote_exchange_rate_service
        data = quote_exchange_rate_service.refresh_usd_vnd_rate(user.get("id"), force=True)
        message = "Đã cập nhật tỷ giá" if data.get("refreshed") else (data.get("error") or "Chưa cập nhật được tỷ giá")
        return BaseResponse(success=True, message=message, data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.put("/exchange-rate")
def quotes_exchange_rate_put(payload: ExchangeRateSaveRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Dat ty gia he thong - chi anh huong bao gia TAO/CHUYEN SANG USD ve sau, khong
    doi snapshot cua bao gia da co."""
    _require_master_data_manager(user)
    try:
        from app.modules.all_platform.services import quote_exchange_rate_service
        data = quote_exchange_rate_service.set_usd_vnd_rate(payload.rate, user.get("id"), payload.note)
        return BaseResponse(success=True, message="Đã cập nhật tỷ giá", data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/issuer-companies")
def quotes_issuer_companies(
    include_inactive: bool = Query(False), _user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Danh sách công ty phát hành báo giá (bên bán) dùng ở Bước 1 wizard tạo báo
    giá (mặc định chỉ active) và trang quản trị danh mục (include_inactive=true).
    Phải đăng ký TRƯỚC /{quote_id} để không bị FastAPI khớp nhầm thành quote_id."""
    try:
        return BaseResponse(success=True, data=list_issuer_companies(include_inactive))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/issuer-companies")
def quotes_issuer_companies_create(
    payload: IssuerCompanyCreateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        data = create_issuer_company(payload.model_dump())
        return BaseResponse(success=True, message="Đã tạo công ty phát hành", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


# ── Import Báo Giá Excel (2026-12-03) - path tinh, dang ky TRUOC /{quote_id}. ──


@quotes_router.post("/import-excel/parse")
async def quotes_import_excel_parse(
    file: UploadFile = File(...),
    customer_id: Optional[str] = Form(None),
    _user: dict = Depends(get_current_user),
) -> BaseResponse:
    """Buoc 1-2 cua wizard Import Excel: nhan file .xlsx, parse cau truc
    (sheet IN/TONG HOP/EU + sheet gui khach tu dong nhan dien), upload file
    goc + logo (neu co) len Storage, tra warning (KHONG tu sua so lieu)."""
    import hashlib

    from app.modules.all_platform.services.crm_attachment_service import upload_attachment
    from app.modules.all_platform.services.quote_excel_import_service import (
        QuoteExcelImportError,
        parse_quote_excel,
    )

    try:
        content = await file.read()
        if not content:
            return BaseResponse(success=False, message="File rỗng")
        file_hash = hashlib.sha256(content).hexdigest()

        try:
            result = parse_quote_excel(content, file.filename or "import.xlsx")
        except QuoteExcelImportError as e:
            return BaseResponse(success=False, message=str(e))

        file_url, upload_err = upload_attachment(
            prefix="quote-excel-import",
            customer_id=customer_id,
            filename=file.filename or "import.xlsx",
            content=content,
            content_type=file.content_type,
        )
        if upload_err:
            result["warnings"].append({"sheet": None, "row": None, "message": f"Không lưu được file gốc: {upload_err}", "level": "warning"})

        duplicate_of = None
        if customer_id:
            duplicate_of = _find_duplicate_excel_import(customer_id, file_hash)

        for cs in result["customerSheets"]:
            logo = cs.pop("_logo", None)
            cs["logoUrl"] = None
            if logo:
                safe_sheet = re.sub(r"[^A-Za-z0-9_-]+", "_", cs["sheet"])
                logo_url, logo_err = upload_attachment(
                    prefix="quote-excel-logo",
                    customer_id=customer_id,
                    filename=f"{safe_sheet}__{logo['filename']}",
                    content=logo["bytes"],
                    content_type=logo["mime"],
                )
                cs["logoUrl"] = logo_url
                if logo_err:
                    result["warnings"].append({"sheet": cs["sheet"], "row": None, "message": f"Không lưu được logo: {logo_err}", "level": "warning"})

        return BaseResponse(
            success=True,
            data={
                **result,
                "fileUrl": file_url,
                "fileHash": file_hash,
                "fileName": file.filename,
                "duplicateOf": duplicate_of,
            },
        )
    except HTTPException:
        raise
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/import-excel/cleanup")
async def quotes_import_excel_cleanup(
    body: dict,
    _user: dict = Depends(get_current_user),
) -> BaseResponse:
    """Don file Storage phat sinh khi wizard Import Excel bi huy giua chung
    (file goc + logo da upload o buoc parse nhung khong tao bao gia nao
    dung toi). FE goi khi user bam Huy sau buoc 1-2 (2026-12-03)."""
    from app.modules.all_platform.services.crm_attachment_service import delete_attachment

    urls = [u for u in (body.get("urls") or []) if isinstance(u, str) and u]
    errors = []
    for u in urls:
        err = delete_attachment(u)
        if err:
            errors.append({"url": u, "error": err})
    return BaseResponse(success=True, data={"deleted": len(urls) - len(errors), "errors": errors})


def _find_duplicate_excel_import(customer_id: str, file_hash: str) -> Optional[dict]:
    """Tim bao gia da import cung file (cung hash) cho customer nay -
    canh bao trong wizard, KHONG chan import (user van co the tiep tuc)."""
    try:
        from app.core.supabase_client import get_supabase_client

        db = get_supabase_client()
        deal_rows = (
            db.table("customer_leads")
            .select("id")
            .eq("customer_id", customer_id)
            .execute()
            .data
            or []
        )
        deal_ids = [d["id"] for d in deal_rows]
        if not deal_ids:
            return None
        rows = (
            db.table("quotes")
            .select("id, data, created_at")
            .in_("deal_id", deal_ids)
            .is_("deleted_at", "null")
            .execute()
            .data
            or []
        )
        for row in rows:
            row_data = row.get("data") or {}
            excel_import = row_data.get("excelImport") or {}
            if excel_import.get("fileHash") == file_hash:
                return {
                    "quoteId": row["id"],
                    "title": row_data.get("quoteTitle"),
                    "createdAt": row.get("created_at"),
                }
        return None
    except Exception:
        return None


# ── Copy báo giá cross-workspace (2026-10-03, Phase 1 — xem
# cross_workspace_quote_service.py cho toàn bộ ngữ cảnh/quy tắc). 4 route này
# đều có path tĩnh ("cross-workspace/...") - phải đăng ký TRƯỚC /{quote_id}
# để không bị FastAPI khớp nhầm, theo đúng convention đã có ở trên. ──

from pydantic import BaseModel as _CrossWorkspaceBaseModel  # noqa: E402
from app.modules.all_platform.services import cross_workspace_quote_service  # noqa: E402


class CrossWorkspaceCreateCustomerRequest(_CrossWorkspaceBaseModel):
    targetInstance: str
    customer_name: str
    company_name: str | None = None
    phone: str | None = None
    email: str | None = None
    tax_code: str | None = None


class CrossWorkspaceCopyRequest(_CrossWorkspaceBaseModel):
    targetInstance: str
    targetCustomerId: str
    # Bat buoc (bo "Khong lien ket" - yeu cau mo rong 2026-10-03: bao gia phai
    # di kem DAY DU business context, khong chi Customer).
    targetDealId: str
    targetContactId: str | None = None


@quotes_router.get("/cross-workspace/customers")
def quotes_cross_workspace_search_customers(
    target_instance: str = Query(...),
    search: str = Query(""),
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.search_target_customers(user, target_instance, search)
        return BaseResponse(success=True, data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.post("/cross-workspace/customers")
def quotes_cross_workspace_create_customer(
    payload: CrossWorkspaceCreateCustomerRequest,
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.create_target_customer(
            user, payload.targetInstance, payload.model_dump(exclude={"targetInstance"})
        )
        return BaseResponse(success=True, message="Đã tạo khách hàng ở workspace đích", data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/cross-workspace/projects")
def quotes_cross_workspace_list_projects(
    target_instance: str = Query(...),
    target_customer_id: str = Query(...),
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.list_target_projects_for_customer(user, target_instance, target_customer_id)
        return BaseResponse(success=True, data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/cross-workspace/deals")
def quotes_cross_workspace_list_deals(
    target_instance: str = Query(...),
    target_customer_id: str = Query(...),
    target_project_id: str | None = Query(None),
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.list_target_deals_for_customer(
            user, target_instance, target_customer_id, target_project_id
        )
        return BaseResponse(success=True, data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


class CreateCrossWorkspaceDealRequest(BaseModel):
    targetInstance: str | None = None
    targetCustomerId: str
    targetProjectId: str | None = None
    dealName: str | None = None
    dealStage: str | None = None


@quotes_router.post("/cross-workspace/deals")
def quotes_cross_workspace_create_deal(
    payload: CreateCrossWorkspaceDealRequest,
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.create_target_deal(
            user, payload.targetInstance or settings.crm_instance, payload.model_dump()
        )
        return BaseResponse(success=True, message="Đã tạo cơ hội mới", data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/cross-workspace/contacts")
def quotes_cross_workspace_list_contacts(
    target_instance: str = Query(...),
    target_customer_id: str = Query(...),
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.list_target_contacts_for_customer(user, target_instance, target_customer_id)
        return BaseResponse(success=True, data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


class MoveQuoteInWorkspaceRequest(BaseModel):
    targetCustomerId: str
    targetDealId: str
    targetContactId: str | None = None
    targetInstance: str | None = None


@quotes_router.post("/{quote_id}/copy-cross-workspace")
def quotes_copy_cross_workspace(
    quote_id: str,
    payload: CrossWorkspaceCopyRequest,
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.copy_quote_to_workspace(
            quote_id, payload.targetInstance, payload.targetCustomerId, payload.targetDealId, user,
            target_contact_id=payload.targetContactId,
        )
        return BaseResponse(success=True, message="Đã copy báo giá sang workspace đích", data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.post("/{quote_id}/move-in-workspace")
def quotes_move_in_workspace(
    quote_id: str,
    payload: MoveQuoteInWorkspaceRequest,
    user: dict = Depends(get_current_user),
) -> BaseResponse:
    try:
        data = cross_workspace_quote_service.move_quote_in_workspace(
            quote_id,
            payload.targetCustomerId,
            payload.targetDealId,
            user,
            target_contact_id=payload.targetContactId,
            target_instance=payload.targetInstance,
        )
        return BaseResponse(success=True, message="Đã di chuyển báo giá sang khách hàng mới", data=data)
    except (cross_workspace_quote_service.CrossWorkspaceCopyError, PermissionError) as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))



@quotes_router.put("/issuer-companies/{company_id}")
def quotes_issuer_companies_update(
    company_id: str, payload: IssuerCompanyUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    _require_master_data_manager(user)
    try:
        dump = payload.model_dump(exclude_none=True)
        if "default_quote_form_id" in payload.model_fields_set:
            dump["default_quote_form_id"] = payload.default_quote_form_id
        if "position_category_id" in payload.model_fields_set:
            dump["position_category_id"] = payload.position_category_id
        data = update_issuer_company(company_id, dump)
        return BaseResponse(success=True, message="Đã lưu công ty phát hành", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


# Field-level authorization cho PUT /quotes/{id} (RPC quote_update luon
# XOA+CHEN LAI toan bo items - khong co "sua 1 field") - dung yeu cau audit
# "kiem tra endpoint update item hien tai co cho gui dong thoi cost + markup
# hay khong... backend phai field-level authorize". So sanh item MOI (payload,
# snake_case) voi item CU (quote da luu, camelCase) theo TUNG VI TRI (RPC
# thay toan bo theo thu tu, khong theo id) - neu co thay doi o nhom field
# KY THUAT (scope/quantity/gia von) ma user KHONG co quyen ky thuat, hoac
# nhom field GIA BAN (markup/gia khach/chiet khau/VAT) ma user KHONG co
# quyen gia ban, thi tu choi TRUOC KHI goi RPC.
_TECHNICAL_ITEM_FIELD_PAIRS = [
    ("description", "description"),
    ("serviceDescription", "service_description"),
    ("warrantyScope", "warranty_scope"),
    ("unit", "unit"),
    ("quantity", "quantity"),
]
_PRICING_ITEM_FIELD_PAIRS = [
    ("unitPrice", "unit_price"),
    ("discountPercent", "discount_percent"),
    ("discountAmount", "discount_amount"),
    ("markupPercent", "markup_percent"),
    ("vatRate", "vat_rate"),
]
# cost_price/cost_not_applicable rieng (khac _TECHNICAL_ITEM_FIELD_PAIRS o
# tren) - CHI 2 field nay bi khoa theo buoc, description/unit/quantity trong
# nhom _TECHNICAL_ITEM_FIELD_PAIRS van sua duoc tu Buoc 1 (khong doi hanh vi).
_COST_ONLY_ITEM_FIELD_PAIRS = [
    ("costPrice", "cost_price"),
    ("costNotApplicable", "cost_not_applicable"),
]


def _values_differ(old_val, new_val) -> bool:
    if isinstance(old_val, (int, float)) or isinstance(new_val, (int, float)):
        try:
            # Lam tron 2 chu so truoc khi so sanh (khong so bang float tuyet
            # doi) - BUG THAT DA GAP: markupPercent FE tinh lai bang cong
            # thuc (price-cost)/cost*100 ra full precision (vd 56.578947...),
            # trong khi DB luu/tra ve da lam tron 2 so le (56.58, dung dung
            # do chinh xac hien thi formatPercentFixed2 o FE). So bang float
            # tuyet doi coi day la "da sua" du nguoi dung khong dong gi vao
            # hang muc, khien "Bàn giao" bi chan sai voi loi "Markup/Gia khach
            # chi duoc nhap o Buoc 3" ngay ca khi gia tri hien thi giong het.
            return round(float(old_val or 0), 2) != round(float(new_val or 0), 2)
        except (TypeError, ValueError):
            return old_val != new_val
    return (old_val or None) != (new_val or None)


def _items_touch_fields(existing_items: list[dict], new_items: list[dict], field_pairs: list[tuple[str, str]]) -> bool:
    if len(new_items) != len(existing_items):
        return True  # them/bot hang muc - tinh la thay doi ky thuat (so luong), khong phai gia
    for i, new_item in enumerate(new_items):
        existing = existing_items[i] if i < len(existing_items) else {}
        for camel, snake in field_pairs:
            if _values_differ(existing.get(camel), new_item.get(snake)):
                return True
    return False


def _is_billing_cycle_price_toggle(existing_item: dict, new_item: dict) -> bool:
    """Tinh nang "Chu ky" (migration 189): doi Trả tháng/Trả năm lam unit_price
    doi theo (lay dung 1 trong 2 gia da snapshot san tu danh muc luc them hang
    - catalogMonthlyPriceVnd/catalogAnnualCommitMonthlyPriceVnd). Day KHONG
    phai "sua gia ban tuy y" (van bi chan o moi truong hop khac qua check goi
    ham nay) - chi la chon lai 1 trong 2 muc gia DA CO SAN tu dau, nen Presale
    (Buoc 1) duoc phep doi Chu ky ngay ca cho dong DA LUU, khong can quyen sua
    gia ban. Chi mien tru dung khi gia moi khop CHINH XAC 1 trong 2 snapshot -
    go tay 1 con so khac (du trung ngau nhien) van di qua nhanh so sanh binh
    thuong vi _values_differ se bao khac bat ky field GIA BAN nao khac cung
    thay doi trong cung lan luu."""
    monthly = existing_item.get("catalogMonthlyPriceVnd")
    annual = existing_item.get("catalogAnnualCommitMonthlyPriceVnd")
    if monthly is None or annual is None:
        return False
    try:
        new_price = round(float(new_item.get("unit_price") or 0), 2)
    except (TypeError, ValueError):
        return False
    return new_price in (round(float(monthly), 2), round(float(annual), 2))


def _items_touch_pricing_fields(existing_items: list[dict], new_items: list[dict]) -> bool:
    """Như _items_touch_fields nhưng cho nhóm GIÁ BÁN: thêm/bớt hạng mục KHÔNG
    tính là "sửa giá". Hạng mục chọn từ danh mục luôn mang sẵn markup/giá mặc
    định (hiển thị read-only ở Bước 1) - nếu coi việc thêm dòng là sửa giá thì
    Presale thêm sản phẩm ở Bước 1 sẽ bị chặn "Markup/Giá khách chỉ được nhập ở
    Bước 3" và không chuyển được sang Bước 2. Chỉ so sánh khi số dòng không đổi."""
    if len(new_items) != len(existing_items):
        return False
    # markup_percent là giá trị SUY RA (từ giá vốn + giá khách): Presale sửa
    # giá vốn ở Bước 1 làm markup tự tính lại dù không đụng tới giá bán. Sửa
    # markup thật luôn đổi unit_price theo, nên chỉ cần soi các field còn lại.
    pairs = [p for p in _PRICING_ITEM_FIELD_PAIRS if p[0] != "markupPercent"]
    for i, new_item in enumerate(new_items):
        existing = existing_items[i] if i < len(existing_items) else {}
        for camel, snake in pairs:
            if camel == "discountAmount" and new_item.get(snake) is None:
                continue
            if not _values_differ(existing.get(camel), new_item.get(snake)):
                continue
            if camel == "unitPrice" and _is_billing_cycle_price_toggle(existing, new_item):
                continue
            return True
    return False


def _check_item_field_level_permission(user: dict, quote: dict, new_items: Optional[list]) -> Optional[str]:
    """Field-level guard, latest business rule.

    Service catalog defaultCostPriceVnd is only a prefill. In a quote request,
    authorized quote participants may edit cost_price for the case without
    writing back to the catalog default.

    Version-clone bypass (fix: quote V2 pricing rejected with "chi duoc nhap o
    Buoc 3" even though FE unlocks pricing cells immediately for it): quote
    version V2/V3... created via quote_create_version() is a COPY of an
    ALREADY-APPROVED source version, so Gia von/Markup/Gia khach are already
    populated at creation time - user must be able to adjust them right away
    at Buoc 1 (processing_stage stays 'request' for a fresh version, by
    design - see 114_quote_create_version_exclude_deleted.sql), not forced to
    redo "Ban giao ky thuat -> Hoan thien gia ban" like a brand-new quote.
    Mirrors the exact same versionNumber > 1 condition the frontend already
    uses to unlock these cells (QuoteWorkspaceModal.tsx isVersionedQuote/
    pricingStageOk) - backend and frontend must agree or every V2 pricing
    edit gets silently rejected on save. Only V1/brand-new quotes still keep
    the stage lock."""
    if new_items is None:
        return None
    # quote["items"] la CAY long nhau (xem _quote_item_tree) nhung new_items (payload FE, tu
    # itemsDraft) la MANG PHANG - phai flatten existing_items truoc khi so sanh theo index, neu
    # khong 2 ben lech do dai/thu tu ngay ca khi khong co gi thay doi that (bug thuc te 2026-10-10,
    # cung goc voi bug AI/bang hop dong bo sot hang muc trong children cua Section).
    existing_items = flatten_quote_items(quote.get("items"))
    if _items_touch_fields(existing_items, new_items, _TECHNICAL_ITEM_FIELD_PAIRS) and not can_edit_technical_quote(user, quote):
        return "Khong co quyen sua phan ky thuat cua bao gia nay"
    if _items_touch_fields(existing_items, new_items, _COST_ONLY_ITEM_FIELD_PAIRS) and not can_edit_quote_cost(user, quote):
        return "Khong co quyen sua gia von cua bao gia nay"
    if _items_touch_pricing_fields(existing_items, new_items) and not can_edit_quote_pricing(user, quote):
        return "Khong co quyen sua phan gia ban cua bao gia nay"

    # Da BO khoa theo buoc "Markup/Gia khach chi duoc nhap o Buoc 3": san pham chon tu danh muc o Buoc 1 da co san gia khach
    # (gia mac dinh) nen khong duoc chan luu/ban giao o Buoc 1. Van giu kiem tra quyen theo vai tro o tren
    # (can_edit_technical_quote / can_edit_quote_cost / can_edit_quote_pricing).
    return None


def _not_found_response(exc: QuoteNotFoundError) -> JSONResponse:
    """HTTP 404 THAT (khong phai 200 + success:false nhu quy uoc chung) -
    body van dung dung hinh dang {success,message} de frontend doc duoc qua
    nhanh `!res.ok` da co san (xem SeedingQuoteRepository.ts), khong dung
    FastAPI HTTPException(detail=...) vi shape khac ({detail} thay vi
    {message}) se lam frontend khong doc duoc ly do that."""
    return JSONResponse(status_code=404, content={"success": False, "message": str(exc)})


def _load_quote_and_lead(quote_id: str) -> tuple[dict, dict | None]:
    quote = get_quote(quote_id)
    lead = get_customer_lead_by_id(quote["dealId"]) if quote.get("dealId") else None
    return quote, lead


def _quote_update_dump(payload: QuoteUpdateRequest) -> dict:
    dump = payload.model_dump(exclude_none=True)
    # Bug that da gap: exclude_none=True xoa het field client gui RO
    # RANG la null (vd "bo gan Du an" = gui project_id=null CO Y) khoi
    # dump, khien no lam y het "khong gui gi ca" (giu nguyen gia tri
    # cu). Dung model_fields_set (Pydantic v2 - field co mat trong body
    # request, bat ke gia tri) de phan biet that "khong gui" voi "gui null
    # co y". Helper nay duoc dung chung cho PUT va update-and-approve de
    # tranh nut Luu/Duyet xu ly khac nhau.
    fields_set = payload.model_fields_set
    if "project_id" in fields_set:
        dump["project_id"] = payload.project_id
    if "sla_due_at" in fields_set:
        dump["sla_due_at"] = payload.sla_due_at
    if "overall_discount_percent" in fields_set:
        dump["overall_discount_percent"] = payload.overall_discount_percent
    if "quote_type_codes" in fields_set:
        dump["quote_type_codes"] = payload.quote_type_codes
    return dump


@quotes_router.get("/lost-reasons")
def quotes_lost_reasons(user: dict = Depends(get_current_user)) -> BaseResponse:
    """Danh sach ly do "Khong chot / OUT" (nguon duy nhat o backend, FE khong hard-code)."""
    from app.modules.all_platform.services.quote_outcome_service import list_lost_reasons

    return BaseResponse(success=True, data=list_lost_reasons())


@quotes_router.get("/{quote_id}")
def quotes_get(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        # Bao gia da duyet/confirmed (da co link public) thi ai dang nhap cung
        # xem noi bo duoc nhu truoc gio - chi bao gia CHUA duyet moi gioi han
        # theo nhom quyen (nguoi tao/quan ly deal/phu trach deal/co quyen duyet/admin).
        _scoped = get_scope_visible_user_ids(user) is not None  # user bi gioi han theo team/ca nhan: KHONG ngoai le "da duyet"
        if (_scoped or quote["status"] not in ("approved", "confirmed")) and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=apply_quote_field_permissions(quote, user))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/access-suggestions")
def quotes_access_suggestions(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Goi y Email/SDT cho "Giới hạn theo Email/SĐT" (xem get_access_suggestions())
    - cung gate quyen voi GET /{quote_id} (chi nguoi xem duoc bao gia nay moi
    goi y duoc danh sach lien quan den no, tranh do tron du lieu khach hang)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        _scoped = get_scope_visible_user_ids(user) is not None
        if (_scoped or quote["status"] not in ("approved", "confirmed")) and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=get_access_suggestions(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/import-excel/refresh-full-sheets")
def quotes_refresh_excel_full_sheets(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Khoi phuc du lieu day du 3 sheet IN/TONG HOP/EU (fullSheets - co che
    generic 2026-12-03) cho bao gia import Excel tu TRUOC khi co co che nay.
    CHI ghi de data.excelImport.fullSheets, khong dong cham gia/stage/version
    - cung gate quyen voi GET /{quote_id} (ai xem duoc bao gia nay moi duoc
    khoi phuc du lieu hien thi noi bo cua no)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        _scoped = get_scope_visible_user_ids(user) is not None
        if (_scoped or quote["status"] not in ("approved", "confirmed")) and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=apply_quote_field_permissions(refresh_excel_full_sheets(quote_id), user))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("")
def quotes_create(payload: QuoteCreateRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        data = create_quote(payload.model_dump(), user.get("id"))
        return BaseResponse(success=True, message="Đã tạo báo giá", data=apply_quote_field_permissions(data, user))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except HTTPException:
        raise
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.put("/{quote_id}")
def quotes_update(quote_id: str, payload: QuoteUpdateRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền chỉnh sửa báo giá này")
        dump = _quote_update_dump(payload)
        denied = _check_item_field_level_permission(user, quote, dump.get("items"))
        if denied:
            return BaseResponse(success=False, message=denied)
        data = update_quote(quote_id, dump, user.get("id"))
        return BaseResponse(success=True, data=apply_quote_field_permissions(data, user))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except HTTPException:
        raise
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.delete("/{quote_id}")
def quotes_delete(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """SUA LAI (audit): endpoint nay TRUOC DAY goi delete_quote() - HARD DELETE
    that su (DELETE FROM quotes, khong deleted_at, KHONG ghi audit) cho BAT KY
    ai co quyen sua quote (khong rieng admin) - vi pham yeu cau "xoa thuong
    phai la soft delete, hard delete chi danh cho Admin qua endpoint rieng".
    Doi sang goi CHINH RPC quote_soft_delete (qua soft_delete_quote()) - dung
    RPC DA CO SAN, DA ghi activity log/audit rieng (xem migration quote_soft_
    delete), KHONG can them logic moi. Hard delete THAT SU van CHI qua
    POST /{quote_id}/hard-delete (admin-only, bat buoc quote_number + reason,
    ghi quote_deletion_audit TRUOC khi xoa) - khong doi, khong lien quan sua
    lan nay."""
    try:
        # Feedback 2026-09-23: khong chan quyen xoa ("ai muốn xóa thì xóa") -
        # FE hoi xac nhan truoc; _load_quote_and_lead van chi tim trong tenant.
        _load_quote_and_lead(quote_id)
        soft_delete_quote(quote_id, user.get("id"), "Xoá báo giá qua thao tác thường")
        return BaseResponse(success=True)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/bulk-delete")
def quotes_delete_bulk(payload: dict, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Feedback 2026-09-23 "select 1 hoặc nhiều báo giá -> Xóa", "không cần khóa
    quyền xóa chỉ vì báo giá đã duyệt" (FE hoi xac nhan rieng cho ban da duyet).
    Xoa MEM (soft_delete_quote - Admin khoi phuc duoc). KHONG chan quyen,
    KHONG chan theo trang thai ("ai muốn xóa thì xóa") - FE hoi xac nhan truoc.
    Chi tim trong tenant hien tai.

    payload: {"quote_ids": [...], "include_versions": bool}
      include_versions=true: xoa CA CHUOI version cua moi quote (thao tac "Xoá
      báo giá" o bang chinh = xoa ca bao gia nghiep vu). false: chi xoa dung
      id duoc gui (xoa rieng 1 version).
    """
    quote_ids = payload.get("quote_ids")
    if not quote_ids or not isinstance(quote_ids, list):
        return BaseResponse(success=False, message="Danh sách quote_ids không hợp lệ.")
    include_versions = bool(payload.get("include_versions"))
    deleted_ids: list[str] = []
    failed: list[dict] = []
    seen: set[str] = set()
    for raw_id in quote_ids:
        quote_id = str(raw_id or "").strip()
        if not quote_id or quote_id in seen:
            continue
        try:
            quote, _lead = _load_quote_and_lead(quote_id)
            targets = [quote]
            if include_versions and quote.get("versionChainId"):
                targets = list_quote_versions(quote["versionChainId"]) or [quote]
            for target in targets:
                target_id = str(target["id"])
                if target_id in seen:
                    continue
                seen.add(target_id)
                soft_delete_quote(target_id, user.get("id"), "Xoá báo giá qua danh sách (đã xác nhận)")
                deleted_ids.append(target_id)
        except QuoteNotFoundError as e:
            failed.append({"quote_id": quote_id, "message": str(e)})
        except Exception as e:  # noqa: BLE001 - tra loi tung dong cho FE
            failed.append({"quote_id": quote_id, "message": friendly_supabase_error_message(e)})
    data = {"deleted_ids": deleted_ids, "failed": failed}
    if not deleted_ids and failed:
        return BaseResponse(success=False, message=failed[0]["message"], data=data)
    return BaseResponse(success=True, message=f"Đã xoá {len(deleted_ids)} báo giá", data=data)


def _guard_exception_approval(quote_id: str, user: dict, exception_reason: str | None) -> BaseResponse | None:
    """Section 5 - Admin duyet ngoai le theo version. Tra ve None neu duoc
    duyet BINH THUONG (rule pass, hoac chua cau hinh rule engine). Tra ve 1
    BaseResponse loi rieng (message co dinh "quote_requires_exception_reason"
    de FE nhan biet va mo modal, KHONG phai loi chung chung) neu evaluation
    gan nhat result != 'pass' VA chua co exception_reason hop le. Neu co
    exception_reason hop le, ghi lai quote_exception_approvals SAU KHI RPC
    duyet thanh cong (goi o noi goi, khong o day - ham nay chi GUARD)."""
    evaluation = quote_rule_evaluation_service.get_latest_evaluation(quote_id)
    if not quote_rule_evaluation_service.requires_exception_reason(evaluation):
        return None
    if not exception_reason or not exception_reason.strip():
        return BaseResponse(
            success=False,
            message="quote_requires_exception_reason",
            data={"evaluation": evaluation},
        )
    return None


@quotes_router.post("/{quote_id}/approve")
def quotes_approve(quote_id: str, payload: QuoteApproveRequest = QuoteApproveRequest(), user: dict = Depends(get_current_user)) -> BaseResponse:
    """Duyệt báo giá - chặn quyền THẬT ở backend (không chỉ ẩn nút frontend).
    Section 5: neu Rule Engine gan nhat cua quote nay KHONG dat ('fail'/
    'insufficient_data'), bat buoc `exception_reason` moi duyet duoc - ghi lai
    quote_exception_approvals + activity 'approved_with_exception' SAU KHI
    duyet RPC thanh cong (khong ghi truoc, tranh audit "duyet ngoai le" cho 1
    lan duyet that ra da that bai)."""
    try:
        if not can_approve_quote(user):
            return BaseResponse(success=False, message="Bạn không có quyền duyệt báo giá")
        guard = _guard_exception_approval(quote_id, user, payload.exception_reason)
        if guard is not None:
            return guard
        evaluation = quote_rule_evaluation_service.get_latest_evaluation(quote_id)
        data = approve_quote(quote_id, user.get("id"))
        if quote_rule_evaluation_service.requires_exception_reason(evaluation) and payload.exception_reason:
            quote_rule_evaluation_service.record_exception_approval(
                quote_id, data.get("versionNumber") or 1, evaluation.get("id"),
                payload.exception_reason.strip(), user.get("id"),
            )
        return BaseResponse(success=True, message="Đã duyệt báo giá", data=apply_quote_field_permissions(data, user))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/update-and-approve")
def quotes_update_and_approve(
    quote_id: str, payload: QuoteUpdateRequest, user: dict = Depends(get_current_user),
    exception_reason: str | None = Query(None, description="Bat buoc neu Rule Engine gan nhat khong dat (Section 5)"),
) -> BaseResponse:
    """Dùng khi bấm "Duyệt báo giá" ngay trong modal đang sửa - lưu thay đổi cuối
    + duyệt atomic trong 1 transaction (xem quote_update_and_approve RPC)."""
    try:
        if not can_approve_quote(user):
            return BaseResponse(success=False, message="Bạn không có quyền duyệt báo giá")
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền chỉnh sửa báo giá này")
        guard = _guard_exception_approval(quote_id, user, exception_reason)
        if guard is not None:
            return guard
        evaluation = quote_rule_evaluation_service.get_latest_evaluation(quote_id)
        dump = _quote_update_dump(payload)
        denied = _check_item_field_level_permission(user, quote, dump.get("items"))
        if denied:
            return BaseResponse(success=False, message=denied)
        data = update_and_approve_quote(quote_id, dump, user.get("id"))
        if quote_rule_evaluation_service.requires_exception_reason(evaluation) and exception_reason:
            quote_rule_evaluation_service.record_exception_approval(
                quote_id, data.get("versionNumber") or 1, evaluation.get("id"), exception_reason.strip(), user.get("id"),
            )
        return BaseResponse(success=True, message="Đã duyệt báo giá", data=apply_quote_field_permissions(data, user))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/create-version")
def quotes_create_version(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Tạo phiên bản mới (V2/V3...) từ bản ĐÃ DUYỆT mới nhất trong chuỗi của
    quote_id được bấm - có thể redirect (khác source_quote_id) hoặc trả về bản
    nháp có sẵn thay vì tạo mới (data["created"] = False), xem
    quote_create_version RPC. Quyền: giống quyền sửa báo giá của deal đó, KHÔNG
    dùng quyền duyệt (tạo bản nháp mới không phải hành động duyệt)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền tạo phiên bản báo giá này")
        data = create_quote_version(quote_id, user.get("id"))
        data["quote"] = apply_quote_field_permissions(data["quote"], user)
        message = "Đã tạo phiên bản mới" if data["created"] else "Chuỗi đã có bản nháp, mở bản nháp đó"
        return BaseResponse(success=True, message=message, data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/versions")
def quotes_list_versions(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if quote["status"] not in ("approved", "confirmed") and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        versions = [apply_quote_field_permissions(v, user) for v in list_quote_versions(quote["versionChainId"])]
        return BaseResponse(success=True, data=versions)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/processing-stage")
def quotes_set_processing_stage(
    quote_id: str, payload: QuoteStageUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Phase 2 workspace - chuyen buoc xu ly noi bo (Yeu cau bao gia/Thong tin
    ky thuat/Hoan thien gia ban/Cho duyet). Quyen tach theo dung nguoi phu
    trach buoc do (can_transition_quote_stage - migration 087/089), khong
    con dung chung can_edit_quote nhu truoc (ai sua duoc bao gia cung chuyen
    stage duoc)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_transition_quote_stage(user, quote, payload.stage):
            return BaseResponse(success=False, message="Không có quyền chuyển bước xử lý này")
        data = set_quote_processing_stage(quote_id, user.get("id"), payload.stage)

        # Hoan tat gia ban (pricing->review) - danh gia Rule engine THAT (neu
        # da cau hinh) va ghi lai snapshot, dung yeu cau "Khi bam Hoan tat
        # phan gia ban -> evaluate active rule set -> luu evaluation snapshot".
        # Auto-approve CHI xay ra khi rule-set BAT auto_approve_enabled VA
        # dat DU 4/4 rule required - khong bao gio tu phat hanh/tu gui kem theo.
        if payload.stage == "review":
            try:
                evaluation = quote_rule_evaluation_service.evaluate_and_record(data, user.get("id"))
            except Exception:
                evaluation = None
            if quote_rule_evaluation_service.should_auto_approve(evaluation):
                try:
                    data = approve_quote(quote_id, user.get("id"))
                    quote_rule_evaluation_service.record_auto_approve_activity(quote_id, user.get("id"), evaluation)
                except Exception:
                    pass  # Rule dat nhung approve that bai vi ly do khac (vd da approved) - giu nguyen o 'review', khong chan luong chinh.

        return BaseResponse(success=True, data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/request-changes")
def quotes_request_changes(
    quote_id: str, payload: QuoteRequestChangesRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Yeu cau chinh sua (Phase 3.B) - chi nguoi co quyen duyet (approver/
    manager) moi tra bao gia lui ve Thong tin ky thuat/Gia ban duoc."""
    try:
        if not can_approve_quote(user):
            return BaseResponse(success=False, message="Bạn không có quyền yêu cầu chỉnh sửa báo giá này")
        data = request_quote_changes(quote_id, user.get("id"), payload.target_stage, payload.reason)
        return BaseResponse(success=True, message="Đã gửi yêu cầu chỉnh sửa", data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/publish")
def quotes_publish(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Phat hanh bao gia da duyet (Phase 3.F) - tach rieng khoi /approve, chi
    quote da status='approved' moi phat hanh duoc (xem quote_publish RPC)."""
    try:
        if not can_approve_quote(user):
            return BaseResponse(success=False, message="Bạn không có quyền phát hành báo giá")
        data = publish_quote(quote_id, user.get("id"))
        return BaseResponse(success=True, message="Đã phát hành báo giá", data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


class QuoteMarkLostRequest(BaseModel):
    reason: str
    reason_other: str | None = None
    note: str | None = None


@quotes_router.post("/{quote_id}/mark-lost")
def quotes_mark_lost(quote_id: str, payload: QuoteMarkLostRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Khong chot / OUT sau khi bao gia da phat hanh/gui khach (ket qua cua khach, khong phai buoc workflow noi bo)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền cập nhật kết quả báo giá này")
        from app.modules.all_platform.services.quote_outcome_service import mark_quote_lost

        result = mark_quote_lost(quote_id, user, payload.reason, payload.reason_other, payload.note)
        result["quote"] = apply_quote_field_permissions(result["quote"], user)
        return BaseResponse(success=True, message="Đã đánh dấu Không chốt", data=result)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/cancel")
def quotes_cancel(quote_id: str, payload: QuoteCancelRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Huy bao gia (Phase 1) - khong hard-delete, bat buoc ly do, tu tat public
    link (xem quote_cancel RPC)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền huỷ báo giá này")
        data = cancel_quote(quote_id, user.get("id"), payload.reason)
        return BaseResponse(success=True, message="Đã huỷ báo giá", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/revoke-public")
def quotes_revoke_public(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Huy cong khai (Phase 1) - tat public link, KHONG xoa quote. Public API
    tra ve khong truy cap duoc ngay sau khi goi (get_public_quote da loc
    public_enabled=True)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền huỷ công khai báo giá này")
        data = revoke_public_quote(quote_id, user.get("id"))
        return BaseResponse(success=True, message="Đã huỷ công khai báo giá", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/enable-public")
def quotes_enable_public(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """"Mở lại link báo giá" - chieu nguoc cua revoke-public (truoc day CHUA
    co endpoint nay). Giu nguyen public_token cu (xem migration 115)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền mở lại link báo giá này")
        data = enable_public_quote(quote_id, user.get("id"))
        return BaseResponse(success=True, message="Đã mở lại link báo giá", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/soft-delete")
def quotes_soft_delete(quote_id: str, payload: QuoteSoftDeleteRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Xoa mem (Phase 1) - list/get/public/version deu tu loai quote da xoa
    (xem list_quotes/get_quote/get_public_quote/list_quote_versions), khoi
    phuc duoc qua /restore."""
    try:
        # Khong chan quyen xoa (feedback 2026-09-23) - xem quotes_delete.
        _load_quote_and_lead(quote_id)
        data = soft_delete_quote(quote_id, user.get("id"), payload.reason)
        return BaseResponse(success=True, message="Đã xoá báo giá (có thể khôi phục)", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/restore")
def quotes_restore(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        # Quote da bi soft-delete se KHONG con thay qua get_quote() mac dinh
        # (loc deleted_at IS NULL) - phai doc voi include_deleted=True rieng
        # o day, khong dung _load_quote_and_lead() dung chung.
        quote = get_quote(quote_id, include_deleted=True)
        lead = get_customer_lead_by_id(quote["dealId"]) if quote.get("dealId") else None
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền khôi phục báo giá này")
        data = restore_quote(quote_id, user.get("id"))
        return BaseResponse(success=True, message="Đã khôi phục báo giá", data=data)
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/hard-delete")
def quotes_hard_delete(
    quote_id: str, payload: QuoteHardDeleteRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Xoa VINH VIEN (Phase 1) - CHI admin THAT (khong tinh leader, khac
    require_admin() dung chung o auth_deps.py dang cho ca leader) - endpoint
    nay KHONG duoc goi tu UI thong thuong, chi danh cho cong cu quan tri.
    Backend tu doc lai quote_number va doi chieu voi payload.quote_number
    truoc khi ghi quote_deletion_audit roi moi DELETE that, cung 1
    transaction (xem quote_hard_delete RPC, migration 089)."""
    try:
        role = str(user.get("role") or "").strip().lower()
        if role != "admin":
            return BaseResponse(success=False, message="Chỉ Admin mới được xoá vĩnh viễn báo giá")
        current = get_quote(quote_id, include_deleted=True)
        if current["quoteNumber"] != payload.quote_number:
            return BaseResponse(success=False, message="Mã báo giá xác nhận không khớp — huỷ thao tác để an toàn")
        hard_delete_quote(quote_id, user.get("id"), payload.quote_number, payload.reason, payload.request_id)
        return BaseResponse(success=True, message="Đã xoá vĩnh viễn báo giá")
    except QuoteNotFoundError as e:
        return _not_found_response(e)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/owners")
def quotes_assign_owners(
    quote_id: str, payload: QuoteOwnersUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Gan nguoi phu trach ky thuat / nguoi phu trach bao gia. Field khong gui
    (khong nam trong model_fields_set) = khong doi; gui null that su = bo gan."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền cập nhật báo giá này")
        fields_set = payload.model_fields_set
        data = assign_quote_owner(
            quote_id, user.get("id"),
            technical_owner_id=payload.technical_owner_id,
            quote_owner_id=payload.quote_owner_id,
            assign_technical="technical_owner_id" in fields_set,
            assign_quote_owner_field="quote_owner_id" in fields_set,
        )
        return BaseResponse(success=True, data=apply_quote_field_permissions(data, user))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/handoff-checklist")
def quotes_get_handoff_checklist(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if quote["status"] not in ("approved", "confirmed") and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=get_quote_handoff_checklist(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.put("/{quote_id}/handoff-checklist")
def quotes_save_handoff_checklist(
    quote_id: str, payload: QuoteHandoffChecklistUpdateRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền cập nhật báo giá này")
        data = save_quote_handoff_checklist(quote_id, user.get("id"), payload.model_dump())
        return BaseResponse(success=True, message="Đã lưu bàn giao kỹ thuật", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/activity-log")
def quotes_get_activity_log(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if quote["status"] not in ("approved", "confirmed") and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=list_quote_activity_log(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/version-reason")
def quotes_log_version_reason(
    quote_id: str, payload: QuoteVersionReasonRequest, user: dict = Depends(get_current_user)
) -> BaseResponse:
    """Ghi ly do tao phien ban (popup "Tao phien ban moi") vao activity log -
    goi SAU KHI da tao version thanh cong, gan vao quote_id cua BAN MOI."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền cập nhật báo giá này")
        log_quote_version_reason(quote_id, user.get("id"), payload.reason)
        return BaseResponse(success=True, data=list_quote_activity_log(quote_id))
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.get("/{quote_id}/telegram-log")
def quotes_get_telegram_log(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if quote["status"] not in ("approved", "confirmed") and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=get_quote_telegram_log(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


@quotes_router.post("/{quote_id}/send-telegram")
def quotes_send_telegram(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Gửi báo giá đã duyệt qua Telegram (group "Markee Team", topic "Báo giá"
    cố định — xem quote_telegram_service.py). Ai xem được báo giá thì gửi
    được (đúng logic quyền xem đã dùng cho GET /{quote_id})."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if quote["status"] not in ("approved", "confirmed") and not can_edit_quote(user, quote, lead):
            return BaseResponse(success=False, message="Không có quyền gửi báo giá này")
        data = send_quote_to_telegram(quote_id, user.get("id"))
        return BaseResponse(success=True, message="Đã gửi báo giá qua Telegram", data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=friendly_supabase_error_message(e))


# ─────────────────────────────────────────────────────────────────────────
# Cấu hình kênh gửi email báo giá (Gmail IMAP/SMTP) — CHỈ Admin/Leader (dùng
# can_manage_quote_email_settings() tập trung, KHÔNG inline role check rải
# rác — mọi endpoint dưới đây đều raise HTTPException(403) thật, không phải
# BaseResponse(success=False) 200, để đúng yêu cầu "Backend trả 403", "Không
# chỉ ẩn menu"). Migration 092 (quote_delivery_channels). Router riêng,
# KHÔNG lồng trong quotes_router (path không có {quote_id} — đây là cấu
# hình chung 1 lần, không gắn 1 báo giá cụ thể nào).
# ─────────────────────────────────────────────────────────────────────────
from pydantic import BaseModel  # noqa: E402
from app.modules.all_platform.services import quote_email_provider_service as email_provider_service  # noqa: E402


def _safe_error_message(exc: Exception, fallback: str = "Đã xảy ra lỗi không xác định ở máy chủ.") -> str:
    """Helper CHUNG (dung yeu cau "tranh sua rai rac roi tai phat") - mot so
    exception (vd cryptography.fernet.InvalidToken) khong co message
    (str(exc) rong). Neu de rot thang xuong BaseResponse(success=False,
    message=str(e)) se tao dung bug that da gap: HTTP 200 + success=false +
    message rong, frontend tu bia ra "Lỗi máy chủ (200)" vo nghia. Luon tra
    ve 1 chuoi KHONG RONG."""
    text = str(exc).strip()
    return text or fallback


quote_email_provider_router = APIRouter()


def require_quote_email_manager(user: dict = Depends(get_current_user)) -> dict:
    """403 that (khong phai BaseResponse 200) neu user khong phai admin/
    leader - dung 1 diem duy nhat cho toan bo endpoint cau hinh kenh gui
    email (GET/PUT/xoa credential/test IMAP/SMTP/bat-tat), KHONG inline
    role check rieng trong tung ham. Anonymous da bi chan 401 tu truoc do
    boi get_current_user() (Depends xay ra truoc ham nay chay)."""
    if not can_manage_quote_email_settings(user):
        raise HTTPException(status_code=403, detail="Chỉ Admin hoặc Leader mới được cấu hình kênh gửi email")
    return user


class EmailProviderSaveRequest(BaseModel):
    sender_address: str
    sender_name: str = ""
    # rỗng/None = giữ nguyên App Password đã lưu trước đó (không ghi đè).
    app_password: Optional[str] = None


class EmailProviderTestRequest(BaseModel):
    # Cho phép test TRƯỚC KHI lưu (nhập tạm, không ghi DB) - rỗng thì test
    # bằng credential đã lưu.
    sender_address: Optional[str] = None
    app_password: Optional[str] = None


class EmailProviderSendTestRequest(BaseModel):
    test_recipient: str


@quote_email_provider_router.get("/ready")
def email_provider_ready(user: dict = Depends(get_current_user)) -> BaseResponse:
    """Chi tra 1 boolean "san sang gui that" (KHONG kem thong tin cau hinh/
    sender) - khac GET "" (require_quote_email_manager, chi Admin/Leader) vi
    endpoint nay can moi user CRM da dang nhap goi duoc (Sale/Presale) de
    canh bao TRUOC khi Ban giao/Xac minh dat chuan neu email chua san sang
    gui, xem LeadDetailDrawer.tsx runWithEmailConfigCheck(). An toan de mo
    rong quyen vi khong lo du lieu nhay cam, chi 1 co dung/sai."""
    try:
        data = email_provider_service.get_email_provider_settings()
        ready = bool(data.get("credentialConfigured") and data.get("isEnabled") and data.get("smtpConnectionStatus") == "ok")
        return BaseResponse(success=True, data={"ready": ready})
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.get("")
def email_provider_get(user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=email_provider_service.get_email_provider_settings())
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.put("")
def email_provider_save(payload: EmailProviderSaveRequest, user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        if not payload.sender_address.strip():
            return BaseResponse(success=False, message="Vui lòng nhập email gửi")
        data = email_provider_service.save_email_provider_settings(
            payload.sender_address, payload.sender_name, payload.app_password, user.get("id")
        )
        email_provider_service.record_audit_log(user, "save_config")
        return BaseResponse(success=True, message="Đã lưu cấu hình email", data=data)
    except ValueError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.delete("/credentials")
def email_provider_clear_credentials(user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        data = email_provider_service.clear_email_provider_credentials(user.get("id"))
        email_provider_service.record_audit_log(user, "clear_credentials")
        return BaseResponse(success=True, message="Đã xoá thông tin xác thực", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.post("/enable")
def email_provider_enable(user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        data = email_provider_service.set_email_provider_enabled(True, user.get("id"))
        email_provider_service.record_audit_log(user, "enable_channel")
        return BaseResponse(success=True, message="Đã bật kênh gửi báo giá qua email", data=data)
    except email_provider_service.EmailProviderNotConfiguredError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.post("/disable")
def email_provider_disable(user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        data = email_provider_service.set_email_provider_enabled(False, user.get("id"))
        email_provider_service.record_audit_log(user, "disable_channel")
        return BaseResponse(success=True, message="Đã tắt kênh gửi báo giá qua email", data=data)
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.post("/test-imap")
def email_provider_test_imap(payload: EmailProviderTestRequest, user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        result = email_provider_service.test_imap_connection(payload.sender_address, payload.app_password)
        email_provider_service.record_audit_log(user, "test_imap")
        return BaseResponse(success=result["ok"], message=result["message"])
    except email_provider_service.EmailProviderNotConfiguredError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except ValueError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.post("/test-smtp")
def email_provider_test_smtp(payload: EmailProviderTestRequest, user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        result = email_provider_service.test_smtp_connection(payload.sender_address, payload.app_password)
        email_provider_service.record_audit_log(user, "test_smtp")
        return BaseResponse(success=result["ok"], message=result["message"])
    except email_provider_service.EmailProviderNotConfiguredError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except ValueError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.post("/send-test")
def email_provider_send_test(payload: EmailProviderSendTestRequest, user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    """Gui 1 email THU that toi dung dia chi Admin/Leader nhap trong payload -
    KHONG dung cho gui bao gia khach that (endpoint gui bao gia that dung
    quyen rieng can_send_quote_email(), xem plan 'Phat hanh va gui khach
    that')."""
    try:
        if not payload.test_recipient.strip():
            return BaseResponse(success=False, message="Vui lòng nhập email nhận thử")
        result = email_provider_service.send_test_email(payload.test_recipient.strip())
        email_provider_service.record_audit_log(user, "send_test_email")
        return BaseResponse(success=result["ok"], message=result["message"])
    except email_provider_service.EmailProviderNotConfiguredError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


class QuoteSendRequest(BaseModel):
    recipient_name: Optional[str] = None
    recipient_email: str
    recipient_source: Optional[str] = None
    subject: Optional[str] = None
    message: str = ""
    attach_pdf: bool = False
    idempotency_key: str


@quotes_router.get("/{quote_id}/delivery-log")
def quotes_get_delivery_log(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead) and not can_send_quote_email(user, quote):
            return BaseResponse(success=False, message="Không có quyền xem lịch sử gửi báo giá này")
        from app.modules.all_platform.services import quote_email_delivery_service
        return BaseResponse(success=True, data=quote_email_delivery_service.get_quote_delivery_log(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.post("/{quote_id}/send")
def quotes_send(quote_id: str, payload: QuoteSendRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Gui bao gia THAT cho khach qua email (xem quote_email_delivery_service.py
    cho toan bo dieu kien validate + luong idempotency/retry)."""
    try:
        from app.modules.all_platform.services import quote_email_delivery_service
        quote, lead = _load_quote_and_lead(quote_id)
        if not payload.recipient_email.strip():
            return BaseResponse(success=False, message="Vui lòng nhập email người nhận")
        if not payload.idempotency_key.strip():
            return BaseResponse(success=False, message="Thiếu idempotency_key")
        data = quote_email_delivery_service.send_quote_email(
            quote=quote,
            deal=lead,
            user=user,
            recipient_name=payload.recipient_name,
            recipient_email=payload.recipient_email.strip(),
            recipient_source=payload.recipient_source,
            message=payload.message,
            attach_pdf=payload.attach_pdf,
            idempotency_key=payload.idempotency_key.strip(),
            subject_override=payload.subject,
        )
        return BaseResponse(success=True, message="Đã gửi báo giá qua email", data=data)
    except quote_email_delivery_service.QuoteSendValidationError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except email_provider_service.EmailProviderNotConfiguredError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except ValueError as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/{quote_id}/send-availability")
def quotes_send_availability(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Cho MOI nguoi co quyen gui bao gia nay biet kenh gui san sang hay
    chua - KHONG dung require_quote_email_manager (Member la quote owner
    van phai goi duoc endpoint nay) va KHONG BAO GIO tra ve host/port/email
    ky thuat (chi True/False + 1 cau ly do ngan), khac han GET
    /quotes-email-provider (endpoint do moi tra chi tiet cau hinh, chi
    Admin/Leader)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_send_quote_email(user, quote):
            return BaseResponse(success=True, data={"available": False, "reason": "Bạn không có quyền gửi báo giá này"})
        try:
            email_provider_service.get_active_email_channel_for_sending()
            return BaseResponse(success=True, data={"available": True, "reason": None})
        except email_provider_service.EmailProviderNotConfiguredError as e:
            return BaseResponse(success=True, data={"available": False, "reason": str(e)})
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/{quote_id}/recipient-suggestion")
def quotes_recipient_suggestion(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Goi y nguoi nhan (khong bat buoc dung) - uu tien deal.email, roi
    crm_customers.email (xem resolve_recipient trong
    quote_email_delivery_service.py). KHONG doan neu ca 2 nguon deu rong -
    frontend tu cho nhap tay."""
    try:
        from app.modules.all_platform.services import quote_email_delivery_service
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead) and not can_send_quote_email(user, quote):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=quote_email_delivery_service.resolve_recipient(quote, lead, user))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.post("/{quote_id}/evaluate-rules")
def quotes_evaluate_rules(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    """Danh gia lai THAT (khong fake) rule engine cho 1 bao gia - dung khi
    nguoi dung muon xem lai ket qua ngay (vd sau khi sua gia von) ma chua
    chuyen buoc. Ai xem duoc bao gia thi danh gia lai duoc (khong doi trang
    thai gi, chi ghi 1 snapshot moi)."""
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead) and not can_send_quote_email(user, quote):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        evaluation = quote_rule_evaluation_service.evaluate_and_record(quote, user.get("id"))
        if evaluation is None:
            return BaseResponse(success=True, data=None, message="Chưa cấu hình quy tắc phê duyệt")
        return BaseResponse(success=True, data=evaluation)
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quotes_router.get("/{quote_id}/rule-evaluation")
def quotes_get_rule_evaluation(quote_id: str, user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        quote, lead = _load_quote_and_lead(quote_id)
        if not can_edit_quote(user, quote, lead) and not can_send_quote_email(user, quote):
            return BaseResponse(success=False, message="Không có quyền xem báo giá này")
        return BaseResponse(success=True, data=quote_rule_evaluation_service.get_latest_evaluation(quote_id))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


# ─────────────────────────────────────────────────────────────────────────
# Rule engine duyet bao gia (migration 091, DA APPLY - bang dang rong, chua
# co rule-set nao, xem readonly_check_migration_090_092.py). GET active mo
# cho MOI nguoi dang nhap (Member xem ket qua/nguong nhung khong sua duoc).
# PUT active CHI Admin (can_manage_quote_approval_rules, 403 that).
# ─────────────────────────────────────────────────────────────────────────
quote_approval_rules_router = APIRouter()


class QuoteApprovalRuleInput(BaseModel):
    ruleType: str
    thresholdValue: float
    isRequired: bool = True
    isActive: bool = True


class QuoteApprovalRuleSetSaveRequest(BaseModel):
    rules: list[QuoteApprovalRuleInput]
    autoApproveEnabled: bool = False
    idempotencyKey: str


@quote_approval_rules_router.get("/active")
def quote_approval_rules_get_active(user: dict = Depends(get_current_user)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=quote_rule_evaluation_service.get_active_rule_set_for_api())
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_approval_rules_router.put("/active")
def quote_approval_rules_save_active(payload: QuoteApprovalRuleSetSaveRequest, user: dict = Depends(get_current_user)) -> BaseResponse:
    if not can_manage_quote_approval_rules(user):
        raise HTTPException(status_code=403, detail="Chỉ Admin hoặc Leader mới được cấu hình quy tắc phê duyệt")
    try:
        rules_input = [r.model_dump() for r in payload.rules]
        data = quote_rule_evaluation_service.save_rule_set(rules_input, payload.autoApproveEnabled, user.get("id"), payload.idempotencyKey)
        return BaseResponse(success=True, message="Đã lưu quy tắc phê duyệt", data=data)
    except quote_rule_evaluation_service.RuleValidationError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))


@quote_email_provider_router.get("/audit-log")
def email_provider_get_audit_log(user: dict = Depends(require_quote_email_manager)) -> BaseResponse:
    try:
        return BaseResponse(success=True, data=email_provider_service.get_audit_log())
    except Exception as e:
        return BaseResponse(success=False, message=_safe_error_message(e))
