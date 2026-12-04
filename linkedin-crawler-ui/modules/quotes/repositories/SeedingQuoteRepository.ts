import { API_BASE_URL, API_KEY } from '@/lib/env';
import { SESSION_EXPIRED_MESSAGE, handleSessionExpired } from '@/lib/session-expiry';
import type {
  CreateIssuerCompanyInput,
  CreateQuoteFormInput,
  CreateQuoteInput,
  IssuerCompany,
  Quote,
  QuoteActivityLogEntry,
  QuoteForm,
  QuoteAccessSuggestion,
  QuoteHandoffChecklist,
  QuotePhase,
  QuoteProcessingStage,
  QuoteTelegramLog,
  QuoteVersionResult,
  QuotesByPhaseResult,
  UpdateIssuerCompanyInput,
  UpdateQuoteFormInput,
  UpdateQuoteHandoffChecklistInput,
  UpdateQuoteInput,
} from '../types';
import type { QuoteRepository, SystemExchangeRate } from './QuoteRepository';
import type { ServiceCatalogOptions } from '../../service-catalog/types';
import { notifyDealsChanged } from '@/modules/crm/utils/dealSync';

type ApiResponse<T> = {
  success?: boolean;
  message?: string;
  data?: T;
};

/** Section 5 - Admin duyet ngoai le theo version. Backend tra
 * message === 'quote_requires_exception_reason' (KHONG phai loi chung
 * chung) khi Rule Engine gan nhat cua quote nay khong dat VA chua co
 * exception_reason - FE bat throw nay de MO modal "Phê duyệt ngoại lệ" thay
 * vi hien alert loi. `evaluation` la snapshot ket qua rule (result/details)
 * de modal hien ro dang chan vi ly do gi. */
export class QuoteApprovalRequiresExceptionError extends Error {
  evaluation: { result?: string; details?: unknown } | null;
  constructor(evaluation: { result?: string; details?: unknown } | null) {
    super('quote_requires_exception_reason');
    this.name = 'QuoteApprovalRequiresExceptionError';
    this.evaluation = evaluation;
  }
}

/** "Giới hạn xem link báo giá bằng Email hoặc Số điện thoại" (migration 118,
 * thay thế QuotePublicEmailRequiredError cũ chỉ hỗ trợ email) - PublicQuotePage
 * bắt lỗi này để hiện ĐÚNG màn hình xác minh theo `method` đang bật ('email'
 * hoặc 'phone'), không bao giờ hiện cả 2. `invalid` = true nghĩa là đã nhập
 * nhưng không nằm trong danh sách cho phép (khác với false = chưa nhập lần nào). */
export class QuotePublicVerificationRequiredError extends Error {
  method: 'email' | 'phone';
  invalid: boolean;
  constructor(method: 'email' | 'phone', invalid: boolean) {
    super(invalid ? `quote_public_${method}_not_allowed` : `quote_public_${method}_required`);
    this.name = 'QuotePublicVerificationRequiredError';
    this.method = method;
    this.invalid = invalid;
  }
}

type QuoteItemPayload = {
  row_type?: 'section' | 'item';
  description: string;
  service_description: string | null;
  warranty_scope: string | null;
  unit?: string;
  quantity: number;
  unit_price: number | null;
  discount_percent: number;
  discount_amount?: number | null;
  vat_rate: number;
  /** Chi gui khi item.excelLocked (xem QuoteItem.excelLocked trong types/index.ts) -
   * gia tri VAT literal lay tu Excel luc Import, BE chi tin khi quote co
   * data.excelImport (xem allow_vat_amount_override trong supabase_quote_service.py). */
  vat_amount?: number;
  children: QuoteItemPayload[];
  catalog_item_id?: string | null;
  bundle_snapshot?: unknown | null;
  list_price_usd?: number | null;
  unit_price_usd?: number | null;
  exchange_rate?: number | null;
  unit_price_vnd?: number | null;
  cost_price?: number | null;
  markup_percent?: number | null;
  cost_not_applicable?: boolean;
  price_book_item_id?: string | null;
  price_book_version_id?: string | null;
  price_book_snapshot?: unknown | null;
  cost_override_reason?: string | null;
  cost_override_by?: string | null;
  cost_override_at?: string | null;
  cost_price_original?: number | null;
  cost_price_vnd?: number | null;
  billing_cycle?: string | null;
  billing_term_months?: number | null;
  catalog_monthly_price_vnd?: number | null;
  catalog_annual_commit_monthly_price_vnd?: number | null;
};

function getDefaultHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['X-API-Key'] = API_KEY;
  return headers;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    credentials: 'include',
    headers: getDefaultHeaders(),
    ...options,
  });
  const body = (await res.json()) as ApiResponse<T> & { detail?: string };
  if (!res.ok) {
    if (res.status === 401) { handleSessionExpired(); throw new Error(SESSION_EXPIRED_MESSAGE); }
    // FastAPI HTTPException (403/422 that - vd require_quote_email_manager,
    // RuleValidationError) tra ve {"detail": "..."} thay vi {"message": "..."}
    // cua BaseResponse thuong dung trong file nay - doc ca 2 de khong hien
    // "Lỗi máy chủ (403)" chung chung khi that ra da co ly do ro rang.
    throw new Error(body.message || body.detail || `Lỗi máy chủ (${res.status})`);
  }
  if (body.success === false) {
    if (body.message === 'quote_requires_exception_reason') {
      const evaluation = (body.data as { evaluation?: { result?: string; details?: unknown } } | undefined)?.evaluation;
      throw new QuoteApprovalRequiresExceptionError(evaluation || null);
    }
    const gateData = body.data as { requiresVerification?: boolean; method?: 'email' | 'phone'; invalid?: boolean } | undefined;
    if (gateData?.requiresVerification && gateData.method) {
      throw new QuotePublicVerificationRequiredError(gateData.method, Boolean(gateData.invalid));
    }
    throw new Error(body.message || 'Không thực hiện được yêu cầu báo giá.');
  }
  return body.data as T;
}

function toCreateFormPayload(input: CreateQuoteFormInput) {
  return {
    name: input.name,
    description: input.description,
    status: input.status,
    layout_type: input.layoutType,
    schema_version: input.schemaVersion,
    schema_json: input.schemaJson,
    issuer_company_id: optionalUuid(input.issuerCompanyId),
  };
}

function toUpdateFormPayload(input: UpdateQuoteFormInput) {
  return {
    name: input.name,
    description: input.description,
    status: input.status,
    layout_type: input.layoutType,
    schema_version: input.schemaVersion,
    schema_json: input.schemaJson,
    issuer_company_id: optionalUuid(input.issuerCompanyId),
  };
}

function toIssuerCompanyPayload(input: CreateIssuerCompanyInput | UpdateIssuerCompanyInput) {
  return {
    code: input.code,
    legal_name: input.legalName,
    brand_name: input.brandName,
    address: input.address,
    contact_name: input.contactName,
    // Chi gui key nay khi caller THAT SU co truyen (!== undefined) - optionalUuid() bien undefined thanh null, neu
    // luon gui se lam cac noi CHI sua 1 vai truong (vd toggleStatus() chi gui {status}, IssuerInlineEditor chi gui
    // legalName/taxCode/address/phone/email) VO TINH xoa mat Chuc vu da chon moi lan luu (JSON.stringify giu key co
    // gia tri null nhung bo key co gia tri undefined).
    position_category_id: input.positionCategoryId !== undefined ? optionalUuid(input.positionCategoryId) : undefined,
    phone: input.phone,
    email: input.email,
    website: input.website,
    tax_code: input.taxCode,
    logo_url: input.logoUrl,
    default_quote_form_id: optionalUuid(input.defaultQuoteFormId),
    status: input.status,
    sort_order: input.sortOrder,
    payment_terms: input.paymentTerms,
  };
}

function toCreateQuotePayload(input: CreateQuoteInput) {
  const payload: Record<string, unknown> = {
    deal_id: input.dealId,
    quote_form_id: input.quoteFormId,
    data: input.data,
    items: (input.items || []).map(toQuoteItemPayload),
    quote_type_codes: input.quoteTypeCodes ?? [],
  };
  if (input.issuerCompanyId) payload.issuer_company_id = input.issuerCompanyId;
  if (input.projectId) payload.project_id = input.projectId;
  if (input.slaDueAt) payload.sla_due_at = input.slaDueAt;
  if (input.currency) payload.currency = input.currency;
  if (input.exchangeRate) payload.exchange_rate = input.exchangeRate;
  if (input.priceMode) payload.price_mode = input.priceMode;
  return payload;
}

function optionalUuid(value: string | null | undefined): string | null {
  const text = String(value || '').trim();
  return text || null;
}

function toUpdateQuotePayload(input: UpdateQuoteInput) {
  // BUG THAT DA GAP (data loss): backend (quotes_update, routers/quote.py)
  // dung `model_fields_set` de phan biet "khong gui field nay" (giu nguyen
  // gia tri cu) voi "gui null CO Y" (xoa gia tri) - CHI cho rieng project_id
  // va sla_due_at. Truoc day ham nay LUON gui ca 2 key nay (`?? null`) du
  // caller (vd persistQuote() khi luu hang muc, handoffToPricing() khi bam
  // "Bàn giao xử lý giá") khong he dinh doi chung - khien MOI LAN luu hang
  // muc/gia von/markup deu VO TINH xoa sach SLA/Du an da dat truoc do (nguoi
  // dung bao "truoc do da dat SLA r ma sao lai chua dat" - dung nguyen nhan
  // nay). CHI dua project_id/sla_due_at vao payload khi caller THAT SU co
  // truyen field do (dung 'in' de phan biet "khong truyen" voi "truyen null
  // co y" - vd updateQuoteProject('') truyen projectId='' CO Y de bo gan).
  const payload: Record<string, unknown> = {
    data: input.data,
    items: input.items?.map(toQuoteItemPayload),
  };
  if ('issuerCompanyId' in input) payload.issuer_company_id = optionalUuid(input.issuerCompanyId);
  // "Mẫu ăn theo Đơn vị phát hành" (feedback 2026-09-24) - CHI gui khi caller
  // that su truyen quoteFormId (doi mau that su), KHONG dung `?? null` nhu
  // issuer_company_id o tren vi backend (QuoteUpdateRequest) dung exclude_none
  // mac dinh - gui null se bi bo qua (khong doi), khong can tri-state nhu
  // project_id/sla_due_at.
  if (optionalUuid(input.quoteFormId)) payload.quote_form_id = optionalUuid(input.quoteFormId);
  if ('projectId' in input) payload.project_id = optionalUuid(input.projectId);
  if ('overallDiscountPercent' in input) payload.overall_discount_percent = input.overallDiscountPercent ?? null;
  if ('slaDueAt' in input) payload.sla_due_at = input.slaDueAt ?? null;
  if ('quoteTypeCodes' in input) payload.quote_type_codes = input.quoteTypeCodes ?? [];
  if (input.currency) payload.currency = input.currency;
  if (input.exchangeRate) payload.exchange_rate = input.exchangeRate;
  if ('priceMode' in input && input.priceMode) payload.price_mode = input.priceMode;
  return payload;
}

function toQuoteItemPayload(item: NonNullable<CreateQuoteInput['items']>[number]): QuoteItemPayload {
  return {
    row_type: item.rowType === 'section' ? 'section' : 'item',
    description: item.description ?? '',
    service_description: item.serviceDescription ?? null,
    warranty_scope: item.warrantyScope?.trim() || null,
    unit: item.unit,
    quantity: item.quantity,
    unit_price: item.unitPrice ?? null,
    discount_percent: item.discountPercent ?? 0,
    discount_amount: item.discountAmount ?? null,
    vat_rate: item.vatRate,
    ...(item.excelLocked && item.vatAmount != null ? { vat_amount: item.vatAmount } : {}),
    children: (item.children || []).map(toQuoteItemPayload),
    catalog_item_id: optionalUuid(item.catalogItemId),
    bundle_snapshot: item.bundleSnapshot ?? null,
    list_price_usd: item.listPriceUsd ?? null,
    unit_price_usd: item.unitPriceUsd ?? null,
    exchange_rate: item.exchangeRate ?? null,
    unit_price_vnd: item.unitPriceVnd ?? null,
    cost_price: item.costPrice ?? null,
    markup_percent: item.markupPercent ?? null,
    cost_not_applicable: item.costNotApplicable ?? false,
    price_book_item_id: optionalUuid(item.priceBookItemId),
    price_book_version_id: optionalUuid(item.priceBookVersionId),
    price_book_snapshot: item.priceBookSnapshot ?? null,
    cost_override_reason: item.costOverrideReason ?? null,
    cost_override_by: optionalUuid(item.costOverrideBy),
    cost_override_at: item.costOverrideAt ?? null,
    cost_price_original: item.costPriceOriginal ?? null,
    cost_price_vnd: item.costPriceVnd ?? null,
    billing_cycle: item.billingCycle ?? null,
    billing_term_months: item.billingTermMonths ?? null,
    catalog_monthly_price_vnd: item.catalogMonthlyPriceVnd ?? null,
    catalog_annual_commit_monthly_price_vnd: item.catalogAnnualCommitMonthlyPriceVnd ?? null,
  };
}

export class SeedingQuoteRepository implements QuoteRepository {
  async getForms(): Promise<QuoteForm[]> {
    return apiFetch<QuoteForm[]>('/api/all-platform/quote-forms?status=active');
  }

  async getForm(id: string): Promise<QuoteForm> {
    return apiFetch<QuoteForm>(`/api/all-platform/quote-forms/${encodeURIComponent(id)}`);
  }

  async getPublicForm(token: string): Promise<QuoteForm> {
    return apiFetch<QuoteForm>(`/api/all-platform/quote-forms/public/${encodeURIComponent(token)}`);
  }

  async createForm(input: CreateQuoteFormInput): Promise<QuoteForm> {
    return apiFetch<QuoteForm>('/api/all-platform/quote-forms', {
      method: 'POST',
      body: JSON.stringify(toCreateFormPayload(input)),
    });
  }

  async updateForm(id: string, input: UpdateQuoteFormInput): Promise<QuoteForm> {
    return apiFetch<QuoteForm>(`/api/all-platform/quote-forms/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(toUpdateFormPayload(input)),
    });
  }

  async deleteForm(id: string): Promise<{ deleted: boolean; archived: boolean; form?: QuoteForm }> {
    return apiFetch(`/api/all-platform/quote-forms/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async duplicateForm(id: string): Promise<QuoteForm> {
    return apiFetch<QuoteForm>(`/api/all-platform/quote-forms/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
    });
  }

  async shareForm(id: string, enabled = true): Promise<QuoteForm> {
    return apiFetch<QuoteForm>(
      `/api/all-platform/quote-forms/${encodeURIComponent(id)}/share?enabled=${enabled ? 'true' : 'false'}`,
      { method: 'POST' }
    );
  }

  async getQuotes(params?: { dealId?: string }): Promise<Quote[]> {
    const qs = params?.dealId ? `?deal_id=${encodeURIComponent(params.dealId)}` : '';
    return apiFetch<Quote[]>(`/api/all-platform/quotes${qs}`);
  }

  /** Quote Center THAT (backend gom theo version_chain_id + loc/dem/phan
   * trang/tim kiem TOAN BO o server, xem list_quotes_by_phase()) - KHONG
   * load het roi loc client-side nua. phase=undefined nghia la tab "Tất cả".
   * Moi filter (customer/project/owner/team/mine/thoi gian) ap dung TRUOC
   * pagination o backend - khong con bug "loc tren 1 trang da tra ve". */
  async getQuotesByPhase(params: {
    phase?: QuotePhase;
    search?: string;
    customerId?: string;
    projectId?: string;
    ownerId?: string;
    /** Loc rieng theo Presale (technical_owner_id)/Sale (quote_owner_id) -
     * backend GET /quotes/by-phase da ho tro san 2 tham so nay tach biet
     * voi `owner_id` gop chung (xem quotes_list_by_phase, supabase_quote_service.py). */
    technicalOwnerId?: string;
    quoteOwnerId?: string;
    mine?: boolean;
    teamId?: string;
    dateFrom?: string;
    dateTo?: string;
    /** Section 7 - KPI SLA Quote Center, loc TRUOC pagination o backend. */
    sla?: 'overdue' | 'due_soon';
    /** "Loai bao gia" (migration 112) - code cua crm_quote_type, nhieu gia
     * tri = OR; '__unclassified__' = chua gan Loai bao gia nao. */
    quoteTypes?: string[];
    page?: number;
    pageSize?: number;
  }): Promise<QuotesByPhaseResult> {
    const qs = new URLSearchParams();
    if (params.phase) qs.set('phase', params.phase);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.customerId) qs.set('customer_id', params.customerId);
    if (params.projectId) qs.set('project_id', params.projectId);
    if (params.ownerId) qs.set('owner_id', params.ownerId);
    if (params.technicalOwnerId) qs.set('technical_owner_id', params.technicalOwnerId);
    if (params.quoteOwnerId) qs.set('quote_owner_id', params.quoteOwnerId);
    if (params.mine) qs.set('mine', 'true');
    if (params.teamId) qs.set('team_id', params.teamId);
    if (params.dateFrom) qs.set('date_from', params.dateFrom);
    if (params.dateTo) qs.set('date_to', params.dateTo);
    if (params.sla) qs.set('sla', params.sla);
    (params.quoteTypes || []).forEach(code => qs.append('quote_type', code));
    qs.set('page', String(params.page || 1));
    qs.set('page_size', String(params.pageSize || 10));
    return apiFetch<QuotesByPhaseResult>(`/api/all-platform/quotes/by-phase?${qs.toString()}`);
  }

  async getQuote(id: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(id)}`);
  }

  async getPublicQuote(token: string, email?: string, phone?: string): Promise<Quote> {
    const qs = new URLSearchParams();
    if (email) qs.set('email', email);
    if (phone) qs.set('phone', phone);
    const qsStr = qs.toString();
    return apiFetch<Quote>(`/api/all-platform/quotes/public/${encodeURIComponent(token)}${qsStr ? `?${qsStr}` : ''}`);
  }

  /** "Giới hạn xem link báo giá bằng Email hoặc Số điện thoại" (migration 118) -
   * đổi chế độ giới hạn xem link công khai của 1 quote cụ thể: 'none'/'email'/'phone'. */
  async setPublicAccessRestriction(
    quoteId: string,
    mode: 'none' | 'email' | 'phone',
    allowedEmails: string[],
    allowedPhones: string[]
  ): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/public-access-restriction`, {
      method: 'PUT',
      body: JSON.stringify({ mode, allowed_emails: allowedEmails, allowed_phones: allowedPhones }),
    });
  }

  /** Goi y Email/SDT cho "Giới hạn theo Email/SĐT" (lay tu Khach hang/Nguoi
   * lien he/Sale/Presale cua CHINH bao gia nay, khong go tay) - xem
   * supabase_quote_service.get_access_suggestions(). */
  async getAccessSuggestions(quoteId: string): Promise<QuoteAccessSuggestion[]> {
    return apiFetch<QuoteAccessSuggestion[]>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/access-suggestions`);
  }

  /** Nút "Lưu" ở toolbar in trên QuoteDetailPage (trang nội bộ đã đăng nhập)
   * - xem QuoteRepository.ts. */
  async updatePrintLayoutPrefs(
    quoteId: string,
    orientation: 'portrait' | 'landscape',
    columnWidths: Record<string, number>
  ): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/print-layout-prefs`, {
      method: 'PUT',
      body: JSON.stringify({ orientation, column_widths: columnWidths }),
    });
  }

  /** Nút "Lưu" trên trang public /baogia/{token} (PublicQuotePage) - chỉ đọc
   * quyền, xem QuoteRepository.ts. */
  async getQuoteEditPermission(quoteId: string): Promise<{ canEdit: boolean }> {
    return apiFetch<{ canEdit: boolean }>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/edit-permission`);
  }

  async createQuote(input: CreateQuoteInput): Promise<Quote> {
    return apiFetch<Quote>('/api/all-platform/quotes', {
      method: 'POST',
      body: JSON.stringify(toCreateQuotePayload(input)),
    });
  }

  async updateQuote(id: string, input: UpdateQuoteInput): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(toUpdateQuotePayload(input)),
    });
  }

  async deleteQuote(id: string): Promise<void> {
    await apiFetch<unknown>(`/api/all-platform/quotes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  /** Xoa MEM nhieu bao gia 1 lan (Admin khoi phuc duoc). includeVersions=true:
   * xoa ca chuoi version cua moi id (thao tac "Xoá báo giá" o danh sach);
   * false: chi xoa dung id (xoa rieng 1 version). */
  async bulkDeleteQuotes(ids: string[], includeVersions: boolean): Promise<{ deletedIds: string[]; failed: Array<{ quoteId: string; message: string }> }> {
    const data = await apiFetch<{ deleted_ids?: string[]; failed?: Array<{ quote_id: string; message: string }> }>(
      '/api/all-platform/quotes/bulk-delete',
      { method: 'POST', body: JSON.stringify({ quote_ids: ids, include_versions: includeVersions }) },
    );
    return {
      deletedIds: data?.deleted_ids || [],
      failed: (data?.failed || []).map(f => ({ quoteId: f.quote_id, message: f.message })),
    };
  }

  async approveQuote(id: string, exceptionReason?: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ exception_reason: exceptionReason || null }),
    });
  }

  async updateAndApproveQuote(id: string, input: UpdateQuoteInput, exceptionReason?: string): Promise<Quote> {
    const qs = exceptionReason ? `?exception_reason=${encodeURIComponent(exceptionReason)}` : '';
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(id)}/update-and-approve${qs}`, {
      method: 'POST',
      body: JSON.stringify(toUpdateQuotePayload(input)),
    });
  }

  async createQuoteVersion(id: string): Promise<QuoteVersionResult> {
    return apiFetch<QuoteVersionResult>(`/api/all-platform/quotes/${encodeURIComponent(id)}/create-version`, {
      method: 'POST',
    });
  }

  async getQuoteVersions(id: string): Promise<Quote[]> {
    return apiFetch<Quote[]>(`/api/all-platform/quotes/${encodeURIComponent(id)}/versions`);
  }

  async getFormCatalogLinks(formId: string): Promise<string[]> {
    return apiFetch<string[]>(`/api/all-platform/quote-forms/${encodeURIComponent(formId)}/catalog-links`);
  }

  async setFormCatalogLinks(formId: string, catalogItemIds: string[]): Promise<string[]> {
    return apiFetch<string[]>(`/api/all-platform/quote-forms/${encodeURIComponent(formId)}/catalog-links`, {
      method: 'PUT',
      body: JSON.stringify({ catalog_item_ids: catalogItemIds }),
    });
  }

  async getServiceCatalogOptions(formId: string): Promise<ServiceCatalogOptions> {
    return apiFetch<ServiceCatalogOptions>(
      `/api/all-platform/quotes/service-catalog-options?formId=${encodeURIComponent(formId)}`
    );
  }

  async getExchangeRate(): Promise<SystemExchangeRate> {
    return apiFetch<SystemExchangeRate>('/api/all-platform/quotes/exchange-rate');
  }

  async refreshExchangeRate(): Promise<SystemExchangeRate> {
    return apiFetch<SystemExchangeRate>('/api/all-platform/quotes/exchange-rate/refresh', { method: 'POST' });
  }

  async setExchangeRate(rate: number, note?: string): Promise<SystemExchangeRate> {
    return apiFetch<SystemExchangeRate>('/api/all-platform/quotes/exchange-rate', {
      method: 'PUT',
      body: JSON.stringify({ rate, note: note ?? null }),
    });
  }

  async parseExcelImport(file: File, customerId?: string | null): Promise<any> {
    const form = new FormData();
    form.append('file', file);
    if (customerId) form.append('customer_id', customerId);
    const headers: Record<string, string> = {};
    if (API_KEY) headers['X-API-Key'] = API_KEY;
    const res = await fetch(`${API_BASE_URL}/api/all-platform/quotes/import-excel/parse`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: form,
    });
    const body = (await res.json()) as ApiResponse<any> & { detail?: string };
    if (!res.ok) {
      if (res.status === 401) { handleSessionExpired(); throw new Error(SESSION_EXPIRED_MESSAGE); }
      throw new Error(body.detail || body.message || `Lỗi import Excel (${res.status})`);
    }
    if (body.success === false) throw new Error(body.message || 'Import Excel thất bại');
    return body.data;
  }

  async refreshExcelFullSheets(quoteId: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${quoteId}/import-excel/refresh-full-sheets`, { method: 'POST' });
  }

  async cleanupExcelImportFiles(urls: string[]): Promise<void> {
    if (urls.length === 0) return;
    try {
      await apiFetch('/api/all-platform/quotes/import-excel/cleanup', {
        method: 'POST',
        body: JSON.stringify({ urls }),
      });
    } catch {
      // Best-effort - khong throw, chi don rac Storage.
    }
  }

  async getIssuerCompanies(includeInactive = false): Promise<IssuerCompany[]> {
    return apiFetch<IssuerCompany[]>(
      `/api/all-platform/quotes/issuer-companies${includeInactive ? '?include_inactive=true' : ''}`
    );
  }

  async createIssuerCompany(input: CreateIssuerCompanyInput): Promise<IssuerCompany> {
    return apiFetch<IssuerCompany>('/api/all-platform/quotes/issuer-companies', {
      method: 'POST',
      body: JSON.stringify(toIssuerCompanyPayload(input)),
    });
  }

  async updateIssuerCompany(id: string, input: UpdateIssuerCompanyInput): Promise<IssuerCompany> {
    return apiFetch<IssuerCompany>(`/api/all-platform/quotes/issuer-companies/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(toIssuerCompanyPayload(input)),
    });
  }

  async sendQuoteTelegram(quoteId: string): Promise<QuoteTelegramLog> {
    return apiFetch<QuoteTelegramLog>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/send-telegram`, {
      method: 'POST',
    });
  }

  async getQuoteTelegramLog(quoteId: string): Promise<QuoteTelegramLog[]> {
    return apiFetch<QuoteTelegramLog[]>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/telegram-log`);
  }

  async setQuoteProcessingStage(quoteId: string, stage: QuoteProcessingStage): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/processing-stage`, {
      method: 'POST',
      body: JSON.stringify({ stage }),
    });
  }

  async assignQuoteOwners(
    quoteId: string,
    input: { technicalOwnerId?: string | null; quoteOwnerId?: string | null }
  ): Promise<Quote> {
    const payload: Record<string, string | null> = {};
    if ('technicalOwnerId' in input) payload.technical_owner_id = optionalUuid(input.technicalOwnerId);
    if ('quoteOwnerId' in input) payload.quote_owner_id = optionalUuid(input.quoteOwnerId);
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/owners`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getQuoteHandoffChecklist(quoteId: string): Promise<QuoteHandoffChecklist> {
    return apiFetch<QuoteHandoffChecklist>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/handoff-checklist`);
  }

  async saveQuoteHandoffChecklist(
    quoteId: string,
    input: UpdateQuoteHandoffChecklistInput
  ): Promise<QuoteHandoffChecklist> {
    return apiFetch<QuoteHandoffChecklist>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/handoff-checklist`, {
      method: 'PUT',
      body: JSON.stringify({
        scope_confirmed: input.scopeConfirmed,
        scope_note: input.scopeNote ?? null,
        cost_confirmed: input.costConfirmed,
        cost_note: input.costNote ?? null,
        timeline_confirmed: input.timelineConfirmed,
        timeline_note: input.timelineNote ?? null,
        assumption_confirmed: input.assumptionConfirmed,
        assumption_note: input.assumptionNote ?? null,
        handoff_note: input.handoffNote ?? null,
      }),
    });
  }

  async getQuoteActivityLog(quoteId: string): Promise<QuoteActivityLogEntry[]> {
    return apiFetch<QuoteActivityLogEntry[]>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/activity-log`);
  }

  async logQuoteVersionReason(quoteId: string, reason: string): Promise<QuoteActivityLogEntry[]> {
    return apiFetch<QuoteActivityLogEntry[]>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/version-reason`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  // ── Phase 1/3 lifecycle (migration 087/089) ──────────────────────────────

  async cancelQuote(quoteId: string, reason: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async getLostReasons(): Promise<Array<{ code: string; label: string }>> {
    return apiFetch<Array<{ code: string; label: string }>>('/api/all-platform/quotes/lost-reasons');
  }

  async markQuoteLost(
    quoteId: string,
    payload: { reason: string; reasonOther?: string; note?: string },
  ): Promise<{ quote: Quote; dealOut: { changed: boolean; message?: string } }> {
    return apiFetch(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/mark-lost`, {
      method: 'POST',
      body: JSON.stringify({ reason: payload.reason, reason_other: payload.reasonOther || null, note: payload.note || null }),
    });
  }

  async revokePublicQuote(quoteId: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/revoke-public`, {
      method: 'POST',
    });
  }

  /** "Mở lại link báo giá" - chieu nguoc cua revokePublicQuote() (truoc day
   * CHUA co, chi co "Khoá link" ma khong the mo lai). */
  async enablePublicQuote(quoteId: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/enable-public`, {
      method: 'POST',
    });
  }

  async softDeleteQuote(quoteId: string, reason?: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/soft-delete`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason ?? null }),
    });
  }

  async restoreQuote(quoteId: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/restore`, {
      method: 'POST',
    });
  }

  async requestQuoteChanges(quoteId: string, targetStage: 'technical' | 'pricing', reason: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/request-changes`, {
      method: 'POST',
      body: JSON.stringify({ target_stage: targetStage, reason }),
    });
  }

  async publishQuote(quoteId: string): Promise<Quote> {
    return apiFetch<Quote>(`/api/all-platform/quotes/${encodeURIComponent(quoteId)}/publish`, {
      method: 'POST',
    });
  }

  async getQuoteRecipientSuggestion(quoteId: string) {
    return apiFetch<{ name: string | null; email: string | null; source: string | null }>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/recipient-suggestion`
    );
  }

  async getQuoteSendAvailability(quoteId: string) {
    return apiFetch<{ available: boolean; reason: string | null }>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/send-availability`
    );
  }

  async getQuoteDeliveryLog(quoteId: string) {
    return apiFetch<import('./QuoteRepository').QuoteDeliveryLogEntry[]>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/delivery-log`
    );
  }

  async getActiveQuoteApprovalRuleSet() {
    return apiFetch<import('./QuoteRepository').QuoteApprovalRuleSet | null>(
      `/api/all-platform/quote-approval-rules/active`
    );
  }

  async saveQuoteApprovalRuleSet(input: import('./QuoteRepository').SaveQuoteApprovalRuleSetInput) {
    return apiFetch<import('./QuoteRepository').QuoteApprovalRuleSet>(
      `/api/all-platform/quote-approval-rules/active`,
      {
        method: 'PUT',
        body: JSON.stringify({
          rules: input.rules.map(r => ({
            ruleType: r.ruleType,
            thresholdValue: r.thresholdValue,
            isRequired: r.isRequired ?? true,
            isActive: r.isActive ?? true,
          })),
          autoApproveEnabled: input.autoApproveEnabled,
          idempotencyKey: input.idempotencyKey,
        }),
      }
    );
  }

  async evaluateQuoteRules(quoteId: string) {
    return apiFetch<import('./QuoteRepository').QuoteRuleEvaluation | null>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/evaluate-rules`,
      { method: 'POST' }
    );
  }

  async getQuoteRuleEvaluation(quoteId: string) {
    return apiFetch<import('./QuoteRepository').QuoteRuleEvaluation | null>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/rule-evaluation`
    );
  }

  // ── Copy báo giá cross-workspace (2026-10-03, Phase 1 — chỉ Admin có
  // allowed_instances chứa workspace đích mới gọi được, backend tự chặn
  // 403/message rõ nếu không đủ quyền, xem cross_workspace_quote_service.py). ──

  async searchCrossWorkspaceCustomers(targetInstance: string, search: string) {
    const params = new URLSearchParams({ target_instance: targetInstance, search });
    return apiFetch<Array<{ id: string; customer_name: string; company_name?: string | null; phone?: string | null; email?: string | null }>>(
      `/api/all-platform/quotes/cross-workspace/customers?${params.toString()}`
    );
  }

  async createCrossWorkspaceCustomer(targetInstance: string, payload: { customer_name: string; company_name?: string; phone?: string; email?: string; tax_code?: string }) {
    return apiFetch<{ id: string; customer_name: string }>(
      `/api/all-platform/quotes/cross-workspace/customers`,
      { method: 'POST', body: JSON.stringify({ targetInstance, ...payload }) }
    );
  }

  async listCrossWorkspaceProjects(targetInstance: string, targetCustomerId: string) {
    const params = new URLSearchParams({ target_instance: targetInstance, target_customer_id: targetCustomerId });
    return apiFetch<Array<{ id: string; name: string; project_code?: string | null }>>(
      `/api/all-platform/quotes/cross-workspace/projects?${params.toString()}`
    );
  }

  async listCrossWorkspaceDeals(targetInstance: string, targetCustomerId: string, targetProjectId?: string | null) {
    const params = new URLSearchParams({ target_instance: targetInstance, target_customer_id: targetCustomerId });
    if (targetProjectId) params.set('target_project_id', targetProjectId);
    return apiFetch<Array<{ id: string; customer_name?: string | null; company_name?: string | null; deal_stage?: string | null; project_id?: string | null }>>(
      `/api/all-platform/quotes/cross-workspace/deals?${params.toString()}`
    );
  }

  async createCrossWorkspaceDeal(targetInstance: string, targetCustomerId: string, payload: { dealName?: string; targetProjectId?: string | null; dealStage?: string }) {
    return apiFetch<{ id: string; customer_name?: string | null; company_name?: string | null; deal_stage?: string | null; project_id?: string | null }>(
      `/api/all-platform/quotes/cross-workspace/deals`,
      { method: 'POST', body: JSON.stringify({ targetInstance, targetCustomerId, ...payload }) }
    );
  }

  async listCrossWorkspaceContacts(targetInstance: string, targetCustomerId: string) {
    const params = new URLSearchParams({ target_instance: targetInstance, target_customer_id: targetCustomerId });
    return apiFetch<Array<{ id: string; name: string; phone?: string | null; email?: string | null }>>(
      `/api/all-platform/quotes/cross-workspace/contacts?${params.toString()}`
    );
  }

  async copyQuoteToWorkspace(quoteId: string, targetInstance: string, targetCustomerId: string, targetDealId: string, targetContactId?: string | null) {
    return apiFetch<Quote>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/copy-cross-workspace`,
      { method: 'POST', body: JSON.stringify({ targetInstance, targetCustomerId, targetDealId, targetContactId: targetContactId || null }) }
    );
  }

  async moveQuoteInWorkspace(quoteId: string, targetCustomerId: string, targetDealId: string, targetContactId?: string | null) {
    return apiFetch<Quote>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/move-in-workspace`,
      { method: 'POST', body: JSON.stringify({ targetCustomerId, targetDealId, targetContactId: targetContactId || null }) }
    );
  }

  async sendQuoteEmail(quoteId: string, input: import('./QuoteRepository').SendQuoteEmailInput) {
    return apiFetch<import('./QuoteRepository').QuoteDeliveryLogEntry>(
      `/api/all-platform/quotes/${encodeURIComponent(quoteId)}/send`,
      {
        method: 'POST',
        body: JSON.stringify({
          recipient_name: input.recipientName ?? null,
          recipient_email: input.recipientEmail,
          recipient_source: input.recipientSource ?? null,
          subject: input.subject ?? null,
          message: input.message ?? '',
          attach_pdf: Boolean(input.attachPdf),
          idempotency_key: input.idempotencyKey,
        }),
      }
    );
  }
}

export const seedingQuoteRepository = new SeedingQuoteRepository();

// Sau moi thao tac DOI bao gia/hop dong thanh cong: backend da tu cap nhat stage cua Deal -> bao cac man hinh tai lai tu du lieu that.
for (const method of ['createQuote', 'deleteQuote', 'approveQuote', 'createQuoteVersion', 'cancelQuote', 'softDeleteQuote', 'restoreQuote'] as const) {
  const proto = SeedingQuoteRepository.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = proto[method];
  proto[method] = async function (this: unknown, ...args: unknown[]) {
    const result = await original.apply(this, args);
    notifyDealsChanged();
    return result;
  };
}
