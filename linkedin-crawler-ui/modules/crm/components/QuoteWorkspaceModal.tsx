'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { API_BASE_URL, API_KEY, IS_STANDALONE_CRM, CURRENT_WORKSPACE_INSTANCE } from '@/lib/env';
import { seedingQuoteRepository, QuoteApprovalRequiresExceptionError, QuoteDocumentRenderer, QuotePrintLayoutSaveButton, buildPublicQuoteUrl } from '@/modules/quotes';
import { CRM_INSTANCE } from '@/modules/quotes/utils/publicQuoteUrl';
import type { Quote, QuoteActivityLogEntry, QuoteHandoffChecklist, QuoteItem, QuoteProcessingStage, QuoteApprovalRuleSet, QuoteApprovalRuleType, QuoteRuleEvaluation, QuoteDeliveryLogEntry, QuoteForm, QuoteData, IssuerCompany, QuoteAccessSuggestion, QuoteExcelImportSnapshot } from '@/modules/quotes';
import type { ContactOption } from './dealHydration';
import { applyIssuerCompanySnapshot, applyIssuerPaymentTermsSnapshot } from '../integrations/quotes/types';
import type { AppUser } from '@/types/unified.types';
import { canApproveQuote, canEditQuoteCost, canEditQuotePricingFields, canWriteDeal, getPackageText, getServicePackageText, SOURCE_OPTIONS, SERVICE_PACKAGE_OPTIONS, CRM_PACKAGE_OPTIONS, INDUSTRY_OPTIONS } from '../constants/crmConfig';
import { CurrencyInput } from '@/components/CurrencyInput';
import type { CrmUserOption, CrmCustomerRow, Deal } from '../types';
import type { ServiceCatalogItem } from '@/modules/service-catalog/types';
import { serviceCatalogRepository } from '@/modules/service-catalog/repositories/ServiceCatalogRepository';
import { priceBookZoneRepository, type PriceBookItem } from '@/modules/service-catalog/repositories/PriceBookZoneRepository';
import { previewPriceBookItem, formatVnd as formatPriceBookVnd, formatPercent as formatPriceBookPercent } from '@/modules/service-catalog/price-book-preview';
import { customerPriceFromMarkup, customerPriceFromTargetGrossMargin } from '@/modules/service-catalog/pricing-math';
import { CatalogPickerModal, type CatalogPickerListItem } from '@/modules/service-catalog/CatalogPickerModal';
import { useCatalogItemAdd } from '@/modules/service-catalog/useCatalogItemAdd';
import { QuickAddProductModal } from '@/modules/service-catalog/QuickAddProductModal';
import { QuickAddGroupModal } from '@/modules/service-catalog/QuickAddGroupModal';
import {
  formatDate,
  formatMoney as formatVndMoney,
  formatPercentTrim,
  initialsOf,
  quoteDisplayStatus,
  relativeTime,
} from '../utils/quoteDisplay';
import { ArrowDownToLine, Building2, CheckCircle2, ChevronDown, ChevronUp, Eye, FileSpreadsheet, FileText, GitBranchPlus, History, LayoutGrid, Link2, Mail, MapPin, Maximize2, Minimize2, Pencil, Phone, Plus, Printer, RectangleHorizontal, RectangleVertical, RotateCcw, Send, Trash2, User, X } from './icons';
import { usersService, projectsService, allPlatformCategoriesService, type QuoteBusinessRoleUser, type Project } from '@/services/all-platform.service';
import { computeQuoteSla } from '../utils/quoteSla';
import { SearchableSelect } from './SearchableSelect';
import { CustomerAddDrawer } from './CustomerAddDrawer';
import { CrmCategoryManageDrawer, CrmCategoryQuickModal, invalidateCrmCategoryCache } from './CrmCategorySelect';
import { seedingCrmRepository } from '../repositories/SeedingCrmRepository';
import { ProjectFormModal } from './ProjectFormModal';
import { CreateOpportunityDrawer } from './CreateOpportunityDrawer';
import { seedingContractRepository } from '@/modules/contracts/repositories/SeedingContractRepository';
import { CONTRACT_STATUS_LABELS } from '@/modules/contracts/constants/contractConfig';
import { ContractDetailPage } from '@/modules/contracts/components/ContractDetailPage';
import type { Contract } from '@/modules/contracts';
import { ConfirmModal } from './ConfirmModal';
import { ActionMenu } from './ActionMenu';
import { QuoteColumnVisibilityPicker } from '../integrations/quotes/QuoteColumnVisibilityPicker';
import { getCustomerDisplayFields, resolveVisibleCustomerFieldKeys, type CustomerDisplayField } from '@/modules/quotes/utils/quoteCustomerFields';
import type { QuoteDraft } from '../integrations/quotes/types';
import { CustomBlocksEditor } from '../integrations/quotes/CustomBlocksEditor';
import { PaymentPlanEditor } from '@/modules/quotes/components/PaymentPlanEditor';
import { formatQuoteMoney, normalizeQuoteCurrency, roundQuoteMoney, type QuoteCurrency } from '@/lib/currency';
import { describeSystemRate, fetchSystemUsdVndRateInfo } from '@/modules/service-catalog/useSystemExchangeRate';
import type { SystemExchangeRate } from '@/modules/quotes/repositories/QuoteRepository';
import { VND_FX, convertQuoteItemsCurrency, fromQuoteMoney, toQuoteMoney, type QuoteFx } from '@/modules/quotes/utils/quoteCurrency';
import { ACTIVITY_LABELS } from '@/modules/quotes/utils/quoteActivity';
import { calculateQuoteTotals, calculateOverallDiscountSummary, clampDiscountPercent, calculateItemAfterDiscount, calculateItemDiscount, calculateItemTotal, calculateItemSubtotal, calculateSectionTotal, billingTermMultiplier, type QuotePriceMode } from '@/modules/quotes/utils/quoteCalculations';
import { exportQuoteToExcel } from '@/modules/quotes/utils/quoteExcelExport';
import { paymentPlanAmounts, paymentPlanPercent } from '@/modules/quotes/utils/paymentPlan';
import type { BundleSnapshotComponent, BundleSnapshotValue, CustomBlock, PaymentPlanRow } from '@/modules/quotes/types';
import { QuoteOutcomeSection } from './QuoteOutcomeSection';
import { customerDisplay } from '../utils/customerNames';
import { ExcelImportSnapshotCard } from '@/modules/quotes/components/ExcelImportSnapshotCard';

/** 4 buoc THAT (Yeu cau bao gia/Thong tin ky thuat/Hoan thien gia ban/Cho
 * duyet-Phat hanh) - anh xa dung 1-1 voi `quotes.processing_stage` (migration
 * 085). KHONG phai Presale/Sale/CEO - he thong chi co Admin/Leader/Member +
 * Team Sale/Dev/MKT that (xem plan da xac nhan). */
const STAGE_ORDER: QuoteProcessingStage[] = ['request', 'technical', 'pricing', 'review'];
const STAGE_LABELS: Record<QuoteProcessingStage, string> = {
  request: 'Yêu cầu báo giá',
  technical: 'Thông tin kỹ thuật',
  pricing: 'Hoàn thiện giá bán',
  review: 'Chờ duyệt',
  // Khong hien nhu 1 step rieng tren stage bar (STAGE_ORDER van dung 4 buoc
  // theo dung HTML) - chi dung lam fallback text khi can, gia tri that hien
  // qua stageLabel() dua tren processingStage/status THAT (migration 087).
  ready_to_publish: 'Đã duyệt · Chưa phát hành',
  published: 'Đã phát hành',
};

type QuoteCustomerOption = {
  id: string;
  label: string;
  name?: string;
  companyName?: string;
  shortName?: string | null;
  customerCode?: string | null;
  phone?: string;
  email?: string;
  address?: string;
  taxCode?: string;
};

function appendBundleQuota(label: string, quota?: string | null): string {
  const cleanQuota = String(quota || '').trim();
  if (!cleanQuota) return label;
  if (label.toLowerCase().includes(cleanQuota.toLowerCase())) return label;
  return `${label} — ${cleanQuota}`;
}

function bundleSnapshotComponents(item: QuoteItem): BundleSnapshotComponent[] {
  const snapshot = item.bundleSnapshot as unknown;
  if (Array.isArray(snapshot)) return snapshot as BundleSnapshotComponent[];
  if (snapshot && typeof snapshot === 'object' && Array.isArray((snapshot as { components?: unknown }).components)) {
    return (snapshot as { components: BundleSnapshotComponent[] }).components;
  }
  return [];
}

function bundleSnapshotPricingMode(item: QuoteItem): 'fixed' | 'auto' {
  const snapshot = item.bundleSnapshot as unknown;
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && (snapshot as { pricingMode?: unknown }).pricingMode === 'auto') {
    return 'auto';
  }
  return 'fixed';
}

function bundleSnapshotTargetGm(item: QuoteItem): number {
  const snapshot = item.bundleSnapshot as unknown;
  const fromSnapshot = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? Number((snapshot as { targetGrossMarginPercent?: unknown }).targetGrossMarginPercent)
    : NaN;
  if (Number.isFinite(fromSnapshot) && fromSnapshot >= 0 && fromSnapshot < 100) return fromSnapshot;
  return 30;
}

/** "Ẩn/Hiện GIÁ của thành phần con trên báo giá khách" (2026-10-14, đổi ý
 * nghĩa - tên thành phần con LUÔN hiện với khách, field này chỉ còn quyết
 * định GIÁ riêng từng thành phần có hiện hay không) - mac dinh FALSE (an
 * gia), CHI bat khi Sale CHU DONG bam bat (showComponentsOnQuote===true ro
 * rang). Dung chung field/helper nay o man Sale CHI de hien thi dung trang
 * thai hien tai cua Combo (nut bam), KHONG anh huong man Sale sua (luon thay
 * du gia moi thanh phan bat ke co nay). */
function bundleSnapshotShowComponentsOnQuote(item: QuoteItem): boolean {
  const snapshot = item.bundleSnapshot as unknown;
  return !!(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && (snapshot as { showComponentsOnQuote?: unknown }).showComponentsOnQuote === true);
}

/** "Chuan hoa gia von Combo" (2026-10-13) - mac dinh 'rollup' ca khi field
 * chua ton tai (bao gia cu) - dam bao bao gia cu GIU NGUYEN cong thuc cu
 * (calculateBundleComponentCost), KHONG tu doi sang combo_target. */
function bundleSnapshotCostSource(item: QuoteItem): 'target' | 'rollup' {
  const snapshot = item.bundleSnapshot as unknown;
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && (snapshot as { costSource?: unknown }).costSource === 'target') {
    return 'target';
  }
  return 'rollup';
}

function bundleSnapshotTargetCostPerMonthVnd(item: QuoteItem): number | null {
  const snapshot = item.bundleSnapshot as unknown;
  const raw = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? (snapshot as { targetCostPerMonthVnd?: unknown }).targetCostPerMonthVnd
    : undefined;
  const num = Number(raw);
  return raw != null && Number.isFinite(num) ? num : null;
}

function makeBundleSnapshot(item: QuoteItem, components: BundleSnapshotComponent[], patch: Partial<BundleSnapshotValue> = {}): BundleSnapshotValue {
  const snapshot = item.bundleSnapshot as unknown;
  const existing = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot as Partial<BundleSnapshotValue> : {};
  return {
    ...existing,
    pricingMode: patch.pricingMode ?? existing.pricingMode ?? 'fixed',
    targetGrossMarginPercent: patch.targetGrossMarginPercent ?? existing.targetGrossMarginPercent ?? 30,
    showComponentsOnQuote: patch.showComponentsOnQuote ?? existing.showComponentsOnQuote ?? false,
    costSource: patch.costSource ?? existing.costSource ?? 'rollup',
    targetCostPerMonthVnd: 'targetCostPerMonthVnd' in patch ? patch.targetCostPerMonthVnd : (existing.targetCostPerMonthVnd ?? null),
    components,
  };
}

function roundBundlePrice(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value / 1000) * 1000);
}

function componentCustomerPrice(component: BundleSnapshotComponent): number {
  const configured = firstPositiveNumber(
    component.defaultCustomerPriceVnd,
    component.monthlyPriceVnd,
    component.annualCommitMonthlyPriceVnd,
    component.unitPriceVnd
  );
  return Math.max(0, Number(configured ?? component.defaultCustomerPriceVnd ?? component.unitPriceVnd ?? 0) || 0);
}

function componentCostPrice(component: BundleSnapshotComponent): number | null {
  const cost = component.defaultCostPriceVnd;
  return cost == null ? null : Math.max(0, Number(cost) || 0);
}

function componentQuantity(component: BundleSnapshotComponent): number {
  return Math.max(0, Number(component.computedQuantity || component.quantity || 1) || 0);
}

function calculateBundleComponentCost(components: BundleSnapshotComponent[]): number | null {
  let hasCost = false;
  const countedPoolKeys = new Set<string>();
  const total = components.reduce((sum, component) => {
    const poolKey = component.quotaPoolKey?.trim();
    if (poolKey) {
      if (countedPoolKeys.has(poolKey)) return sum;
      countedPoolKeys.add(poolKey);
    }
    const cost = componentCostPrice(component);
    if (cost == null) return sum;
    hasCost = true;
    return sum + cost * componentQuantity(component);
  }, 0);
  return hasCost ? total : null;
}

function calculateMarkupFromCostPrice(cost: number | null | undefined, price: number | null): number | null {
  if (cost == null || price == null) return null;
  if (!Number.isFinite(cost) || !Number.isFinite(price) || cost <= 0) return null;
  return ((price - cost) / cost) * 100;
}

function isValidMarkupPercent(value: number): boolean {
  return Number.isFinite(value) && value >= -100;
}

function isValidTargetMarginPercent(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value < 100;
}

function formatPercentFixed2(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}%`;
}

/** Nhan ngan gon cho nut lat che do nhap %/tien (qc-price-mode-toggle) - nut
 * nay chi rong ~22-30px nen "VND"/"USD" (3 ky tu) luon bi tran/cat ("bị
 * khuất", "VN.." - bug thuc te 2026-11-04), dung ky hieu 1 ky tu thay vi co
 * ep rong nut them (rong hon lam vo bo cuc bang dong gia nhieu cot sat nhau). */
function shortCurrencyLabel(currency: unknown): string {
  return String(currency || 'VND').toUpperCase() === 'USD' ? '$' : 'đ';
}

function resolveItemDiscountMode(item: Partial<QuoteItem>, currency: unknown): 'amount' | 'percent' {
  if (item.discountType === 'amount') return 'amount';
  if (item.discountType === 'percent') return 'percent';
  const subtotal = calculateItemSubtotal(item, currency);
  const amt = item.discountAmount;
  const pct = item.discountPercent;
  if (amt != null && amt > 0 && (pct == null || pct === 0)) return 'amount';
  if (pct != null && pct > 0 && (amt == null || amt === 0)) return 'percent';
  if (amt != null && amt > 0 && pct != null && pct > 0) {
    if (pct % 1 !== 0) return 'amount';
    const pctCalculated = roundQuoteMoney((subtotal * pct) / 100, currency as QuoteCurrency);
    if (amt !== pctCalculated) return 'amount';
    return 'percent';
  }
  return 'percent';
}

function DiscountPercentInput({ value, ariaLabel, onLiveChange, onCommit }: {
  value: number | null | undefined;
  ariaLabel: string;
  onLiveChange: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  // Không bind thẳng input vào number trong QuoteItem: chuỗi rỗng/"14."
  // là trạng thái nhập hợp lệ tạm thời. Ép Number ở mỗi key stroke từng làm
  // rỗng -> 0 ngay lập tức, khiến Sale phải xoá/gõ hai lần và mất caret.
  const [draft, setDraft] = useState(() => String(clampDiscountPercent(value ?? 0)));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(String(clampDiscountPercent(value ?? 0)));
  }, [value]);

  function commit() {
    focusedRef.current = false;
    const normalized = draft.trim().replace(',', '.');
    const next = clampDiscountPercent(normalized === '' ? 0 : normalized);
    setDraft(String(next));
    onLiveChange(next);
    onCommit(next);
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      className="qc-cell-input qc-cell-input-money"
      aria-label={ariaLabel}
      value={draft}
      onFocus={() => { focusedRef.current = true; }}
      onChange={event => {
        const nextDraft = event.target.value;
        // Cho phép rỗng và dấu thập phân đang gõ dở; giới hạn 2 chữ số lẻ.
        if (!/^\d{0,3}(?:[.,]\d{0,2})?$/.test(nextDraft)) return;
        setDraft(nextDraft);
        const normalized = nextDraft.replace(',', '.');
        if (normalized !== '' && normalized !== '.') onLiveChange(clampDiscountPercent(normalized));
      }}
      onBlur={commit}
      onKeyDown={event => {
        // Tránh Enter submit form cha rồi cuộn workspace về đầu trang.
        if (event.key === 'Enter') {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** "TỶ TRỌNG" (C, cot noi bo) = amount / quoteTotal * 100 - dung CHUNG cong
 * thuc voi calculateQuoteTotals (ca 2 deu cong tren calculateItemTotal) de
 * tu so/mau so luon cung 1 co so "Thành tiền" gồm VAT, khong bao gio lech
 * nhau. quoteTotal <= 0 (bao gia rong/loi) tra ve "—" thay vi chia cho 0
 * (NaN/Infinity) - formatPercentFixed2 da lo sẵn Number.isFinite nhung van
 * chan tu day cho ro rang y do. */
function formatWeightPercent(amount: number, quoteTotal: number): string {
  if (!quoteTotal || !Number.isFinite(quoteTotal)) return '—';
  return formatPercentFixed2((amount / quoteTotal) * 100);
}

const MOJIBAKE_HINT_RE = /[\u00c2\u00c3\u00c4\u00c6]|\u00e1[\u00ba\u00bb]/;

function repairUtf8Mojibake(value: string | null | undefined): string {
  if (!value) return '';
  if (!MOJIBAKE_HINT_RE.test(value)) return value;
  try {
    const bytes = Uint8Array.from(Array.from(value, char => char.charCodeAt(0) & 0xff));
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return decoded && !decoded.includes('\uFFFD') ? decoded : value;
  } catch {
    return value;
  }
}

function deepClone<T>(value: T): T {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneQuoteItems(items: QuoteItem[]): QuoteItem[] {
  return deepClone(items);
}

function sanitizeDraftQuoteItems(items: QuoteItem[]): QuoteItem[] {
  return cloneQuoteItems(items).map(item => ({
    ...item,
    markupPercent: item.markupPercent != null && isValidMarkupPercent(item.markupPercent) ? item.markupPercent : null,
  }));
}

function resolveQuoteItemCostTotal(item: Partial<QuoteItem>): number | null {
  if (item.costNotApplicable) return 0;
  if (item.costPrice != null && Number.isFinite(Number(item.costPrice))) {
    const quantity = Number.isFinite(Number(item.quantity)) ? Math.max(0, Number(item.quantity)) : 0;
    // "Giá vốn định kỳ phải tính đủ thời gian sử dụng" (2026-10-14) - dung
    // CHUNG he so voi calculateItemSubtotal (doanh thu) de Cost tong khop
    // dung khoang thoi gian voi Thanh tien khi Chu ky = Tra nam, tranh margin
    // hien sai lac quan (cost bi thieu he so 12 nhung doanh thu da nhan du).
    return Math.max(0, Number(item.costPrice)) * quantity * billingTermMultiplier(item);
  }
  if (item.costTotal != null && Number.isFinite(Number(item.costTotal))) return Math.max(0, Number(item.costTotal));
  return null;
}

function firstPositiveNumber(...values: Array<number | null | undefined>): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

function resolveCatalogCustomerPrice(item: ServiceCatalogItem): number {
  const configured = firstPositiveNumber(
    item.defaultCustomerPriceVnd,
    item.monthlyPriceVnd,
    item.annualCommitMonthlyPriceVnd,
    item.defaultUnitPriceVnd
  );
  if (configured != null) return configured;
  if (
    item.defaultCostPriceVnd != null &&
    item.defaultMarkupPercent != null &&
    Number.isFinite(item.defaultCostPriceVnd) &&
    Number.isFinite(item.defaultMarkupPercent)
  ) {
    return customerPriceFromMarkup(item.defaultCostPriceVnd, item.defaultMarkupPercent) ?? 0;
  }
  return 0;
}

/** Tieu de mac dinh khi Presale tao yeu cau chua dat ten - KHONG phai ten that Sale phai dat o Buoc 2. */
const DEFAULT_QUOTE_TITLE = 'Yêu cầu hỗ trợ báo giá';
function isQuoteTitleMissing(value: unknown): boolean {
  const text = typeof value === 'string' ? value.trim() : '';
  return !text || text === DEFAULT_QUOTE_TITLE;
}

function recalculateBundleParent(item: QuoteItem, components: BundleSnapshotComponent[], mode: 'fixed' | 'auto' = bundleSnapshotPricingMode(item), targetGm = bundleSnapshotTargetGm(item), fx: QuoteFx = VND_FX): QuoteItem {
  // "Chuan hoa gia von Combo" (2026-10-14) - costSource==='target': gia von LUON
  // la targetCostPerMonthVnd da dong bang luc them vao bao gia, KHONG doc lai
  // components (xoa/sua thanh phan con khong lam doi gia von Combo). Fixed/Auto
  // dung CHUNG nguon nay, chi khac cach suy ra unitPrice. costSource==='rollup'
  // (mac dinh/bao gia cu) giu 100% hanh vi cu.
  const costSource = bundleSnapshotCostSource(item);
  // Gia von/gia combo tinh o VND (snapshot goc) roi moi quy doi sang tien te cua quote.
  const bundleCostVnd = costSource === 'target' ? bundleSnapshotTargetCostPerMonthVnd(item) : calculateBundleComponentCost(components);
  const bundleCost = toQuoteMoney(bundleCostVnd, fx);
  let unitPrice = item.unitPrice;
  if (mode === 'auto' && bundleCostVnd != null) {
    unitPrice = toQuoteMoney(roundBundlePrice(bundleCostVnd / (1 - targetGm / 100)), fx);
  }
  return {
    ...item,
    costPrice: bundleCost,
    ...(fx.currency !== 'VND' ? { costPriceVnd: bundleCostVnd } : {}),
    costNotApplicable: false,
    unitPrice,
    markupPercent: calculateMarkupFromCostPrice(bundleCost, unitPrice),
    bundleSnapshot: makeBundleSnapshot(item, components, { pricingMode: mode, targetGrossMarginPercent: targetGm }),
  };
}

function bundleComponentsToWorkspaceRows(item: QuoteItem, catalogItems: ServiceCatalogItem[] = [], fx: QuoteFx = VND_FX): QuoteItem[] {
  // BUG THAT DA GAP ("chọn 2 [bundle] mà nó chưa thay đổi theo"): ham nay
  // TRUOC DAY luon tinh lai hang muc con THANG tu bundleSnapshot goc (coi
  // nhu luon dung 1 bo bundle), hoan toan bo qua item.quantity (so bo
  // bundle Sale da chon o dong cha) - doi SL dong cha tu 1 len 2 chi lam
  // "COST TỔNG" cua CHINH dong cha nhan doi (phep tinh rieng, khong lien
  // quan ham nay), con tung dong con hien thi van dung y het nhu chi co 1
  // bo. Nhan them "unitMultiplier" = SL dong cha (toi thieu 1, tranh 0/am
  // lam bay dong con) vao SL tung dong con - dung y nghia nghiep vu "mua N
  // bo bundle = moi thanh phan trong bo nhan N".
  const unitMultiplier = Math.max(1, Number(item.quantity) || 1);
  const catalogBundle = item.catalogItemId ? catalogItems.find(candidate => candidate.id === item.catalogItemId) : undefined;
  const fallbackComponentsById = new Map(
    (catalogBundle?.components || []).map(component => [component.componentId, component])
  );
  // Sale phai thay DU moi thanh phan con de quan ly, ke ca showOnQuote=false
  // (yeu cau 2026-10-14) - filter theo showOnQuote CHI ap dung cho khach hang
  // (QuoteDocumentRenderer.tsx), khong ap dung o bang sua cua Sale.
  const components = bundleSnapshotComponents(item)
    .map(component => {
      const fallback = fallbackComponentsById.get(component.componentId);
      return {
        ...component,
        defaultCostPriceVnd: component.defaultCostPriceVnd !== undefined ? component.defaultCostPriceVnd : fallback?.defaultCostPriceVnd,
        defaultMarkupPercent: component.defaultMarkupPercent !== undefined ? component.defaultMarkupPercent : fallback?.defaultMarkupPercent,
        monthlyPriceVnd: component.monthlyPriceVnd !== undefined ? component.monthlyPriceVnd : fallback?.monthlyPriceVnd,
        annualCommitMonthlyPriceVnd: component.annualCommitMonthlyPriceVnd !== undefined ? component.annualCommitMonthlyPriceVnd : fallback?.annualCommitMonthlyPriceVnd,
        defaultCustomerPriceVnd: component.defaultCustomerPriceVnd !== undefined ? component.defaultCustomerPriceVnd : fallback?.defaultCustomerPriceVnd,
        unitPriceVnd: component.unitPriceVnd ?? fallback?.unitPriceVnd ?? fallback?.monthlyPriceVnd ?? fallback?.annualCommitMonthlyPriceVnd ?? fallback?.defaultCustomerPriceVnd ?? 0,
      };
    })
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  const renderedPoolKeys = new Set<string>();
  const rows: QuoteItem[] = [];
  components.forEach((component, index) => {
    const componentCustomerPriceValue = componentCustomerPrice(component);
    const componentCost = component.defaultCostPriceVnd ?? null;
    const componentMarkup = componentCost != null
      ? calculateMarkupFromCostPrice(componentCost, componentCustomerPriceValue)
      : null;
    const poolKey = component.quotaPoolKey?.trim();
    if (poolKey) {
      if (renderedPoolKeys.has(poolKey)) return;
      renderedPoolKeys.add(poolKey);
      const poolComponents = components.filter(candidate => candidate.quotaPoolKey?.trim() === poolKey);
      const technicalPoolName = component.quotaPoolName || '';
      const label = component.customerDisplayName || (technicalPoolName.toLowerCase() === 'channel quota' ? 'Kênh kết nối' : technicalPoolName) || component.name || 'Kênh kết nối';
      rows.push({
        id: `bundle-pool-${poolKey}-${index}`,
        rowType: 'item',
        serviceDescription: appendBundleQuota(label, component.quotaPoolQuota || component.quota),
        description: '',
        unit: component.unit || '',
        quantity: unitMultiplier,
        unitPrice: toQuoteMoney(componentCustomerPriceValue, fx) ?? 0,
        costPrice: toQuoteMoney(componentCost, fx),
        markupPercent: componentMarkup,
        discountPercent: 0,
        vatRate: 0,
        __bundleComponent: true,
        __bundleComponentIds: poolComponents.map(poolComponent => poolComponent.componentId),
        __bundlePoolKey: poolKey,
        __bundleRequired: poolComponents.some(poolComponent => poolComponent.required === true),
        __bundleCanDeriveCost: poolComponents.some(poolComponent => (poolComponent.sku || '').toUpperCase() !== 'MCHAT-AI-TOKEN' && componentCustomerPrice(poolComponent) > 0),
      });
      return;
    }
    const label = component.customerDisplayName || component.name || component.displayText || 'Hạng mục';
    rows.push({
      id: `bundle-component-${component.componentId}-${index}`,
      rowType: 'item',
      serviceDescription: appendBundleQuota(label, component.quota),
      description: component.description || '',
      unit: component.unit || '',
      quantity: (component.computedQuantity || component.quantity || 1) * unitMultiplier,
      unitPrice: toQuoteMoney(componentCustomerPriceValue, fx) ?? 0,
      costPrice: toQuoteMoney(componentCost, fx),
      markupPercent: componentMarkup,
      discountPercent: 0,
      vatRate: 0,
      __bundleComponent: true,
      __bundleComponentIds: [component.componentId],
      __bundlePoolKey: null,
      __bundleRequired: component.required === true,
      __bundleCanDeriveCost: (component.sku || '').toUpperCase() !== 'MCHAT-AI-TOKEN' && componentCustomerPrice(component) > 0,
    });
  });
  return rows;
}

/** Option dropdown khach hang: ten viet tat uu tien (kem ten day du dong phu); tim duoc theo ten day du, viet tat, ma KH, SDT.
 * `label`/`name`/`companyName` giu nguyen de bao gia/PDF/hop dong van dung ten phap ly day du. */
function customerPickerOption(c: QuoteCustomerOption) {
  const d = customerDisplay({ shortName: c.shortName, companyName: c.companyName, customerName: c.name });
  return {
    value: c.id,
    label: d.sub ? `${d.title} · ${d.sub}` : d.title,
    searchText: [c.shortName, c.companyName, c.name, c.customerCode, c.phone, c.email].filter(Boolean).join(' '),
    richLabel: (
      <span title={d.full}>
        <strong>{d.title}</strong>
        {d.sub ? <small style={{ marginLeft: 6, opacity: 0.7 }}>{d.sub}</small> : null}
        {c.customerCode ? <small style={{ marginLeft: 6, opacity: 0.6 }}>· {c.customerCode}</small> : null}
      </span>
    ),
  };
}

async function loadQuoteCustomerOptions(): Promise<QuoteCustomerOption[]> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['X-API-Key'] = API_KEY;
  const res = await fetch(`${API_BASE_URL}/api/all-platform/crm/customers?page=1&page_size=200`, { credentials: 'include', headers });
  const body = await res.json();
  if (!res.ok || body.success === false) throw new Error(body.message || 'load failed');
  const items = (body.data?.items || []) as Array<{
    id: string;
    customer_name?: string;
    company_name?: string;
    short_name?: string | null;
    customer_code?: string | null;
    phone?: string;
    email?: string;
    address?: string;
    tax_code?: string;
  }>;
  return items.map(row => ({
    id: row.id,
    label: `${row.customer_name || 'Khách hàng chưa tên'}${row.company_name ? ' · ' + row.company_name : ''}`,
    name: row.customer_name,
    companyName: row.company_name,
    shortName: row.short_name || null,
    customerCode: row.customer_code || null,
    phone: row.phone,
    email: row.email,
    address: row.address,
    taxCode: row.tax_code,
  }));
}

async function loadQuoteCustomerOption(customerId: string): Promise<QuoteCustomerOption | null> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (API_KEY) headers['X-API-Key'] = API_KEY;
  const res = await fetch(`${API_BASE_URL}/api/all-platform/crm/customers/${customerId}`, { credentials: 'include', headers });
  const body = await res.json();
  if (!res.ok || body.success === false || !body.data) return null;
  const row = body.data as {
    id: string;
    customer_name?: string;
    company_name?: string;
    short_name?: string | null;
    customer_code?: string | null;
    phone?: string;
    email?: string;
    address?: string;
    tax_code?: string;
  };
  return {
    id: row.id,
    label: `${row.customer_name || 'Khách hàng chưa tên'}${row.company_name ? ' · ' + row.company_name : ''}`,
    name: row.customer_name,
    companyName: row.company_name,
    shortName: row.short_name || null,
    customerCode: row.customer_code || null,
    phone: row.phone,
    email: row.email,
    address: row.address,
    taxCode: row.tax_code,
  };
}


/** Section 5 - hien cau tu nhien "<Ten> đã phê duyệt ngoại lệ cho V2 lúc …"
 * cho rieng action nay (khac cach hien chung "<Ten> <nhan>" cua cac action
 * khac) - dung yeu cau audit doc duoc ngay, khong phai 1 dong nhan chung
 * chung. Tra ve PHAN SAU ten (giu nguyen pattern <strong>{ten}</strong>
 * {phan_sau} o noi goi). Fallback ve nhan chung neu thieu
 * changes.versionNumber (du lieu cu truoc migration 102). */
function activityLogTail(entry: QuoteActivityLogEntry): string {
  if (entry.action === 'approved_with_exception') {
    const versionNumber = (entry.changes as { versionNumber?: number } | null)?.versionNumber;
    const at = formatDate(entry.createdAt);
    return versionNumber ? `đã phê duyệt ngoại lệ cho V${versionNumber} lúc ${at}` : `đã phê duyệt ngoại lệ lúc ${at}`;
  }
  return ACTIVITY_LABELS[entry.action] || entry.action;
}

/** Gop cac activity LIEN TIEP cung nguoi + cung loai hanh dong trong 1 cua so
 * thoi gian ngan (5 phut) thanh 1 dong kem "(xN)" - chi gop o TANG HIEN THI,
 * khong dung/sua data goc trong `quote_activity_log` (van con nguyen ven cho
 * moi lan doc lai). Dung cho ca 2 panel Activity trong workspace. */
const ACTIVITY_GROUP_WINDOW_MS = 5 * 60 * 1000;
const ACTIVITY_COLLAPSED_LIMIT = 5;

function groupActivityEntries(entries: QuoteActivityLogEntry[]): Array<{ entry: QuoteActivityLogEntry; count: number }> {
  const out: Array<{ entry: QuoteActivityLogEntry; count: number }> = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    if (
      last &&
      last.entry.actorId === entry.actorId &&
      last.entry.action === entry.action &&
      Math.abs(new Date(last.entry.createdAt).getTime() - new Date(entry.createdAt).getTime()) <= ACTIVITY_GROUP_WINDOW_MS
    ) {
      last.count += 1;
      continue;
    }
    out.push({ entry, count: 1 });
  }
  return out;
}


/** Empty-state khi chua co ai duoc cau hinh Presale/Sale (quote_business_role) -
 * gon trong 1 dong nho (khong de text dai lam lech header info-row), CTA
 * THAT cho Admin/Leader (link that toi Quan ly thanh vien), chi dan lien he
 * Admin cho Member (khong co quyen tu gan). */
function NoStaffConfigured({ isAdminOrLeader }: { isAdminOrLeader: boolean }) {
  return (
    <span className="qc-no-staff">
      <span className="qc-no-staff-text">Chưa có nhân sự phù hợp.</span>
      {isAdminOrLeader ? (
        <Link href="/all-platform/admin/quan-ly-thanh-vien" className="qc-no-staff-cta">Đi tới Quản lý thành viên</Link>
      ) : (
        <span className="qc-no-staff-cta qc-no-staff-cta--muted">Vui lòng liên hệ Admin.</span>
      )}
    </span>
  );
}

function parseAllowListValue(value: string): string[] {
  return value.split(/[\n,;]/).map(v => v.trim()).filter(Boolean);
}

function normalizeAccessEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeAccessPhone(value: string): string {
  return value.trim().replace(/[\s.-]/g, '');
}

function isValidAccessEmailFormat(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidAccessPhoneFormat(value: string): boolean {
  return /^\+?\d{8,15}$/.test(value);
}

/** Picker "Giới hạn theo Email/SĐT" (thay the textarea don thuan) - goi y tu
 * CRM (Khach hang/Nguoi lien he/Sale/Presale cua CHINH quote nay, xem
 * getAccessSuggestions o backend), cho chon nhieu bang 1 cai click (an trong
 * danh sach goi y sau khi chon, hien lai thanh chip co nut xoa), van cho nhap
 * tay ngoai danh sach goi y. `value`/`onChange` van la 1 string noi boi
 * \n (giu nguyen dinh dang cu de saveAccessRestriction() khong doi) - component
 * nay chi la 1 UI khac tren CUNG 1 nguon du lieu, KHONG tu dong chon san gi ca. */
function AccessAllowListPicker({ kind, value, onChange, suggestions }: {
  kind: 'email' | 'phone';
  value: string;
  onChange: (next: string) => void;
  suggestions: QuoteAccessSuggestion[];
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const normalize = kind === 'email' ? normalizeAccessEmail : normalizeAccessPhone;
  const isValidFormat = kind === 'email' ? isValidAccessEmailFormat : isValidAccessPhoneFormat;
  const selected = useMemo(() => parseAllowListValue(value), [value]);
  const selectedNormSet = useMemo(() => new Set(selected.map(normalize)), [selected, normalize]);

  function commit(next: string[]) {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const raw of next) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const norm = normalize(trimmed);
      if (seen.has(norm)) continue;
      seen.add(norm);
      deduped.push(trimmed);
    }
    onChange(deduped.join('\n'));
  }

  function addValue(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    commit([...selected, trimmed]);
    setQuery('');
  }

  function removeValue(raw: string) {
    const norm = normalize(raw);
    commit(selected.filter(v => normalize(v) !== norm));
  }

  const relevantSuggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return suggestions
      .map(s => ({ s, field: (kind === 'email' ? s.email : s.phone) || '' }))
      .filter(({ field }) => field && !selectedNormSet.has(normalize(field)))
      .filter(({ s, field }) => !q || field.toLowerCase().includes(q) || s.name.toLowerCase().includes(q) || s.role.toLowerCase().includes(q));
  }, [suggestions, query, kind, selectedNormSet, normalize]);

  useEffect(() => {
    if (open && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      // Dropdown cao toi da ~220px. Neu khoang trong ben duoi < 230px thi bat len tren
      if (spaceBelow < 230 && rect.top > 180) {
        setOpenUpward(true);
      } else {
        setOpenUpward(false);
      }
    }
  }, [open, relevantSuggestions.length]);

  function handleManualSubmit() {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (!isValidFormat(trimmed)) {
      window.alert(kind === 'email' ? 'Email không đúng định dạng.' : 'Số điện thoại không đúng định dạng (chỉ gồm số, 8-15 ký tự).');
      return;
    }
    addValue(trimmed);
  }

  return (
    <div className="qc-access-picker" ref={containerRef}>
      <div className="qc-access-picker-chips">
        {selected.length === 0 ? (
          <span className="qc-access-picker-empty">Chưa chọn {kind === 'email' ? 'email' : 'số điện thoại'} nào.</span>
        ) : null}
        {selected.map(v => (
          <span key={v} className="qc-access-picker-chip" title={v}>
            <span>{v}</span>
            <button type="button" className="qc-access-picker-chip-remove" onClick={() => removeValue(v)} aria-label="Xoá">×</button>
          </span>
        ))}
      </div>
      <div className="qc-access-picker-input-row">
        <input
          type="text"
          autoComplete="off"
          className="qc-access-picker-input"
          placeholder={kind === 'email' ? 'Tìm hoặc nhập email...' : 'Tìm hoặc nhập số điện thoại...'}
          value={query}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleManualSubmit();
            }
          }}
        />
        <button type="button" className="qc-mini-btn" onClick={handleManualSubmit} disabled={!query.trim()}>Thêm</button>
      </div>
      {open && relevantSuggestions.length > 0 ? (
        <div className={`qc-access-picker-dropdown${openUpward ? ' qc-access-picker-dropdown--upward' : ''}`}>
          {relevantSuggestions.map(({ s, field }, idx) => (
            <label key={`${field}-${idx}`} className="qc-access-picker-option" onMouseDown={e => e.preventDefault()} title={`${field} — ${s.name} · ${s.role}`}>
              <input type="checkbox" checked={false} onChange={() => addValue(field)} />
              <span className="qc-access-picker-option-text">
                <span className="qc-access-picker-option-main">{field}</span>
                <span className="qc-access-picker-option-meta">{s.name} · {s.role}</span>
              </span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** So La Ma cho Muc cha (I, II, III...) - dung 1 bang tra don gian, du dung
 * (bang hang muc thuc te chi vai chuc nhom la cung, khong can thuat toan
 * tong quat cho so lon). */
function toRomanNumeral(num: number): string {
  const table: Array<[number, string]> = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let n = num;
  let out = '';
  for (const [value, symbol] of table) {
    while (n >= value) {
      out += symbol;
      n -= value;
    }
  }
  return out || String(num);
}

/** Bug that da gap ("I. I. Phan mem"): mot so Muc cha (Section) co san du lieu
 * da tu go san so La Ma vao dau ten (vd "I. Phần mềm" go tu Excel/thoi quen
 * cu), trong khi UI moi LUON tu dong ghep them so La Ma tinh theo vi tri
 * (`toRomanNumeral(sectionCounter)`) truoc ten - ghep 2 cai lai thanh lap
 * ("I. I. Phần mềm"). CHI strip dung so La Ma KHOP VOI vi tri hien tai cua
 * chinh no (`expectedRoman`) + dau cham theo sau - KHONG dung regex chung
 * chung moi chuoi bat dau bang chu hoa (se cat nham ten that su bat dau bang
 * chu "I"/"V"/"X"... khong phai so thu tu, vd "Video call"). */
function stripLeadingRomanPrefix(text: string, expectedRoman: string): string {
  const pattern = new RegExp(`^${expectedRoman}\\.\\s*`, 'i');
  return text.replace(pattern, '');
}

function newBlockId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `block_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}


/** Muc cha (Section)/hang muc con - xem migration 104. `itemsDraft` (state
 * edit cua bang hang muc) LUON giu dang PHANG (khong dung cay `children`
 * long nhau) de moi thao tac (them/xoa/nhan ban/doi thu tu/chuyen nhom) chi
 * la 1 phep splice mang don gian, khong phai de quy cay. Cay chi ton tai
 * ngan gon o 2 dau: (1) load() nap `quote.items` (BE tra ve dang cay qua
 * _quote_item_tree) -> lam PHANG ngay de edit; (2) luc gui len BE, gop lai
 * thanh cay dung dinh dang API cu da co san (children long nhau) truoc khi
 * map qua toItemInput(). Section/item lien he nhau qua `parentItemId` (tro
 * toi `id` cua dong section, ke ca id TAM cho section moi tao chua luu). */
function flattenItemTree(items: QuoteItem[]): QuoteItem[] {
  const out: QuoteItem[] = [];
  for (const item of items) {
    const { children, ...rest } = item;
    out.push(rest);
    if (children && children.length) out.push(...flattenItemTree(children));
  }
  return out;
}

function buildItemTree(flat: QuoteItem[]): QuoteItem[] {
  const withChildren = flat.map(item => ({ ...item, children: [] as QuoteItem[] }));
  const byId = new Map<string, QuoteItem & { children: QuoteItem[] }>();
  for (const item of withChildren) {
    if (item.id) byId.set(item.id, item);
  }
  const roots: QuoteItem[] = [];
  for (const item of withChildren) {
    const parent = item.parentItemId ? byId.get(item.parentItemId) : undefined;
    if (parent) parent.children.push(item);
    else roots.push(item);
  }
  return roots;
}

/** Sau MOI lan sap xep lai (keo-tha, di chuyen len/xuong, xoa/them dong) -
 * gan lai `parentItemId` THEO DUNG VI TRI hien tai: 1 hang muc thuoc DUNG
 * Muc cha (Section) gan lien truoc no gan nhat (cho toi khi gap 1 Section
 * khac). Cach lam nay bien "thuoc nhom nao" thanh 1 THUOC TINH SUY RA TU VI
 * TRI, KHONG con phai tu quan ly parentItemId thu cong moi lan di chuyen -
 * tranh ca 1 lop bug "keo xong quen cap nhat nhom" de xay ra neu lam nguoc
 * lai (giu parentItemId co dinh, tu tinh vi tri theo no). */
function recomputeParentIds(items: QuoteItem[]): QuoteItem[] {
  let currentSectionId: string | undefined;
  return items.map(item => {
    if (item.rowType === 'section') {
      currentSectionId = item.id;
      return item;
    }
    return { ...item, parentItemId: currentSectionId };
  });
}

/** BUG THAT DA GAP ("mục tổng chưa cộng các hạng mục con"): cac ham them
 * hang muc THEO VI TRI CUOI MANG (nut "Thêm hạng mục"/"Chọn từ danh mục"
 * duoi bang khi khong chon truoc 1 Muc cha cu the) truoc day LUON append
 * voi parentItemId=undefined, BAT KE dong cuoi cung hien tai co phai la 1
 * Section (hoac 1 hang muc DA thuoc 1 Section) hay khong. Hau qua: tao 1
 * Section moi (rong) roi bam "Thêm hạng mục" de dien hang muc vao NGAY -
 * hang muc moi nam DUNG VI TRI ngay sau Section (nhin nhu da thuoc nhom) tren
 * man hinh, nhung parentItemId that su la undefined != section.id nen bi
 * calculateSectionTotal() (loc theo parentItemId === section.id, xem
 * qc-workspace-section-row ben duoi) coi la KHONG PHAI hang muc con - tong
 * tien/ty trong cua Section do dung o "0 đ"/"0.00%" mai mai, du dien gia bao
 * nhieu cung khong tinh lai (khong phai loi cong thuc calculateSectionTotal,
 * cung khong phai do/lag autosave - day la loi hang muc bi loai hoan toan
 * khoi phep cong tu dau). Ham nay suy ra parentItemId DUNG theo VI TRI cuoi
 * mang hien tai (giong nguyen tac recomputeParentIds() o tren) de hang muc
 * moi luon "thuoc" dung Section ma no nam ngay sau, khop voi nhung gi nguoi
 * dung nhin thay tren man hinh. */
function trailingParentItemId(items: QuoteItem[]): string | undefined {
  const last = items[items.length - 1];
  if (!last) return undefined;
  return last.rowType === 'section' ? last.id : last.parentItemId;
}

/** BUG THAT DA GAP #2 - "bao gia CU (tao truoc khi co fix trailingParentItemId
 * o tren) van hien tong Muc cha = 0đ du code moi da deploy": fix
 * trailingParentItemId() o tren chi sua duong THEM DONG MOI, khong sua lai du
 * lieu CU da luu san trong DB tu truoc - 1 hang muc da luu voi
 * parentItemId=null nhung nam DUNG VI TRI ngay sau 1 Section van giu nguyen
 * parentItemId=null vinh vien moi lan load lai, vi khong co buoc nao doc lai
 * du lieu cu va suy luan lai theo vi tri ca. Ham nay chay 1 LAN moi khi NAP
 * `quote.items` tu server vao `itemsDraft` (xem useEffect [quote?.id] ben
 * duoi) - quet XUOI, hang muc nao dang co parentItemId rong (falsy) thi suy
 * ra parentItemId DUNG bang chinh trailingParentItemId() ap vao PHAN MANG DA
 * XU LY TRUOC DO (out), y het nguyen tac trailingParentItemId dung cho hang
 * muc MOI them - chi khac la ap dung cho hang muc CU ngay luc doc, khong doi
 * nguoi dung phai keo-tha/them dong moi thi moi tu sua. Hang muc nao DA CO
 * san parentItemId (kha nang do 1 lan sua/di chuyen truoc do da ghi dung) thi
 * GIU NGUYEN, khong ghi de - tranh lam sai du lieu that su co gia tri khac 0.
 * Day la suy luan THUAN CLIENT, CHI anh huong itemsDraft trong bo nho (hien
 * thi Section total dung ngay khi mo lai) - KHONG tu dong luu len server;
 * parentItemId suy ra duoc chi thuc su ghi xuong DB vao lan Luu THAT TIEP
 * THEO cua chinh nguoi dung (tu "chua lanh" du lieu cu 1 cach tu nhien, dung
 * dan la item nay VON DI thuoc Section do, chi la lien ket bi thieu tu truoc). */
function normalizeLoadedParentIds(items: QuoteItem[]): QuoteItem[] {
  const out: QuoteItem[] = [];
  for (const item of items) {
    if (item.rowType !== 'section' && !item.parentItemId) {
      const inferredParentId = trailingParentItemId(out);
      out.push(inferredParentId ? { ...item, parentItemId: inferredParentId } : item);
    } else {
      out.push(item);
    }
  }
  return out;
}

/** [start, end) cua 1 "khoi" bat dau tu `index` - neu la 1 hang muc thuong
 * (rowType='item') thi khoi chi co dung 1 dong; neu la Muc cha (Section) thi
 * khoi gom CA dong Section VA toan bo hang muc con lien tiep ngay sau no
 * (toi khi gap Section tiep theo hoac het mang) - dam bao keo 1 Muc cha se
 * mang theo CA nhom cua no, khong bao gio lam roi hang muc con lai phia sau. */
function getRowBlockRange(items: QuoteItem[], index: number): [number, number] {
  if (items[index]?.rowType !== 'section') return [index, index + 1];
  let end = index + 1;
  while (end < items.length && items[end].rowType !== 'section') end += 1;
  return [index, end];
}

/** Nguoc voi getRowBlockRange (do CHI tinh xuoi) - dung khi can biet khoi
 * LIEN KE PHIA TRUOC bat dau tu dau, cho truong hop "di chuyen len": cho
 * truoc chi so cua DONG CUOI khoi do (`endingAtIndex`), tim dung diem bat
 * dau. Neu dong do thuoc 1 Section (co parentItemId), phai quet NGUOC tim
 * dung dong Section chu no - khong the chi lay [index,index+1) nhu 1 hang
 * muc doc lap, vi nhu vay se "cat doi" 1 Section dang co nhieu hang muc con
 * (bug that da tim thay khi tu trace tay truoc khi port). */
function blockStartEndingAt(items: QuoteItem[], endingAtIndex: number): number {
  const row = items[endingAtIndex];
  if (!row || row.rowType === 'section' || !row.parentItemId) return endingAtIndex;
  for (let i = endingAtIndex; i >= 0; i -= 1) {
    if (items[i].rowType === 'section') return i;
  }
  return endingAtIndex;
}

/** Di chuyen 1 khoi (xem getRowBlockRange) tu vi tri `fromIndex` toi ngay
 * TRUOC `targetIndex` (theo chi so cua mang GOC, truoc khi cat khoi ra) - tu
 * dong gan lai parentItemId theo vi tri moi qua recomputeParentIds(), KHONG
 * can code rieng xu ly tung truong hop "keo hang muc vao 1 nhom"/"keo ca 1
 * nhom di noi khac" nua, vi nhom gio la thuoc tinh suy ra tu vi tri. */
function moveRowBlock(items: QuoteItem[], fromIndex: number, targetIndex: number): QuoteItem[] {
  const [start, end] = getRowBlockRange(items, fromIndex);
  if (targetIndex >= start && targetIndex < end) return items; // tha vao chinh no/con cua no - khong doi gi
  const block = items.slice(start, end);
  const rest = [...items.slice(0, start), ...items.slice(end)];
  let insertAt = targetIndex > start ? targetIndex - (end - start) : targetIndex;
  insertAt = Math.max(0, Math.min(insertAt, rest.length));
  return recomputeParentIds([...rest.slice(0, insertAt), ...block, ...rest.slice(insertAt)]);
}

const VERSION_REASONS = [
  { value: 'scope_change', label: 'Khách thay đổi scope' },
  { value: 'price_change', label: 'Đổi giá/chiết khấu' },
  { value: 'add_items', label: 'Bổ sung hạng mục' },
  { value: 'other', label: 'Khác' },
];

/** Fix (2026-11-04): mo rong tu 4 key co dinh sang object dung chung nguon voi
 * "Cột hiển thị" (quoteCustomerFields.ts) - luon giu DU 7 key (Record thay vi
 * type co dinh) de khong mat du lieu cua truong dang bi AN boi picker khi Luu. */
type RecipientSnapshot = Record<string, string>;

/** Icon cho tung truong "Thong tin khach hang"/"Nguoi lien he" - fallback User cho key la. */
const RECIPIENT_FIELD_ICONS: Record<string, typeof User> = {
  customerRecipient: User,
  customerCompanyName: Building2,
  customerContactName: User,
  customerPhone: Phone,
  customerEmail: Mail,
  customerAddress: MapPin,
  customerTaxCode: FileText,
  sellerContactNameOverride: User,
  sellerPhone: Phone,
  sellerEmail: Mail,
};

/** Khoi "Người liên hệ" (sellerContact, nguoi phu trach/Sale) tren tai lieu -
 * KHAC voi "Thông tin khách hàng" (customerInfoFields), LUON hien du 3
 * truong (khong theo "Cột hiển thị" nhu khach hang, vi day la thong tin NOI
 * BO khong tuy chon an/hien tung truong). sellerContactNameOverride rong =
 * giu nguyen ten Sale duoc gan tu dong (xem QuoteDocumentRenderer.tsx). */
const SELLER_CONTACT_FIELDS: CustomerDisplayField[] = [
  { key: 'sellerContactNameOverride', label: 'Người liên hệ (phụ trách)' },
  { key: 'sellerPhone', label: 'SĐT phụ trách' },
  { key: 'sellerEmail', label: 'Email phụ trách' },
];

/** Card preview gon "Thông tin hiển thị trên báo giá" - thay the 3 o input tho
 * luon hien truoc day (D2). CHI hien READ-ONLY summary + 1 nut "Chỉnh thông
 * tin hiển thị" o goc tren phai; bam moi mo popover nho neo ngay canh nut do
 * voi cac o nhap that. Luu popover goi thang `onSave` (caller quyet dinh ghi
 * vao state local (che do tao moi) hay persistRecipientField len server
 * (quote da ton tai) - component nay khong biet/khong can biet dang o che do
 * nao, chi lam UI thuan tuy dung yeu cau "snapshot only, khong dong crm_contacts".
 *
 * Fix (2026-11-04, "bên cột hiển thị tích nào thì bên sửa khách hàng mới
 * hiển thị thêm trường đó"): TRUOC DAY hien CO DINH 4 truong (Kinh gui/Nguoi
 * lien he/SDT/Email) bat ke nguoi dung tick/bo tick gi o picker "Cột hiển
 * thị" (QuoteColumnVisibilityPicker, dung chung quoteCustomerFields.ts) -
 * nen 1 truong dang AN (vd SDT) van hien o day, con truong dang HIEN (vd Dia
 * chi/Ma so thue) lai khong sua duoc o dau het. Gio nhan prop `fields` - DUNG
 * CHUNG nguon voi picker (getCustomerDisplayFields + resolveVisibleCustomerFieldKeys,
 * da loc san o noi goi), chi render dung cac truong dang BAT trong picker. */
function RecipientInfoCard({
  recipient,
  fields,
  editable,
  onSave,
  compact = false,
}: {
  recipient: RecipientSnapshot;
  /** Danh sach {key,label} CAN hien - da loc theo dung trang thai tick cua
   * "Cột hiển thị" (xem quoteCustomerFields.ts), giu nguyen thu tu. */
  fields: CustomerDisplayField[];
  editable: boolean;
  onSave: (next: RecipientSnapshot) => void;
  /** Che do gon - CHI hien nut but + popover sua (khong hien lai cac o preview
   * ben ngoai), dung cho noi da hien san du lieu nay roi (vd ngay trong tai
   * lieu "Bản xem trước cho khách hàng" ben duoi) - tranh lap lai 2 lan cung
   * 1 thong tin tren 1 man hinh. Logic sua/luu (persistRecipientField qua
   * onSave) giu NGUYEN, chi khac phan render. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<RecipientSnapshot>(recipient);

  function openPopover() {
    setDraft(recipient);
    setOpen(true);
  }

  const popoverFields = (
    <>
      {fields.map(field => (
        <label className="crm-field" key={field.key}>
          <span>{field.label}</span>
          <input
            className="crm-input"
            autoFocus={field.key === fields[0]?.key}
            value={draft[field.key] ?? ''}
            onChange={event => setDraft(prev => ({ ...prev, [field.key]: event.target.value }))}
          />
        </label>
      ))}
      <div className="qc-workspace-recipient-popover-actions">
        <button type="button" className="qc-btn" onClick={() => setOpen(false)}>Huỷ</button>
        <button
          type="button"
          className="qc-btn qc-btn-primary"
          onClick={() => {
            onSave(draft);
            setOpen(false);
          }}
        >
          Lưu
        </button>
      </div>
    </>
  );

  if (compact) {
    return (
      <div className="qc-workspace-recipient-card qc-workspace-recipient-card--compact">
        {editable ? (
          <button type="button" className="qc-mini-btn" onClick={() => (open ? setOpen(false) : openPopover())} title="Sửa thông tin khách hàng hiển thị trên báo giá (theo đúng các trường đang bật ở Cột hiển thị)">
            <Pencil className="qc-icon" /> Sửa thông tin khách hàng
          </button>
        ) : null}
        {open ? (
          <div className="qc-workspace-recipient-popover qc-workspace-recipient-popover--floating">
            {popoverFields}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="qc-workspace-recipient-card">
      <div className="qc-workspace-recipient-card-head">
        <span className="qc-workspace-recipient-card-title">Thông tin hiển thị trên báo giá</span>
        {editable ? (
          <button type="button" className="qc-mini-btn" onClick={() => (open ? setOpen(false) : openPopover())}>
            <Pencil className="qc-icon" /> Chỉnh thông tin hiển thị
          </button>
        ) : null}
      </div>
      <div className="qc-workspace-recipient-preview">
        {fields.map(field => {
          const Icon = RECIPIENT_FIELD_ICONS[field.key] || User;
          return (
            <div className="qc-workspace-recipient-preview-item" key={field.key}>
              <Icon className="qc-workspace-recipient-preview-icon" />
              <div>
                <span className="qc-workspace-recipient-preview-label">{field.label}</span>
                <strong>{recipient[field.key] || 'Chưa có'}</strong>
              </div>
            </div>
          );
        })}
      </div>
      {open ? (
        <div className="qc-workspace-recipient-popover">
          {popoverFields}
        </div>
      ) : null}
    </div>
  );
}

export function QuoteWorkspaceModal({
  quoteId,
  deals,
  dealsById,
  agents,
  user,
  onClose,
  onChanged,
  onEditDraft,
  defaultFormId,
  quoteForms = [],
  initialCustomerId,
  initialProjectId,
  initialDealId,
  lockCustomer = false,
  lockProject = false,
  initialImportSnapshot,
}: {
  /** null = che do TAO MOI ("+ Yeu cau ho tro bao gia") - workspace hien day
   * du UI ngay nhung CHUA co record that nao cho toi khi bam Luu nhap/Gui yeu
   * cau xu ly (tranh tao "quote rong" ngay khi mo modal, chi 1 lan bam huy se
   * khong de lai rac trong DB). */
  quoteId: string | null;
  deals: Deal[];
  dealsById: Map<string, Deal>;
  agents: CrmUserOption[];
  user: AppUser | null | undefined;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onEditDraft: (quote: Quote) => void;
  /** Mau bao gia GOI Y mac dinh khi vua mo (uu tien defaultQuoteFormId cua don
   * vi phat hanh, fallback mau isDefaultTemplate - xem QuoteCenterPage) - Sale
   * van doi lai duoc qua dropdown "Mau bao gia" (draftFormId) neu can. */
  defaultFormId?: string;
  /** Danh sach mau bao gia active de hien dropdown "Mau bao gia" o Buoc 1
   * (CHI khi tao moi, quoteId=null) - rong thi an han dropdown, dung nguyen
   * defaultFormId nhu truoc. */
  quoteForms?: QuoteForm[];
  /** Block 1: mo tu nut "Tạo báo giá" o Ho so khach hang/Project card - PHAI
   * THAT SU doc + ap dung (khong chi mang query param roi bo qua). Khach
   * hang/Du an tu dien vao draftCustomerId/draftProjectId ngay khi mo o CHE
   * DO TAO MOI (quoteId=null); lockCustomer/lockProject an dropdown, hien
   * text tinh - CHI ap dung khi quoteId=null. */
  initialCustomerId?: string;
  initialProjectId?: string;
  /** Deal can tu chon san khi mo tu chi tiet co hoi/customer deal tab. */
  initialDealId?: string;
  lockCustomer?: boolean;
  lockProject?: boolean;
  /** Snapshot tu wizard "Import Báo Giá Excel" (ImportQuoteExcelWizard.tsx) -
   * CHI ap dung khi tao moi (quoteId=null), dien san itemsDraft/issuer/
   * Presale-Sale/priceMode + stash nguyen snapshot vao data.excelImport luc
   * tao de 3 tab noi bo (IN/TONG HOP/EU) doc lai sau nay. */
  initialImportSnapshot?: QuoteExcelImportSnapshot | null;
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(Boolean(quoteId));
  const [activity, setActivity] = useState<QuoteActivityLogEntry[]>([]);
  const [checklist, setChecklist] = useState<QuoteHandoffChecklist | null>(null);
  // Gop Buoc 1+2: cho tick checklist bang giao NGAY tu luc con o Buoc 1 (truoc
  // ca khi quote tu tao xong) - khong duoc de null nua (setChecklistDraft(prev
  // => prev ? {...} : prev) se KHONG lam gi neu prev=null, tick se vo tac
  // dung im lang). Dung 1 object rong lam gia tri khoi tao thay vi null.
  function emptyChecklist(): QuoteHandoffChecklist {
    return {
      quoteId: '',
      scopeConfirmed: false,
      scopeNote: '',
      costConfirmed: false,
      costNote: '',
      timelineConfirmed: false,
      timelineNote: '',
      assumptionConfirmed: false,
      assumptionNote: '',
      handoffNote: '',
    };
  }
  const [checklistDraft, setChecklistDraft] = useState<QuoteHandoffChecklist>(emptyChecklist());
  const [busy, setBusy] = useState(false);
  const [versionModalOpen, setVersionModalOpen] = useState(false);
  const [versionReason, setVersionReason] = useState(VERSION_REASONS[0].value);
  // Checkpoint D muc 6 - neu chuoi DA CO 1 draft moi hon quote approved dang
  // xem (vd dang xem V2 approved nhung V3 draft da ton tai tu truoc), nut
  // header PHAI ghi "Tiep tuc chinh sua V{n}" va MO THANG draft do, KHONG
  // tao them 1 draft thu 2 (RPC createQuoteVersion() da tu chan viec nay o
  // backend, nhung nut o day phai PHAN ANH DUNG truoc khi bam, khong de
  // nguoi dung bam "Tao phien ban moi" roi bi redirect bat ngo).
  const [existingDraftVersion, setExistingDraftVersion] = useState<Quote | null>(null);
  // Reset scroll ve dau moi lan mo/chuyen quote (bug thuc te da bao: mo quote
  // moi nhung dung giua vung trang cua quote TRUOC do, tao cam giac "man
  // hinh trong" du noi dung THAT su van co o phia tren).
  const workspaceBodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (workspaceBodyRef.current) workspaceBodyRef.current.scrollTop = 0;
  }, [quote?.id]);
  // Card "Chuẩn bị gửi Presale" (stage 'request') - nut "Bổ sung" nhay THAT
  // toi dung khu vuc con thieu, khong phai link tro suong. Cac field
  // Khach hang/Du an/Co hoi/Presale/Sale/SLA nam trong info-strip CO DINH
  // (ngoai qc-workspace-body cuon duoc) - "nhay" toi cho cac field nay chi
  // can dua body ve dau (info-strip luon hien san, khong bao gio cuon mat).
  function jumpToAnchor(anchor: string) {
    if (anchor === 'top') {
      if (workspaceBodyRef.current) workspaceBodyRef.current.scrollTop = 0;
      return;
    }
    const el = workspaceBodyRef.current?.querySelector(`[data-qc-anchor="${anchor}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Che do tao moi - toan bo state duoi day chi LOCAL (chua ghi DB) cho toi
  // khi tao record that (createRequest). Khach hang (crm_customers, ho so
  // rieng biet) va Co hoi CRM (Deal) la 2 THUC THE THAT KHAC NHAU trong DB
  // (deal.customerId tro toi 1 crm_customers, co the null) - chon rieng tung
  // cai, KHONG suy quan ly/team tu khach hang (chi Deal moi mang assignment/
  // team that). Quote chi luu duoc deal_id (khong co cot customer_id rieng)
  // nen Khach hang o day chi dung de LOC danh sach Co hoi cho de tim, gia tri
  // THAT su duoc ghi la draftDealId.
  const [draftCustomerId, setDraftCustomerId] = useState(initialCustomerId || '');
  const [customers, setCustomers] = useState<QuoteCustomerOption[]>([]);
  const [customerDrawerOpen, setCustomerDrawerOpen] = useState(false);
  // "Người liên hệ" (redesign Buoc 1) - danh sach Contact THAT cua DUNG
  // draftCustomerId dang chon, CHI tai/hien khi con o che do tao moi (!quote -
  // quote da ton tai giu nguyen snapshot cu, khong doi Contact nua). Dung lai
  // dung API (seedingCrmRepository.listContacts) + 3 quy tac auto-chon
  // (chinh -> tu chon; dung 1 -> tu chon; nhieu khong ai chinh -> de trong;
  // 0 -> de trong) GIONG HET SelectCustomerStep.tsx (luong tao bao gia tu
  // Deal), khong bia lai logic rieng.
  const [draftContactId, setDraftContactId] = useState('');
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [contactsLoadedFor, setContactsLoadedFor] = useState('');
  const [contactsLoading, setContactsLoading] = useState(false);
  // Tai danh sach Contact cua 1 customerId + ap dung dung 3 quy tac auto-chon
  // (chinh -> tu chon; dung 1 -> tu chon; nhieu/0 -> de trong) - tach thanh
  // ham rieng (thay vi chi nam trong useEffect) de DUNG LAI DUOC sau khi tao
  // Contact moi tai cho (xem submitCreateContact ben duoi), khong copy logic
  // 2 lan. `preferContactId` (tuy chon) = ep chon dung ID nay thay vi tu suy
  // theo quy tac (vd Contact VUA tao xong, du no khong phai contact chinh/
  // khong phai contact duy nhat).
  async function refreshContacts(customerId: string, preferContactId?: string) {
    setContactsLoading(true);
    try {
      const list = await seedingCrmRepository.listContacts(customerId);
      setContacts(list);
      setContactsLoadedFor(customerId);
      const preferred = preferContactId ? list.find(c => c.id === preferContactId) : undefined;
      const primary = list.find(c => c.is_primary);
      const autoSelected = preferred || primary || (list.length === 1 ? list[0] : null);
      setDraftContactId(autoSelected?.id || '');
      // Kinh gui/SDT/Email preview PHAI dong bo NGAY theo Contact vua tu
      // chon (hoac de trong neu khong Contact nao) - KHONG fallback ve ten
      // Khach hang/cong ty (dung yeu cau D, xem SelectCustomerStep.tsx).
      setDraftRecipientFields({
        customerRecipient: autoSelected?.name || '',
        customerContactName: autoSelected?.name || '',
        customerPhone: autoSelected?.phone || '',
        customerEmail: autoSelected?.email || '',
      });
      return list;
    } catch {
      setContacts([]);
      setContactsLoadedFor(customerId);
      return [];
    } finally {
      setContactsLoading(false);
    }
  }
  useEffect(() => {
    if (quote) return; // Quote da ton tai - giu nguyen snapshot Contact cu, khong tai lai/doi.
    if (!draftCustomerId) {
      setContacts([]);
      setContactsLoadedFor('');
      setDraftContactId('');
      return;
    }
    let alive = true;
    void refreshContacts(draftCustomerId).then(() => {
      if (!alive) return;
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftCustomerId, quote]);
  function selectDraftContact(contactId: string) {
    const found = contacts.find(c => c.id === contactId);
    setDraftContactId(contactId);
    if (contactId) clearRequiredError('contact');
    setDraftRecipientFields({
      customerRecipient: found?.name || '',
      customerContactName: found?.name || '',
      customerPhone: found?.phone || '',
      customerEmail: found?.email || '',
    });
  }
  // "+ Tạo người liên hệ mới" ngay trong dropdown Người liên hệ - GIONG HET
  // pattern "+ Tạo khách hàng mới" cua dropdown Khach hang o tren (yeu cau
  // rieng "cho tạo người liên hệ tại chỗ tương tự mấy dropdown kia") - CHI
  // POST thang API contact CRM co san (/crm/customers/{id}/contacts, dung
  // API voi CrmContactsPanel.tsx tren trang 360 khach hang), KHONG tao rieng
  // 1 modal CRUD Contact day du (form nay CHI can du de tao nhanh 1 Contact
  // moi roi tu chon lai, khong phai thay the trang quan ly Contact).
  const [createContactOpen, setCreateContactOpen] = useState(false);
  const [createContactBusy, setCreateContactBusy] = useState(false);
  const [createContactError, setCreateContactError] = useState('');
  const [createContactName, setCreateContactName] = useState('');
  const [createContactPhone, setCreateContactPhone] = useState('');
  const [createContactEmail, setCreateContactEmail] = useState('');
  function openCreateContact() {
    setCreateContactName('');
    setCreateContactPhone('');
    setCreateContactEmail('');
    setCreateContactError('');
    setCreateContactOpen(true);
  }
  async function submitCreateContact() {
    if (!draftCustomerId) return;
    if (!createContactName.trim()) {
      setCreateContactError('Vui lòng nhập họ tên.');
      return;
    }
    setCreateContactBusy(true);
    setCreateContactError('');
    try {
      const headersInit: Record<string, string> = { 'Content-Type': 'application/json' };
      if (API_KEY) headersInit['X-API-Key'] = API_KEY;
      const res = await fetch(`${API_BASE_URL}/api/all-platform/crm/customers/${encodeURIComponent(draftCustomerId)}/contacts`, {
        method: 'POST',
        credentials: 'include',
        headers: headersInit,
        body: JSON.stringify({
          name: createContactName.trim(),
          phone: createContactPhone.trim() || null,
          email: createContactEmail.trim() || null,
          is_primary: false,
        }),
      });
      const body = await res.json();
      if (!res.ok || body.success === false) throw new Error(body.message || 'Không tạo được người liên hệ.');
      const createdId = body.data?.id as string | undefined;
      await refreshContacts(draftCustomerId, createdId);
      if (createdId) clearRequiredError('contact');
      setCreateContactOpen(false);
    } catch (err) {
      setCreateContactError(err instanceof Error ? err.message : 'Không tạo được người liên hệ.');
    } finally {
      setCreateContactBusy(false);
    }
  }
  // "Đơn vị phát hành" (redesign Buoc 1) - override tuy chon TREN NEN gia tri
  // mac dinh suy tu mau bao gia dang chon (draftCatalogIssuerCompanyId, dinh
  // nghia o duoi) - '' = chua override, dung nguyen mac dinh cua mau.
  const [issuerCompanies, setIssuerCompanies] = useState<IssuerCompany[]>([]);
  const [draftIssuerCompanyIdOverride, setDraftIssuerCompanyIdOverride] = useState('');
  useEffect(() => {
    void seedingQuoteRepository.getIssuerCompanies().then(setIssuerCompanies).catch(() => setIssuerCompanies([]));
  }, []);
  const [draftDealId, setDraftDealId] = useState('');
  // "+ Tạo cơ hội mới" ngay trong dropdown - BUG THAT DA GAP (gap that su,
  // khong phai gia dinh): khach hang chua co Cơ hội nao thi dropdown chi
  // hien "Không tìm thấy", bat nguoi dung THOAT KHOI form dang dien de di
  // tao Co hoi o cho khac roi quay lai tu dau - mat het du lieu dang go
  // (Hạng mục/scope...). `deals`/`dealsById` la PROP tu component cha
  // (QuoteCenterPage/CrmCustomerDetailPage), khong the goi API cha refetch
  // tu day - luu Co hoi vua tao THEM vao 1 state local, GOP voi prop that
  // moi noi can doc (xem effectiveDeals/effectiveDealsById ben duoi) de hien
  // ngay khong can cho cha tai lai.
  const [locallyCreatedDeals, setLocallyCreatedDeals] = useState<Deal[]>([]);
  const [fetchedCustomerDeals, setFetchedCustomerDeals] = useState<Deal[]>([]);
  // Co hoi nao vua tai XONG (thanh cong hoac loi deu tinh la "xong") cho dung
  // draftCustomerId hien tai - dung lam dieu kien cho auto-chon Co hoi ben
  // duoi, tranh dua voi `deals` prop tu trang cha (vd mo "Yêu cầu hỗ trợ báo
  // giá" ngay luc trang Báo giá chua tai xong danh sach Deal toan he thong -
  // bug thuc te: dropdown hien dung 1 lua chon khi mo tay sau do, nhung
  // auto-chon da dem thieu truoc khi fetch nay kip tra ve nen bo lo oan uong).
  const [fetchedCustomerDealsReadyFor, setFetchedCustomerDealsReadyFor] = useState('');
  useEffect(() => {
    if (quote || !draftCustomerId) {
      setFetchedCustomerDeals([]);
      setFetchedCustomerDealsReadyFor('');
      return;
    }
    let alive = true;
    setFetchedCustomerDealsReadyFor('');
    seedingCrmRepository.getDeals()
      .then(rows => {
        if (!alive) return;
        setFetchedCustomerDeals(rows.filter(d => d.customerId === draftCustomerId));
        setFetchedCustomerDealsReadyFor(draftCustomerId);
      })
      .catch(() => {
        if (!alive) return;
        setFetchedCustomerDeals([]);
        setFetchedCustomerDealsReadyFor(draftCustomerId);
      });
    return () => { alive = false; };
  }, [quote, draftCustomerId]);
  const effectiveDeals = useMemo(() => {
    const map = new Map<string, Deal>();
    [...deals, ...fetchedCustomerDeals, ...locallyCreatedDeals].forEach(deal => map.set(deal.id, deal));
    return [...map.values()];
  }, [deals, fetchedCustomerDeals, locallyCreatedDeals]);
  const effectiveDealsById = useMemo(() => {
    const map = new Map(dealsById);
    fetchedCustomerDeals.forEach(d => map.set(d.id, d));
    locallyCreatedDeals.forEach(d => map.set(d.id, d));
    return map;
  }, [dealsById, fetchedCustomerDeals, locallyCreatedDeals]);
  // Khach hang chi co DUNG 1 co hoi -> tu chon co hoi do (khong bat Sale mo dropdown); nhieu co hoi thi de Sale tu chon.
  // Moi khach chi tu chon 1 lan de khong gianh quyen voi lua chon sau cua Sale.
  const autoDealCustomerRef = useRef<string>('');
  useEffect(() => {
    if (quote || !draftCustomerId || draftDealId || autoDealCustomerRef.current === draftCustomerId) return;
    // Cho fetch rieng theo draftCustomerId tai XONG roi moi dem so Co hoi -
    // `deals` prop (tu trang cha) co the con cu/chua tai luc nguoi dung vua
    // chon khach hang (xem comment o fetchedCustomerDealsReadyFor ben tren).
    if (fetchedCustomerDealsReadyFor !== draftCustomerId) return;
    const candidates = effectiveDeals
      .filter(d => d.customerId === draftCustomerId)
      .filter(d => !lockProject || !draftProjectId || d.projectId === draftProjectId);
    if (candidates.length === 1) {
      autoDealCustomerRef.current = draftCustomerId;
      handleSelectDeal(candidates[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote, draftCustomerId, draftDealId, effectiveDeals, lockProject, fetchedCustomerDealsReadyFor]);
  const CREATE_NEW_DEAL_OPTION = '__create_new_deal__';
  const CREATE_NEW_PROJECT_OPTION = '__create_new_project__';
  // "Tạo dự án mới"/"Tạo cơ hội mới" nhanh ngay trong workspace - tái dùng
  // dung 2 component chuan hoa da co cho toan he thong (ProjectFormModal,
  // DealFormModal) thay vi 1 form rieng tu viet - vua dam bao du field
  // (nguoi phu trach, gia tri du kien, next step...) vua khong tao code
  // trung lap. `agents` chi can fetch 1 lan cho ca 2 modal nay dung chung.
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [dealModalOpen, setDealModalOpen] = useState(false);
  // "+ Tạo cơ hội mới" trong "Cơ hội CRM" (feedback 2026-10-10: dùng ĐÚNG form
  // "+Deal upsell"/"Tạo cơ hội bán hàng" (CreateOpportunityDrawer) thay vì bản
  // "Tạo cơ hội nhanh" (DealFormModal) đơn giản hơn trước đây - khách hàng đã
  // chọn sẵn ở Bước 1 nên CreateOpportunityDrawer có đủ ngữ cảnh. Build 1
  // CrmCustomerRow TỐI THIỂU từ `customers` (QuoteCustomerOption, nhẹ hơn) -
  // CreateOpportunityDrawer tự fetch lại dealCount/ownerId/canEdit thật khi mở
  // (xem effect "Khi doi sang khach hang khac" trong chinh no), khong can day
  // du moi field o day.
  const dealModalCustomer = useMemo<CrmCustomerRow | null>(() => {
    if (!dealModalOpen || !draftCustomerId) return null;
    const option = customers.find(c => c.id === draftCustomerId);
    return {
      id: draftCustomerId,
      customerName: option?.name || option?.label || '',
      companyName: option?.companyName,
      shortName: option?.shortName,
      customerCode: option?.customerCode,
      phone: option?.phone,
      email: option?.email,
      taxCode: option?.taxCode,
    };
  }, [dealModalOpen, draftCustomerId, customers]);
  // "Mau bao gia" - Sale duoc doi lai mau goi y mac dinh (defaultFormId) qua
  // dropdown rieng, CHI o che do tao moi (quoteId=null). '' = chua co goi y
  // nao (dang cho fetch defaultFormId) - fallback ve defaultFormId luc gui.
  const [draftFormId, setDraftFormId] = useState('');
  useEffect(() => {
    if (defaultFormId) setDraftFormId(prev => prev || defaultFormId);
  }, [defaultFormId]);
  // Du an that (migration 097) - lay theo dung khach hang (draftCustomerId),
  // KHONG theo Co hoi (1 Du an co nhieu Co hoi). "" = "Chua thuoc du an".
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [draftProjectId, setDraftProjectId] = useState(initialProjectId || '');
  useEffect(() => {
    if (quoteId !== null) return;
    setDraftCustomerId(initialCustomerId || '');
    setDraftProjectId(initialProjectId || '');
    setDraftDealId(initialDealId || '');
  }, [quoteId, initialCustomerId, initialProjectId, initialDealId]);
  // SLA / han hoan tat noi bo that (migration 097) - datetime-local string,
  // KHAC HOAN TOAN validUntil (hieu luc bao gia voi khach hang).
  const [draftSlaDueAt, setDraftSlaDueAt] = useState('');
  // "Loai bao gia" (migration 112) - phai chon duoc TU BUOC 1 (truoc khi
  // quote that ton tai), mirror dung pattern draftSlaDueAt/draftProjectId.
  const [draftQuoteTypeCodes, setDraftQuoteTypeCodes] = useState<string[]>([]);
  const [quoteTypeOptions, setQuoteTypeOptions] = useState<{ value: string; label: string }[]>([]);
  const [quoteTypeDropdownOpen, setQuoteTypeDropdownOpen] = useState(false);
  const [quoteTypeSearch, setQuoteTypeSearch] = useState('');
  const [quoteTypeQuickAddOpen, setQuoteTypeQuickAddOpen] = useState(false);
  const [quoteTypeManageOpen, setQuoteTypeManageOpen] = useState(false);
  async function reloadQuoteTypeOptions(forceRefresh = false) {
    const res = await allPlatformCategoriesService.getAll('crm_quote_type', { activeOnly: true, forceRefresh });
    const next = (res.data || []).map(c => ({ value: c.code, label: c.name || c.code }));
    setQuoteTypeOptions(next);
    return next;
  }
  useEffect(() => {
    let alive = true;
    reloadQuoteTypeOptions()
      .then(options => {
        if (alive) setQuoteTypeOptions(options);
      })
      .catch(() => {
        if (alive) setQuoteTypeOptions([]);
      });
    return () => {
      alive = false;
    };
  }, []);
  // BUG THAT DA GAP ("bấm nó k hiện tick luôn"): truoc day checkbox controlled
  // THANG theo quote.quoteTypeCodes (du lieu server) - luu lai la 1 request
  // async, nen ngay khi bam, React render lai TRUOC khi request kip xong, ep
  // checkbox ve lai trang thai cu (server chua doi), nhin nhu bam khong an
  // thua gi ca. Fix: dong bo draftQuoteTypeCodes tu quote MOI LOAD/DOI (effect
  // duoi day), roi luon doc/ghi qua state LOCAL nay (optimistic) - luu xuong
  // server chay NGAM phia sau, khong con cho round-trip moi thay doi UI.
  useEffect(() => {
    setDraftQuoteTypeCodes(quote?.quoteTypeCodes || []);
  }, [quote?.id]);
  const currentQuoteTypeCodes = draftQuoteTypeCodes;
  function toggleQuoteTypeCode(code: string) {
    const set = new Set(currentQuoteTypeCodes);
    if (set.has(code)) set.delete(code);
    else set.add(code);
    const next = [...set];
    setDraftQuoteTypeCodes(next);
    if (quote) void persistQuote({ quoteTypeCodes: next }, { silent: true });
  }
  function quoteTypeLabel(code: string): string {
    return quoteTypeOptions.find(o => o.value === code)?.label || code;
  }
  // (D2) Sua truc tiep cac truong snapshot hien thi tren bao gia
  // (quote.data.customerRecipient/customerCompanyName/customerContactName/
  // customerPhone/customerEmail/customerAddress/customerTaxCode) ngay trong
  // Workspace, khi bao gia con o trang thai sua duoc (draft, chua khoa
  // review) - CHI sua field snapshot trong `data` (JSON tai-thoi-diem cua
  // CHINH bao gia nay), KHONG dong den crm_contacts master. Dong bo lai tu
  // `quote` moi lan doi phien ban/tai lai (xem effect ben duoi), tranh giu
  // gia tri cu cua 1 bao gia/version khac.
  // Fix (2026-11-04, "chỗ sửa tt khách hàng thiếu trường... bên cột hiển thị
  // tích nào thì bên sửa khách hàng mới hiển thị thêm trường đó"): TRUOC DAY
  // chi 4 truong co dinh (Kinh gui/Nguoi lien he/SDT/Email), bo qua 3 truong
  // con lai (Khach hang/Dia chi/Ma so thue) VA khong theo dung trang thai
  // tick/bo tick cua picker "Cot hien thi" (QuoteColumnVisibilityPicker +
  // quoteCustomerFields.ts). Gio dung CHUNG nguon voi picker do -
  // RECIPIENT_FIELD_KEYS liet ke DU ca 7 key co the co, giu object co ca 7
  // (khong chi truong dang hien) de khong mat du lieu field dang AN khi Luu.
  // sellerContactNameOverride/sellerPhone/sellerEmail (2026-11-04, "cho sửa
  // bên khu vực ng liên hệ luôn") - khoi "Người liên hệ" (sellerContact) tren
  // tai lieu, KHAC voi "Thông tin khách hàng" (customer*) o tren - xem
  // QuoteDocumentRenderer.tsx. sellerPhone/sellerEmail doc thang tu
  // quote.data (fieldValue) nen sua truc tiep la len ngay; rieng ten uu tien
  // override MOI (sellerContactNameOverride) hon ten Sale duoc gan tu dong.
  const RECIPIENT_FIELD_KEYS = ['customerRecipient', 'customerCompanyName', 'customerContactName', 'customerPhone', 'customerEmail', 'customerAddress', 'customerTaxCode', 'sellerContactNameOverride', 'sellerPhone', 'sellerEmail'] as const;
  function emptyRecipientFields(): RecipientSnapshot {
    return Object.fromEntries(RECIPIENT_FIELD_KEYS.map(key => [key, ''])) as RecipientSnapshot;
  }
  const [draftRecipientFields, setDraftRecipientFields] = useState<RecipientSnapshot>(emptyRecipientFields());
  useEffect(() => {
    const next = emptyRecipientFields();
    for (const key of RECIPIENT_FIELD_KEYS) {
      const value = quote?.data?.[key];
      if (typeof value === 'string') next[key] = value;
    }
    setDraftRecipientFields(next);
  }, [quote?.id, quote?.versionNumber]);
  function persistRecipientField(key: string, value: string) {
    if (!quote) return;
    if ((quote.data?.[key] as string | undefined) === value) return;
    void persistQuote({ data: { ...quote.data, [key]: value } });
  }
  function persistRecipientFields(patch: Record<string, string>) {
    if (!quote) return;
    let hasChange = false;
    const nextData = { ...(quote.data || {}) };
    for (const [key, val] of Object.entries(patch)) {
      if (nextData[key] !== val) {
        nextData[key] = val;
        hasChange = true;
      }
    }
    if (!hasChange) return;
    void persistQuote({ data: nextData });
  }
  const [draftTitle, setDraftTitle] = useState('');
  const [draftScope, setDraftScope] = useState('');
  const [draftCustomBlocks, setDraftCustomBlocks] = useState<CustomBlock[]>([]);
  const [draftPaymentPlan, setDraftPaymentPlan] = useState<PaymentPlanRow[]>([]);
  const [draftSummary, setDraftSummary] = useState('');
  const [draftExpectedProducts, setDraftExpectedProducts] = useState('');
  const [draftInternalNote, setDraftInternalNote] = useState('');
  const [autofillMessage, setAutofillMessage] = useState('');
  const [draftTechnicalOwnerId, setDraftTechnicalOwnerId] = useState('');
  const [draftQuoteOwnerId, setDraftQuoteOwnerId] = useState('');
  const [draftVisibleColumns, setDraftVisibleColumns] = useState<string[] | undefined>(undefined);
  const [draftVisibleSummaryFields, setDraftVisibleSummaryFields] = useState<string[] | undefined>(undefined);
  const [draftVisibleCustomerFields, setDraftVisibleCustomerFields] = useState<string[] | undefined>(undefined);
  const [draftHiddenDocumentSections, setDraftHiddenDocumentSections] = useState<string[] | undefined>(undefined);
  // BUG THAT DA GAP ("go Chiet khau tong khi chua co quote thi khong co tac
  // dung gi ca"): o quickbar (~4448), onChange goc chi goi
  // setQuote(prev => prev ? {...} : prev) - khi CHUA co `quote` (dang tao moi,
  // chua luu lan nao) day la no-op tuyet doi, gia tri go vao KHONG phan anh
  // duoc vao dau (ke ca popup preview) cho toi khi quote duoc tao. Them state
  // rieng mirror dung pattern `draftPaymentTermsDays` da co san trong file nay.
  const [draftOverallDiscountPercent, setDraftOverallDiscountPercent] = useState<number | null | undefined>(undefined);
  const [draftOverallDiscountAmount, setDraftOverallDiscountAmount] = useState<number | null | undefined>(undefined);
  const [overallDiscountInputMode, setOverallDiscountInputMode] = useState<'percent' | 'amount'>('percent');
  useEffect(() => {
    if (quote?.data?.overallDiscountType) {
      setOverallDiscountInputMode(quote.data.overallDiscountType);
    } else if (
      typeof quote?.data?.overallDiscountAmount === 'number' &&
      quote.data.overallDiscountAmount > 0 &&
      (quote.overallDiscountPercent == null || (quote.overallDiscountPercent > 0 && quote.overallDiscountPercent % 1 !== 0))
    ) {
      setOverallDiscountInputMode('amount');
    } else {
      setOverallDiscountInputMode('percent');
    }
  }, [quote?.id]);
  const [requiredFieldErrors, setRequiredFieldErrors] = useState<Record<string, string>>({});

  function focusFirstRequiredError(errors: Record<string, string>) {
    const firstKey = Object.keys(errors)[0];
    if (!firstKey) return;
    window.requestAnimationFrame(() => {
      const root = workspaceBodyRef.current?.closest('.qc-workspace') || document;
      const field = root.querySelector<HTMLElement>(`[data-qc-required="${firstKey}"]`);
      field?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      field?.querySelector<HTMLElement>('input, button, select, textarea')?.focus();
    });
  }

  function clearRequiredError(key: string) {
    setRequiredFieldErrors(current => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function validateRequiredWorkspaceFields(existingQuote?: Quote | null) {
    const errors: Record<string, string> = {};
    const selectedDealId = existingQuote?.dealId || draftDealId;
    const customerId = existingQuote ? effectiveDealsById.get(selectedDealId || '')?.customerId : draftCustomerId;
    const formId = existingQuote?.quoteFormId || draftFormId || defaultFormId;
    const technicalOwnerId = existingQuote?.technicalOwnerId || draftTechnicalOwnerId;
    const quoteOwnerId = existingQuote?.quoteOwnerId || draftQuoteOwnerId;
    const slaDueAt = existingQuote?.slaDueAt || datetimeLocalValueToIso(draftSlaDueAt);
    if (!customerId) errors.customer = 'Vui lòng chọn khách hàng.';
    // "Người liên hệ"/"Đơn vị phát hành"/"Hạng mục & cấu trúc giá" la phan
    // thuong mai cua Sale (feedback 2026-09-25 "presale bỏ luôn chỗ người
    // liên hệ, này phase của sale... hạng mục & cấu trúc giá cho nằm bên sale
    // luôn") - KHONG con bat buoc o Buoc 1 (beyondStep1=false, Presale tao
    // yeu cau/Bàn giao) nua, ke ca luc tao moi. Field/UI tuong ung cung da AN
    // khoi Buoc 1 (xem beyondStep1 o Nguoi lien he/Don vi phat hanh, o day
    // CHI can dong bo lai validate cho KHOP - truoc day van bat buoc luc tao
    // (!existingQuote) du field da bi an, khien Presale KHONG THE Luu/Bàn
    // giao duoc (bug that da gap, "ở bước 1 đang không lưu, bàn giao cũng
    // không được"). Tu Buoc 2 (beyondStep1) Sale se tu dien 3 muc nay qua UI
    // rieng cua ho, khong con validate cung o day (mirror dung nguyen tac cu
    // "bao gia cu co the chua tung co Contact/Issuer" - gio ap dung ca cho
    // luong tao moi).
    if (beyondStep1 && !selectedDealId) errors.deal = 'Vui lòng chọn cơ hội CRM.';
    if (!formId) errors.form = 'Vui lòng chọn mẫu báo giá.';
    if (!technicalOwnerId) errors.presale = 'Vui lòng chọn Presale.';
    if (!quoteOwnerId) errors.sale = 'Vui lòng chọn Sale.';
    if (!slaDueAt || new Date(slaDueAt).getTime() <= Date.now()) errors.sla = 'Vui lòng chọn hạn hoàn tất trong tương lai.';
    setRequiredFieldErrors(errors);
    focusFirstRequiredError(errors);
    return Object.keys(errors).length === 0;
  }
  // Che do tao moi (chua co quote.id that) - dieu khoan thanh toan/CK tong
  // van phai nhap duoc NGAY, luu tam local roi gop vao data.customBlocks
  // that luc tao quote (createRequest) - KHONG doi thanh 1 luong luu rieng
  // thu 2.
  const [draftPaymentTermsDays, setDraftPaymentTermsDays] = useState('30');
  const [draftExtraTerms, setDraftExtraTerms] = useState<{ id: string; title: string; content: string }[]>([]);
  const [recentDealQuote, setRecentDealQuote] = useState<Quote | null>(null);
  // "Chon tu danh muc" - lay THANG tu CRM -> San pham & dich vu (dung
  // serviceCatalogRepository.list(), CHINH LA repository ma man "Mau bao
  // gia" (QuoteFormBuilderPage) dang dung) - KHONG con phu thuoc
  // quote_form_catalog_links, khong con bao "mau chua lien ket danh muc".
  const [catalogModalOpen, setCatalogModalOpen] = useState(false);
  const [catalogTree, setCatalogTree] = useState<ServiceCatalogItem[] | null>(null);
  // quote?.id (hoac null luc dang tao moi) tai THOI DIEM fetch catalogTree
  // gan nhat - dung de biet co can fetch LAI hay khong khi quote chuyen tu
  // "chua co" sang "da luu that" (xem openCatalogPicker()).
  const [catalogTreeQuoteId, setCatalogTreeQuoteId] = useState<string | null>(null);
  // "Tạo nhanh sản phẩm/nhóm sản phẩm ngay trong popup chọn từ danh mục" +
  // "Nhận biết hạng mục đã có trong Sản phẩm & dịch vụ" (2 yeu cau dung
  // CHUNG QuickAddProductModal - xem file rieng). `quickAddProductTarget`
  // phan biet 2 luong gọi: 'newRow' (nut "+ Sản phẩm mới" trong popup Chọn
  // tu danh muc - san pham tao xong THEM THANH 1 DONG MOI trong bao gia) vs
  // { linkIndex } (bam dau "+" canh 1 hang muc da co san trong bao gia -
  // san pham tao xong CHI GAN ID nguoc lai dong do, KHONG tao dong moi).
  const [quickAddProductTarget, setQuickAddProductTarget] = useState<'newRow' | { linkIndex: number; locked?: boolean } | null>(null);
  // Sua san pham ngay trong popup "Chon san pham / dich vu" (dung chinh QuickAddProductModal o che do sua).
  const [quickEditProduct, setQuickEditProduct] = useState<ServiceCatalogItem | null>(null);
  // BUG THAT DA GAP ("tự động thêm thẳng vào báo giá ngay sau khi lưu sản
  // phẩm"): luong 'newRow' TRUOC DAY tu goi catalogAdd.handleAddSelected()
  // ngay sau khi tao xong - sai vi Sale co the tao nham hoac muon tao nhieu
  // san pham TRUOC KHI ap dung. Dung luong: chi luu id vua tao vao day, Picker
  // (van dang mo) se TU TICH CHON no (xem prop autoSelectId cua
  // CatalogPickerModal) - Sale tu kiem tra roi bam "+ Thêm vào báo giá" nhu
  // binh thuong, KHONG con dong nao tu dong them dong vao bao gia nua.
  const [autoSelectCatalogItemId, setAutoSelectCatalogItemId] = useState<string | null>(null);
  const [catalogHydratingItem, setCatalogHydratingItem] = useState<ServiceCatalogItem | null>(null);
  const [catalogHydrationRetryItem, setCatalogHydrationRetryItem] = useState<ServiceCatalogItem | null>(null);
  const [catalogHydrationError, setCatalogHydrationError] = useState<string | null>(null);
  const [quickAddGroupOpen, setQuickAddGroupOpen] = useState(false);
  const [pickerGroupFilter, setPickerGroupFilter] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogTargetSectionId, setCatalogTargetSectionId] = useState('');
  // "+" rieng tren TUNG dong hang muc (yeu cau rieng "thao tác thêm hạng
  // mục") - chen NGAY SAU dung dong do (khac voi catalogTargetSectionId chi
  // dam bao "cuoi 1 Muc cha"). Uu tien HON catalogTargetSectionId trong
  // addItemsFromCatalog() khi ca 2 cung duoc set - xem ham do.
  const [catalogInsertAfterIndex, setCatalogInsertAfterIndex] = useState<number | null>(null);
  // "Batch" cac hang muc vua chon nhieu tu Danh muc cung 1 luc (yeu cau rieng
  // "đánh dấu là một batch và giữ trạng thái được chọn... nhập Giá vốn ở
  // dòng đầu tiên -> auto fill cùng Giá vốn cho cả batch") - chi la trang
  // thai CUC BO o Workspace (khong luu DB, khong can ton tai qua lan tai
  // lai), reset moi khi them 1 batch MOI (thay the batch cu, khong cong don).
  const [costBatchIds, setCostBatchIds] = useState<string[]>([]);
  const [zoneAdding, setZoneAdding] = useState(false);
  // Bang gia VPS Zone (migration 106) - nguon THU 2 song song voi danh muc
  // noi bo hien co, KHONG doi luong cu. `catalogSource` chi anh huong modal
  // "Chon tu danh muc" dang mo - chua co du lieu Zone (issuer khac SecurityZone)
  // thi list rong, khong loi.
  const [catalogSource, setCatalogSource] = useState<'internal' | 'zone'>('internal');
  const [priceBookItems, setPriceBookItems] = useState<PriceBookItem[] | null>(null);
  const [priceBookLoading, setPriceBookLoading] = useState(false);
  // "Chi tiet gia" drawer - chi mo cho dong co priceBookItemId (Zone), doc
  // TU priceBookSnapshot da dong cung tren chinh dong do, KHONG goi lai API
  // price book goc (dung nguyen tac an bien cua snapshot).
  const [priceBookDrawerIndex, setPriceBookDrawerIndex] = useState<number | null>(null);
  // Drawer "Chi tiet hang muc" CHUNG (yeu cau chung, khong rieng nguon nao) -
  // mo cho MOI dong hang muc (nhap tay/catalog/Zone), khac priceBookDrawerIndex
  // o tren (CHI danh cho dong Zone, hien cong thuc gia). Dung khi ten hang muc
  // bi cat ngan trong bang (nhieu cot), xem toan bo + sua field co quyen.
  const [itemDetailDrawerIndex, setItemDetailDrawerIndex] = useState<number | null>(null);
  // Snapshot dong tai THOI DIEM mo drawer - dung de HUY sua doi neu nguoi
  // dung dong (X/"Đóng") ma KHONG bam "Lưu" (bug that da gap: sua nham gia
  // tri roi bam X, blur cua input tu dong fire TRUOC khi modal dong, khien
  // persistQuote() im lang chay va luu nham gia tri sai - gio inputs trong
  // drawer nay KHONG con tu luu qua onBlur nua, chi luu that khi bam "Lưu"
  // ro rang; dong khong luu se phuc hoi lai dung snapshot nay).
  const [itemDetailDrawerSnapshot, setItemDetailDrawerSnapshot] = useState<QuoteItem | null>(null);
  const [costOverrideModal, setCostOverrideModal] = useState<{ index: number; reason: string; value: number | null } | null>(null);
  // "Chỉnh Phạm vi bảo hành & Ghi chú/Khuyến mãi" (popover rieng, KHONG them
  // cot vao bang) - luu vao DUNG field quote_item.warrantyScope + quote_item.note
  // da co san (note dung cho "Mẫu ưu đãi combo (Markee)", xem quoteConfig.ts).
  // readOnly khi quote da khoa/khong con quyen sua (Buoc 3/da duyet) - van xem
  // duoc, chi khong sua. "Nội dung công việc" (quote_item.description) TRUOC
  // DAY cung sua o day - da chuyen ra textarea sua truc tiep ngay duoi ten
  // hang muc trong bang (yeu cau ro rang "chỉnh được ở đây luôn, không cần
  // bấm vào chỉnh nữa"), popover nay gio giu "Phạm vi bảo hành" + "Ghi chú/
  // Khuyến mãi".
  const [descriptionPopoverIndex, setDescriptionPopoverIndex] = useState<number | null>(null);
  const [warrantyDraftText, setWarrantyDraftText] = useState('');
  const [noteDraftText, setNoteDraftText] = useState('');
  function openDescriptionPopover(index: number) {
    setDescriptionPopoverIndex(index);
    setWarrantyDraftText(itemsDraft[index]?.warrantyScope || '');
    setNoteDraftText(itemsDraft[index]?.note || '');
  }
  function saveDescriptionPopover() {
    if (descriptionPopoverIndex == null) return;
    const idx = descriptionPopoverIndex;
    // BUG THAT DA GAP (tranh lap lai o day): setItemsDraft la async, goi
    // persistQuote({}, ...) NGAY SAU trong cung 1 ham se doc lai itemsDraft
    // CU (closure cua lan render nay, chua kip cap nhat) - dung DUNG pattern
    // da co san o applyFillDown/doApplyQuickMarkup: tinh mang MOI truoc, set
    // state VA truyen thang mang do vao persistQuote({ items: next }) thay
    // vi de no tu doc itemsDraft.
    const next = itemsDraft.map((row, i) => (i === idx ? { ...row, warrantyScope: warrantyDraftText.trim() || null, note: noteDraftText.trim() || null } : row));
    setItemsDraft(next);
    if (quote) void persistQuote({ items: next }, { silent: true });
    setDescriptionPopoverIndex(null);
  }
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const previewPrintRootRef = useRef<HTMLDivElement | null>(null);
  // "chỉnh xoay ngang, xoay dọc, căn chỉnh cột ở đây luôn" - toolbar Dọc/Ngang
  // + kéo độ rộng cột nằm NGAY TRONG popup "Bản xem trước cho khách hàng"
  // (khong con phai bam THEM 1 nut "Xem trước khi in" de mo 1 lop modal khac
  // nua - da bo QuotePrintPreviewModal, dieu khien TRUC TIEP renderer duy
  // nhat cua popup nay qua printPreviewMode/printOrientation, dung y het
  // PublicQuotePage.tsx/QuoteDetailPage.tsx).
  const [printOrientation, setPrintOrientation] = useState<'portrait' | 'landscape'>('portrait');
  // "Xuất Excel" (yêu cầu CloudGate qua Zalo, 2026-11-20) - cờ rời cho đúng 1
  // nút bấm, không chặn các action khác trong modal lúc đang xuất.
  const [exportingExcel, setExportingExcel] = useState(false);
  const [printResetKey, setPrintResetKey] = useState(0);
  // Nut "Lưu" trong popup (y het toolbar in o QuoteDetailPage/PDF chinh
  // thuc): do rong cot keo tay moi nhat tu QuoteDocumentRenderer. Quote da
  // ton tai -> QuotePrintLayoutSaveButton goi thang /print-layout-prefs; CHUA
  // tao (Buoc 1 tao moi) -> giu o draftPrintLayoutPrefs, gui kem
  // data.printLayoutPrefs luc createRequest().
  const [printColumnWidths, setPrintColumnWidths] = useState<Record<string, number> | null>(null);
  const [draftPrintLayoutPrefs, setDraftPrintLayoutPrefs] = useState<{ orientation: 'portrait' | 'landscape'; columnWidths: Record<string, number> } | null>(null);
  useEffect(() => {
    const prefs = quote?.data?.printLayoutPrefs;
    setPrintOrientation(prefs?.orientation || 'portrait');
    setPrintColumnWidths(prefs?.columnWidths && Object.keys(prefs.columnWidths).length ? prefs.columnWidths : null);
    setPrintResetKey(key => key + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id]);
  const [sendModalOpen, setSendModalOpen] = useState(false);
  const [approveModalOpen, setApproveModalOpen] = useState(false);
  // Section 5 - Admin duyet ngoai le theo version: modal RIENG, chi mo khi
  // backend tra "quote_requires_exception_reason" (Rule Engine gan nhat
  // result != 'pass'). evaluation = snapshot ket qua rule de hien ro dang
  // chan vi ly do gi (khong bat nguoi dung tu doan).
  const [exceptionApprovalModal, setExceptionApprovalModal] = useState<{
    open: boolean;
    reason: string;
    evaluation: { result?: string; details?: unknown } | null;
  }>({ open: false, reason: '', evaluation: null });
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [requestChangesModalOpen, setRequestChangesModalOpen] = useState(false);
  const [requestChangesSection, setRequestChangesSection] = useState<'technical' | 'pricing'>('pricing');
  const [requestChangesReason, setRequestChangesReason] = useState('');
  const [sendRecipientEmail, setSendRecipientEmail] = useState('');
  const [sendRecipientName, setSendRecipientName] = useState('');
  const [sendRecipientSource, setSendRecipientSource] = useState<string | null>(null);
  const [sendSubject, setSendSubject] = useState('');
  const [sendMessage, setSendMessage] = useState('');
  const [sendAttachPdf, setSendAttachPdf] = useState(false);
  const [sendAvailability, setSendAvailability] = useState<{ available: boolean; reason: string | null } | null>(null);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendSuccess, setSendSuccess] = useState(false);
  const [sendIdempotencyKey, setSendIdempotencyKey] = useState('');
  // "Xem lich su gui" (Checkpoint D, phase Da phat hanh/Da gui) - repository
  // + backend da co san (get_quote_delivery_log/getQuoteDeliveryLog) nhung
  // CHUA co UI nao dung toi - bo sung modal + nut footer that.
  const [deliveryLogModal, setDeliveryLogModal] = useState<{ open: boolean; loading: boolean; entries: QuoteDeliveryLogEntry[]; error: string | null }>({
    open: false, loading: false, entries: [], error: null,
  });

  // ── Rule engine duyet bao gia (migration 091) - CHI CON HIEN THI o day (xem
  // card "Quy tắc phê duyệt" ben duoi); sua that chuyen sang trang rieng
  // "Cài đặt báo giá" (components/all-platform/admin/QuoteApprovalRuleSettings.tsx,
  // menu Quan ly CRM) - khong con modal sua ngay trong workspace nay nua. ──
  const [ruleSet, setRuleSet] = useState<QuoteApprovalRuleSet | null>(null);
  const [ruleSetLoaded, setRuleSetLoaded] = useState(false);
  const [ruleEvaluation, setRuleEvaluation] = useState<QuoteRuleEvaluation | null>(null);

  // ── Owner-picker Presale/Sale (migration 095) - THAY the "agents" cu (chi
  // admin/leader, dung cho gan SDR/quan ly Deal CRM, KHONG dung cho owner
  // bao gia) bang 2 danh sach rieng loc theo quote_business_role that. ────
  const [presaleUsers, setPresaleUsers] = useState<QuoteBusinessRoleUser[] | null>(null);
  const [saleUsers, setSaleUsers] = useState<QuoteBusinessRoleUser[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    usersService.getUsersByQuoteBusinessRole('presale').then(res => {
      if (!cancelled) setPresaleUsers(res.success ? (res.data || []) : []);
    }).catch(() => { if (!cancelled) setPresaleUsers([]); });
    usersService.getUsersByQuoteBusinessRole('sale').then(res => {
      if (!cancelled) setSaleUsers(res.success ? (res.data || []) : []);
    }).catch(() => { if (!cancelled) setSaleUsers([]); });
    return () => { cancelled = true; };
  }, []);

  // Nguoi tao la Sale/Both -> mac dinh gan CHINH HO lam quote_owner_id o
  // create-mode (dung yeu cau "Neu nguoi tao la Sale/Both va co quyen, co
  // the mac dinh gan chinh nguoi tao") - CHI khi chua co quote that va chua
  // tu chon ai khac, van cho phep chon lai binh thuong.
  useEffect(() => {
    if (quote || draftQuoteOwnerId || !saleUsers || !user?.id) return;
    if (saleUsers.some(u => u.id === user.id)) {
      setDraftQuoteOwnerId(user.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleUsers, user?.id, quote]);

  // Tuong tu Sale o tren - nguoi tao la Presale/Both -> mac dinh gan CHINH
  // HO lam technical_owner_id (Presale) o create-mode, khong bat tu chon lai
  // tu dau (bug/thieu sot that da gap: chi Sale duoc tu gan, Presale luon
  // "Chua gan" du nguoi dang login chinh la Presale).
  useEffect(() => {
    if (quote || draftTechnicalOwnerId || !presaleUsers || !user?.id) return;
    if (presaleUsers.some(u => u.id === user.id)) {
      setDraftTechnicalOwnerId(user.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presaleUsers, user?.id, quote]);

  // Card "Phan cong & SLA" (CHI o day thoi, khong dung o bat ky owner-picker
  // nao khac trong file nay) - gop chung Presale+Sale thanh 1 danh sach duy
  // nhat, hien CA 2 dropdown Presale va Sale deu thay het nhung ai co
  // quote_business_role la presale/sale/both - thay vi loc rieng tung ben
  // nhu truoc (presaleUsers chi Presale/Both, saleUsers chi Sale/Both).
  const businessRoleUsers = useMemo(() => {
    const map = new Map<string, QuoteBusinessRoleUser>();
    for (const u of presaleUsers || []) map.set(u.id, u);
    for (const u of saleUsers || []) map.set(u.id, u);
    return Array.from(map.values());
  }, [presaleUsers, saleUsers]);

  function businessRoleLabel(role?: string | null): string {
    if (role === 'presale') return 'Presale';
    if (role === 'sale') return 'Sale';
    if (role === 'both') return 'Presale & Sale';
    return '';
  }
  function systemRoleLabel(role?: string): string {
    if (role === 'admin') return 'Admin';
    if (role === 'leader') return 'Leader';
    return 'Member';
  }
  function ownerOptionLabel(u: QuoteBusinessRoleUser): string {
    const parts = [repairUtf8Mojibake(u.name), systemRoleLabel(u.role), businessRoleLabel(u.quote_business_role)].filter(Boolean);
    return parts.join(' · ');
  }
  // Ten hien thi cho 1 owner id DA GAN - phai tim ca trong danh sach
  // presale/sale (khong chi "agents" cu) de nguoi da gan truoc do (vd tung
  // la Presale nhung Admin vua bo gan business role) van hien dung TEN, KHONG
  // hien "Không rõ"/"undefined".
  const businessRoleUsersById = useMemo(() => {
    const map = new Map<string, QuoteBusinessRoleUser>();
    for (const u of presaleUsers || []) map.set(u.id, u);
    for (const u of saleUsers || []) map.set(u.id, u);
    return map;
  }, [presaleUsers, saleUsers]);
  function ownerNameFor(id?: string | null): string {
    if (!id) return 'Chưa gán';
    if (id === user?.id && user?.name) return repairUtf8Mojibake(user.name);
    const found = businessRoleUsersById.get(id);
    if (found) return ownerOptionLabel(found);
    const agentName = agentsById.get(id);
    return agentName ? repairUtf8Mojibake(agentName) : 'Không rõ (đã bỏ vai trò báo giá)';
  }
  /** Chi TEN THUAN (khong kem "· Leader · Presale & Sale" nhu ownerNameFor -
   * cai do danh cho label dropdown, KHONG phai de hien tren tai lieu bao gia
   * "Người liên hệ") - yeu cau rieng "hiển thị tên thôi k hiện Leader/
   * Presale & Sale". */
  function plainNameFor(id?: string | null): string | undefined {
    if (!id) return undefined;
    if (id === user?.id && user?.name) return repairUtf8Mojibake(user.name);
    const found = businessRoleUsersById.get(id);
    if (found) return repairUtf8Mojibake(found.name);
    const agentName = agentsById.get(id);
    return agentName ? repairUtf8Mojibake(agentName) : undefined;
  }
  // `action` tuy chon - yeu cau rieng "cho + sp và dv ở đâu luôn bro nếu
  // quên sao": toast bao "Báo giá đã khoá..." truoc day CHI la text, nguoi
  // dung phai tu nho di bam "Tạo phiên bản mới" o dau khac - gio toast co
  // luon 1 nut hanh dong ngay tai cho, bam la mo thang luong tao phien ban
  // (KHONG chi huong dan suong). Tham so tuy chon nen KHONG anh huong cac
  // showToast(...) khac dang khong truyen action.
  const [workspaceToast, setWorkspaceToast] = useState<{ ok: boolean; text: string; action?: { label: string; onClick: () => void } } | null>(null);

  function showToast(ok: boolean, text: string, action?: { label: string; onClick: () => void }) {
    setWorkspaceToast({ ok, text, action });
    window.setTimeout(() => setWorkspaceToast(null), action ? 8000 : 4000);
  }

  // Nhan biet CU THE nut nao dang chay (khong dung chung 1 boolean `busy` mo
  // ho cho MOI nut - bug de gap: nhieu nut cung disable/spinner nhung khong
  // ro dang cho hanh dong nao, nguoi dung khong biet dang cho gi). Cac ham
  // async lien quan gan/xoa key nay quanh setBusy(true)/false.
  type WorkspaceAction = 'draftSave' | 'handoff' | 'reviewPricing' | 'requestChanges' | 'approve' | 'publish' | 'send';
  const ACTION_LOADING_LABELS: Record<WorkspaceAction, string> = {
    draftSave: 'Đang lưu…',
    handoff: 'Đang lưu và bàn giao…',
    reviewPricing: 'Đang gửi duyệt…',
    requestChanges: 'Đang gửi yêu cầu…',
    approve: 'Đang duyệt…',
    publish: 'Đang phát hành…',
    send: 'Đang gửi…',
  };
  const [activeAction, setActiveAction] = useState<WorkspaceAction | null>(null);
  /** Noi dung nut khi dang chay: spinner nho + chu mo ta (khong bao gio chi
   * hien spinner tron - accessibility, nguoi dung phai biet dang cho gi). */
  function actionButtonContent(key: WorkspaceAction, idleContent: React.ReactNode) {
    if (busy && activeAction === key) {
      return (
        <>
          <span className="qc-btn-spinner" aria-hidden="true" />
          {ACTION_LOADING_LABELS[key]}
        </>
      );
    }
    return idleContent;
  }

  // Bo quy tac active - doc 1 lan (khong phu thuoc quote - "Create mode chua
  // co du lieu van phai render card").
  useEffect(() => {
    let cancelled = false;
    seedingQuoteRepository.getActiveQuoteApprovalRuleSet().then(result => {
      if (!cancelled) setRuleSet(result);
    }).catch(() => {
      if (!cancelled) setRuleSet(null);
    }).finally(() => {
      if (!cancelled) setRuleSetLoaded(true);
    });
    return () => { cancelled = true; };
  }, []);

  // Danh gia LAI THAT moi lan bao gia thay doi (khong chi doc snapshot cu -
  // neu khong, card se hien "Chua co du lieu" ngay ca khi bao gia da co day
  // du gia von/gia ban, vi CHUA CO lan danh gia nao duoc luu tu truoc toi
  // gio - danh gia chi tung chay tu dong luc "Hoan tat phan gia ban"). Goi
  // evaluate-rules() de vua tinh LAI so that vua luu snapshot moi, thay vi
  // cho toi luc chuyen buoc.
  useEffect(() => {
    if (!quote?.id) {
      setRuleEvaluation(null);
      return;
    }
    let cancelled = false;
    seedingQuoteRepository.evaluateQuoteRules(quote.id).then(result => {
      if (!cancelled) setRuleEvaluation(result);
    }).catch(() => {
      if (!cancelled) setRuleEvaluation(null);
    });
    return () => { cancelled = true; };
  }, [quote?.id, quote?.updatedAt]);

  const RULE_LABELS: Record<QuoteApprovalRuleType, { label: string; description: string; unit: string }> = {
    gross_margin_percent: { label: 'Gross margin tối thiểu', description: 'Margin = (Giá sau CK − Cost) / Giá sau CK.', unit: '%' },
    gross_profit_amount: { label: 'Lợi nhuận gộp tối thiểu', description: 'Giá bán sau chiết khấu phải tạo đủ gross profit.', unit: 'đ' },
    discount_percent: { label: 'Chiết khấu thương mại tối đa', description: 'Vượt ngưỡng phải chuyển người có quyền duyệt.', unit: '%' },
    payment_terms_days: { label: 'Thời hạn thanh toán tối đa', description: 'Điều khoản dài hơn ngưỡng được xem là ngoại lệ.', unit: 'ngày' },
  };

  // Bang "Hang muc & cau truc gia" - state edit LOCAL, dong bo lai tu
  // quote.items moi lan quote thay doi (sau khi load/luu). Luu that qua
  // updateQuote() - RPC quote_update XOA HET roi CHEN LAI toan bo item moi
  // lan goi (khong phai partial update) nen MOI LAN luu deu phai gui DU CA
  // data LAN items hien tai, neu khong se VO TINH XOA SACH item/data con lai
  // (bug thuc te phat hien khi doc lai RPC, khong phai gia dinh).
  const [itemsDraft, setItemsDraft] = useState<QuoteItem[]>([]);
  // Ctrl+Z/Ctrl+Y (hoan tac/lam lai) cho bang "Hang muc & cau truc gia" -
  // yeu cau "giong Excel", chi trong PHIEN dang mo (khong luu lau dai qua
  // F5/dong modal, dung y "mat lich su khi dong modal/F5"). Khong refactor
  // tung noi goi setItemsDraft rai rac khap file (qua nhieu cho, de sot/vo
  // tinh doi hanh vi) - thay vao do THEO DOI moi lan itemsDraft thuc su DOI
  // qua useEffect, tu dong day snapshot CU vao undo stack. Gom cac thay doi
  // lien tiep trong 800ms thanh 1 buoc (go chu/keo thanh truot gia lien tuc
  // khong bi bam vun thanh hang chuc buoc Ctrl+Z moi ky tu).
  const undoStackRef = useRef<QuoteItem[][]>([]);
  const redoStackRef = useRef<QuoteItem[][]>([]);
  const lastHistoryPushRef = useRef<number>(0);
  const isUndoRedoActionRef = useRef(false);
  const prevItemsDraftRef = useRef<QuoteItem[]>(itemsDraft);
  useEffect(() => {
    if (isUndoRedoActionRef.current) {
      isUndoRedoActionRef.current = false;
      prevItemsDraftRef.current = itemsDraft;
      return;
    }
    if (prevItemsDraftRef.current === itemsDraft) return;
    const now = Date.now();
    if (now - lastHistoryPushRef.current > 800) {
      undoStackRef.current.push(prevItemsDraftRef.current);
      if (undoStackRef.current.length > 50) undoStackRef.current.shift();
      redoStackRef.current = [];
    }
    lastHistoryPushRef.current = now;
    prevItemsDraftRef.current = itemsDraft;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsDraft]);
  function undoItemsDraft() {
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop()!;
    redoStackRef.current.push(itemsDraft);
    isUndoRedoActionRef.current = true;
    setItemsDraft(prev);
    showToast(true, 'Đã hoàn tác.');
  }
  function redoItemsDraft() {
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop()!;
    undoStackRef.current.push(itemsDraft);
    isUndoRedoActionRef.current = true;
    setItemsDraft(next);
    showToast(true, 'Đã làm lại.');
  }
  const [itemsFullscreen, setItemsFullscreen] = useState(false);
  const [selectedDiscountRowKeys, setSelectedDiscountRowKeys] = useState<Set<string>>(new Set());
  // Chon nhieu thanh phan CON trong 1 Combo (bundle) de xoa 1 lan (yeu cau
  // "có thêm cái checkbox để chọn các mục nào sẽ xoá cho nhanh") - khac
  // selectedDiscountRowKeys (danh cho dong THUONG trong itemsDraft that su,
  // dong Combo child chi la dong TINH TOAN de hien thi tu bundleSnapshot,
  // khong nam trong itemsDraft nen can 1 co che chon rieng). Key = ket hop
  // parentIndex + child.id (child.id da duy nhat trong 1 bundle, nhung
  // khong duy nhat giua nhieu bundle khac nhau trong cung bao gia).
  const [selectedBundleChildKeys, setSelectedBundleChildKeys] = useState<Set<string>>(new Set());
  // Modal xac nhan "GÓI TÙY CHỈNH / GIỮ GIÁ GÓI CỐ ĐỊNH" truoc khi THAT SU
  // xoa thanh phan Combo (xem removeBundleComponent/removeSelectedBundleComponents/
  // executeBundleRemoval) - null = khong co gi dang cho xac nhan.
  const [pendingBundleRemoval, setPendingBundleRemoval] = useState<{ parentIndex: number; componentIds: string[]; label: string } | null>(null);
  function bundleChildKey(parentIndex: number, child: QuoteItem): string {
    return `${parentIndex}__${child.id}`;
  }
  function toggleBundleChildSelection(key: string, checked: boolean) {
    setSelectedBundleChildKeys(prev => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }
  const [itemDiscountInput, setItemDiscountInput] = useState('');
  // "Chiết khấu hạng mục" - cho nhap SO TIEN muon giam (tren tong Thanh tien
  // cac dong duoc chon/tat ca) THAY VI phai tu quy doi ra % (bug thuc te: Sale
  // go "66,67%" tuc la da tu tinh tay "giảm 2tr trên 3tr"). 'percent' (mac
  // dinh) = itemDiscountInput la %, hanh vi cu y het truoc gio. 'amount' =
  // itemDiscountInput la SO TIEN, applyItemDiscount() tu quy doi ra % DUA TREN
  // tong Thanh tien HIEN TAI cua cac dong trong pham vi roi ap CUNG 1 % do cho
  // tung dong (giu nguyen co che "1 % dong deu" cu, chi doi CACH NHAP).
  const [itemDiscountInputMode, setItemDiscountInputMode] = useState<'percent' | 'amount'>('percent');
  const persistedDraftSnapshotRef = useRef('');
  const persistedItemsDraftRef = useRef<QuoteItem[]>([]);
  const persistedQuoteDataRef = useRef<Quote['data'] | undefined>(undefined);
  const persistedOverallDiscountRef = useRef<number | null | undefined>(undefined);
  const [discardCloseConfirmOpen, setDiscardCloseConfirmOpen] = useState(false);
  const [zeroPriceConfirm, setZeroPriceConfirm] = useState<string[] | null>(null);

  // ---- Tien te CAP QUOTE (multi-currency, migration 169) -------------------
  // Quote da ton tai: currency + exchangeRate doc tu server (DA DONG BANG, khong doi khi
  // reload/approve). Tao moi (!quote): giu trong draft state den luc tao.
  const [draftCurrency, setDraftCurrency] = useState<QuoteCurrency>('VND');
  const [draftExchangeRate, setDraftExchangeRate] = useState<number | null>(null);
  const [systemExchangeRate, setSystemExchangeRate] = useState<number | null>(null);
  const [systemRateInfo, setSystemRateInfo] = useState<SystemExchangeRate | null>(null);
  const [currencySwitch, setCurrencySwitch] = useState<{ target: QuoteCurrency; rateInput: number | null; custom?: boolean } | null>(null);
  const workspaceCurrency: QuoteCurrency = normalizeQuoteCurrency(quote ? quote.currency : draftCurrency);
  const workspaceExchangeRate: number | null = quote ? quote.exchangeRate ?? null : draftExchangeRate;
  // ---- "Gia da gom VAT" toggle cap QUOTE (migration 204, 2026-11-04) -------
  // Cung pattern voi currency o tren: quote da ton tai doc tu server, tao moi
  // (!quote) giu trong draft state den luc tao. KHONG rescale unitPrice khi
  // doi mode (khac currency) - chi doi cach dien giai, nen khong can state
  // "rateInput" di kem nhu currencySwitch.
  const [draftPriceMode, setDraftPriceMode] = useState<QuotePriceMode>('exclusive');
  const workspacePriceMode: QuotePriceMode = quote ? (quote.priceMode || 'exclusive') : draftPriceMode;
  const workspaceFx: QuoteFx = { currency: workspaceCurrency, rate: workspaceExchangeRate };
  // Format MOI so tien cua QUOTE theo tien te cua no (VND "1.250.000 đ" / USD "$48.08") -
  // che (shadow) formatMoney VND import tu quoteDisplay. Gia tri khong thuoc quote (VD gia
  // tri uoc tinh cua Co hoi) dung formatVndMoney.
  const formatMoney = (value: number | null | undefined) => formatQuoteMoney(value ?? 0, workspaceCurrency);
  // O nhap tien: USD can 2 so le (locale en-US de dau cham = thap phan).
  const moneyInput = workspaceCurrency === 'USD' ? ({ decimals: 2, locale: 'en-US' } as const) : ({} as const);
  // VND giu nguyen hanh vi cu (khong lam tron o FE, server lam tron khi luu).
  const roundForQuote = (value: number) => (workspaceCurrency === 'VND' ? value : roundQuoteMoney(value, workspaceCurrency));
  // Ty gia he thong ve cham hon luc mo hop thoai doi tien te -> tu dien vao o ty gia neu con trong.
  useEffect(() => {
    if (!systemExchangeRate) return;
    setCurrencySwitch(current =>
      current && current.target === 'USD' && !(current.rateInput && current.rateInput > 0)
        ? { ...current, rateInput: systemExchangeRate }
        : current
    );
  }, [systemExchangeRate, currencySwitch?.target]);
  useEffect(() => {
    let alive = true;
    seedingQuoteRepository
      .getExchangeRate()
      .then(result => {
        if (alive) setSystemExchangeRate(result?.rate ?? null);
      })
      .catch(() => {
        if (alive) setSystemExchangeRate(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  function makeWorkspaceSnapshot(items: QuoteItem[], data: Quote['data'] | undefined, overallDiscountPercent: number | null | undefined): string {
    return JSON.stringify({
      items: buildItemsPayload(cloneQuoteItems(items)),
      data: data ?? null,
      overallDiscountPercent: overallDiscountPercent ?? null,
    });
  }
  useEffect(() => {
    const rawItems = quote?.items ? normalizeLoadedParentIds(sanitizeDraftQuoteItems(flattenItemTree(quote.items))) : [];
    const itemDiscountTypes = quote?.data?.itemDiscountTypes || {};
    // Tai tao excelLocked khi RELOAD 1 quote da import (BUG THAT DA GAP: field
    // nay von CHI duoc set luc prefill tu wizard (1 lan duy nhat luc tao), nen
    // sau khi mo lai quote (quote.items tu server KHONG mang excelLocked) thi
    // lan "Luu" dau tien se KHONG forward vatAmount nua -> backend tinh lai VAT
    // tu %, mat gia tri Excel goc. Bat lai dung: moi dong co vatAmount != null
    // CUA 1 quote co data.excelImport chac chan la gia tri Excel chua bi sua
    // tay (moi thao tac sua tay - doi gia/SL/VAT/giam gia - deu xoa dong thoi
    // ca excelLocked lan vatAmount, xem cac onChange/handle* ben duoi).
    const isExcelImportQuote = Boolean(quote?.data?.excelImport);
    const nextItems = rawItems.map((item, idx) => {
      const key = item.id || `row_${idx}`;
      const savedType = item.discountType || itemDiscountTypes[key] || (item.id ? itemDiscountTypes[item.id] : undefined);
      const resolvedType = savedType || resolveItemDiscountMode(item, quote?.currency);
      return {
        ...item,
        discountType: resolvedType,
        ...(isExcelImportQuote ? { excelLocked: item.vatAmount != null } : {}),
      };
    });
    setItemsDraft(nextItems);
    persistedItemsDraftRef.current = cloneQuoteItems(nextItems);
    persistedQuoteDataRef.current = quote?.data ? deepClone(quote.data) : quote?.data;
    persistedOverallDiscountRef.current = quote?.overallDiscountPercent ?? null;
    persistedDraftSnapshotRef.current = makeWorkspaceSnapshot(nextItems, quote?.data, quote?.overallDiscountPercent ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id]);

  // Dien san tu wizard "Import Báo Giá Excel" (2026-12-03) - CHI o create-mode,
  // chay 1 LAN DUY NHAT (importAppliedRef). PHAI dung ky SAU effect "reset
  // itemsDraft theo quote?.id" ngay o TREN (bug that da gap: effect kia luon
  // set itemsDraft=[] moi khi quote?.id doi - ke ca lan dau tien quote=null -
  // neu prefill nay dung ky TRUOC, no se bi effect kia ghi de ngay sau cung 1
  // commit, lam bang hang muc trong trang du da import xong).
  const importAppliedRef = useRef(false);
  useEffect(() => {
    if (quote || !initialImportSnapshot || importAppliedRef.current) return;
    importAppliedRef.current = true;
    const snap = initialImportSnapshot;
    setDraftTitle(`Nhập từ Excel - ${snap.meta.customer_name || snap.fileName}`);
    setItemsDraft(
      snap.items.map(it => ({
        rowType: 'item' as const,
        description: it.description,
        // Excel nguon KHONG co cot "Ten san pham" ngan tach rieng khoi "Mo
        // ta" - moi dong chi co DUY NHAT 1 cau dai (vd CG-EU: "CHI TIET
        // THIET BI", DTC-EU: "Hang muc"). Theo yeu cau user (2026-12-03):
        // co SKU thi dung SKU lam ten ngan; KHONG co SKU thi de TRONG o cot
        // Ten (khong nhet nguyen cau dai vao do) - dung ' ' (khac '') de
        // thang qua check `item.serviceDescription || item.description` o
        // InternalQuoteWorkspacePage.tsx/QuoteWorkspaceModal.tsx (fallback
        // nay dung CHUNG cho moi loai bao gia, khong rieng Excel import, nen
        // khong sua o do - sua tai day moi dung dung 1 cho, khong anh huong
        // bao gia tao tay khac).
        serviceDescription: it.sku || ' ',
        unit: it.unit || undefined,
        warrantyScope: it.warrantyScope || undefined,
        quantity: it.quantity || 1,
        unitPrice: it.unitPrice,
        vatRate: it.vatRate ?? 0,
        costPrice: it.costPrice ?? null,
        note: it.sku ? `SKU: ${it.sku}` : undefined,
        // Khop CHINH XAC so tien VAT da ghi san trong Excel (co the da lam
        // tron theo cach rieng cua file, khac voi vatRate*subtotal tinh
        // lai) - xem giai thich day du o khai bao field `excelLocked`.
        ...(it.vatAmount != null ? { vatAmount: it.vatAmount, excelLocked: true } : {}),
      }))
    );
    if (snap.issuerCompanyId) setDraftIssuerCompanyIdOverride(snap.issuerCompanyId);
    if (snap.technicalOwnerId) setDraftTechnicalOwnerId(snap.technicalOwnerId);
    if (snap.quoteOwnerId) setDraftQuoteOwnerId(snap.quoteOwnerId);
    if (snap.dealId) setDraftDealId(snap.dealId);
    if (snap.contactId) setDraftContactId(snap.contactId);
    // KHONG hardcode 'exclusive' - backend da suy ra tu tieu de cot thuc te
    // cua sheet gui khach duoc chon (vd "Don gia sau thue" vs "Don gia"),
    // file khac co the la inclusive.
    setDraftPriceMode(snap.priceMode === 'inclusive' ? 'inclusive' : 'exclusive');
    if (snap.meta.customer_name || snap.meta.customer_address) {
      setDraftRecipientFields(prev => ({
        ...prev,
        customerCompanyName: snap.meta.customer_name || prev.customerCompanyName,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImportSnapshot, quote]);

  // Che do TAO MOI (chua co quote that): "dirty" = nguoi dung da nhap/chon gi do
  // vao form (khach hang, co hoi, hang muc, mo ta...) nhung chua bam Luu.
  const createModeDirty =
    (draftCustomerId || '') !== (initialCustomerId || '') ||
    (draftDealId || '') !== (initialDealId || '') ||
    Boolean(draftTitle.trim() || draftScope.trim() || draftSummary.trim() ||
      draftExpectedProducts.trim() || draftInternalNote.trim()) ||
    draftCustomBlocks.length > 0 || draftQuoteTypeCodes.length > 0 ||
    itemsDraft.some(row => Boolean(row.description?.trim()) || Boolean(row.unitPrice) || row.costPrice != null);
  const createdQuoteIdRef = useRef<string | null>(null);

  const workspaceDirty = useMemo(() => {
    if (!quote) return !loading && createModeDirty;
    // Bao gia da duyet: khoa chinh sua, dong popup khong can hoi "luu thay doi".
    if (quote.status === 'approved') return false;
    // Buoc 3 (stage 'review'): da khoa chinh sua, chi cho Admin duyet/tra ve
    // -> khong co gi de "luu", khong hoi khi dong popup.
    if (quote.processingStage === 'review' || quote.processingStage === 'ready_to_publish' || quote.processingStage === 'published') return false;
    return makeWorkspaceSnapshot(itemsDraft, quote.data, quote.overallDiscountPercent ?? null) !== persistedDraftSnapshotRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsDraft, quote?.data, quote?.overallDiscountPercent, quote?.id, quote?.status, quote?.processingStage, loading, createModeDirty]);

  function discardDraftChanges() {
    setItemsDraft(cloneQuoteItems(persistedItemsDraftRef.current));
    setQuote(current => current ? {
      ...current,
      data: persistedQuoteDataRef.current ? deepClone(persistedQuoteDataRef.current) : current.data,
      overallDiscountPercent: persistedOverallDiscountRef.current ?? null,
    } : current);
    setSelectedDiscountRowKeys(new Set());
    setDiscardCloseConfirmOpen(false);
  }

  function requestWorkspaceClose() {
    markClosingIntent();
    if (workspaceDirty) {
      setDiscardCloseConfirmOpen(true);
      return;
    }
    onClose();
  }

  async function confirmSaveAndClose() {
    setDiscardCloseConfirmOpen(false);
    if (!quote) {
      // Che do tao moi: "Lưu" = tao ban nhap that. Validate loi thi o lai form.
      createdQuoteIdRef.current = null;
      await createRequest(false);
      if (createdQuoteIdRef.current) onClose();
      return;
    }
    await persistQuote({});
    onClose();
  }

  function confirmDiscardAndClose() {
    discardDraftChanges();
    onClose();
  }

  useEffect(() => {
    function handleWorkspaceEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      requestWorkspaceClose();
    }
    window.addEventListener('keydown', handleWorkspaceEscape);
    return () => window.removeEventListener('keydown', handleWorkspaceEscape);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceDirty]);

  // Ctrl+Z (hoan tac) / Ctrl+Y hoac Ctrl+Shift+Z (lam lai) cho bang "Hang
  // muc & cau truc gia" - chi active khi modal dang mo. Khong chan phim khi
  // dang go trong 1 o text/textarea CO SAN lich su undo rieng cua trinh
  // duyet (vd Tieu de bao gia) - CHI xu ly cho cac o thuoc bang hang muc
  // (class qc-cell-input*), de khong vo tinh "nuot" Ctrl+Z nguoi dung dang
  // mong doi hoan tac VAN BAN binh thuong o noi khac trong modal. Khong gate
  // theo canEdit/isDraft (khai bao sau trong file) - vo hai khi stack rong
  // (khong co gi de hoan tac) vi khong ai sua duoc bang luc khong co quyen.
  useEffect(() => {
    function handleUndoRedoKeydown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const inTableCell = Boolean(target?.closest('.qc-workspace-items-table, .qc-cell-input'));
      if (!inTableCell) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undoItemsDraft();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redoItemsDraft();
      }
    }
    window.addEventListener('keydown', handleUndoRedoKeydown);
    return () => window.removeEventListener('keydown', handleUndoRedoKeydown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsDraft]);

  function discountRowKey(row: QuoteItem, index: number) {
    return row.id || `draft-${index}`;
  }

  const selectableDiscountRowKeys = useMemo(
    () => itemsDraft
      .map((row, index) => (row.rowType === 'section' ? null : discountRowKey(row, index)))
      .filter((key): key is string => Boolean(key)),
    [itemsDraft]
  );

  const selectedDiscountCount = useMemo(
    () => selectableDiscountRowKeys.filter(key => selectedDiscountRowKeys.has(key)).length,
    [selectableDiscountRowKeys, selectedDiscountRowKeys]
  );

  useEffect(() => {
    setSelectedDiscountRowKeys(prev => {
      const allowed = new Set(selectableDiscountRowKeys);
      const next = new Set([...prev].filter(key => allowed.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableDiscountRowKeys]);

  useEffect(() => {
    if (!itemsFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [itemsFullscreen]);

  // Kiem tra kenh gui email san sang hay chua - CHI goi khi bao gia da
  // duyet+phat hanh (dung dieu kien "Chua duyet"/"Chua phat hanh" da du de
  // disable nut roi, khong can goi API som hon). Endpoint nay khong doi hoi
  // quyen Admin/Leader - bat ky ai duoc GUI bao gia nay deu goi duoc (xem
  // /quotes/{id}/send-availability).
  useEffect(() => {
    if (!quote || quote.status !== 'approved' || quote.processingStage !== 'published' || !quote.publicEnabled) {
      setSendAvailability(null);
      return;
    }
    let cancelled = false;
    seedingQuoteRepository.getQuoteSendAvailability(quote.id).then(result => {
      if (!cancelled) setSendAvailability(result);
    }).catch(() => {
      if (!cancelled) setSendAvailability({ available: false, reason: 'Không kiểm tra được kênh gửi email.' });
    });
    return () => { cancelled = true; };
  }, [quote?.id, quote?.status, quote?.processingStage, quote?.publicEnabled]);

  function updateRow(index: number, patch: Partial<QuoteItem>) {
    setItemsDraft(prev => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function commitRowDiscount(index: number, discountPercent: number) {
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== index) return row;
      const subtotal = calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode);
      const clampedPct = clampDiscountPercent(discountPercent);
      const amt = roundQuoteMoney((subtotal * clampedPct) / 100, workspaceCurrency);
      return { ...row, discountType: 'percent' as const, discountPercent: clampedPct, discountAmount: amt, excelLocked: false, vatAmount: undefined };
    });
    setItemsDraft(nextItems);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
  }

  function commitRowDiscountAmount(index: number, discountAmount: number) {
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== index) return row;
      const subtotal = calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode);
      const clampedAmount = roundQuoteMoney(Math.max(0, Math.min(discountAmount, subtotal)), workspaceCurrency);
      const pct = subtotal > 0 ? clampDiscountPercent((clampedAmount / subtotal) * 100) : 0;
      return { ...row, discountType: 'amount' as const, discountAmount: clampedAmount, discountPercent: pct, excelLocked: false, vatAmount: undefined };
    });
    setItemsDraft(nextItems);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
  }

  function toggleDiscountRowSelection(key: string, checked: boolean) {
    setSelectedDiscountRowKeys(prev => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleAllItemSelection(checked: boolean) {
    setSelectedDiscountRowKeys(checked ? new Set(selectableDiscountRowKeys) : new Set());
  }

  function applyItemDiscount(scope: 'selected' | 'all') {
    const normalized = itemDiscountInput.trim().replace(',', '.');
    const rawValue = normalized === '' ? 0 : Number(normalized);
    if (!Number.isFinite(rawValue) || rawValue < 0) {
      window.alert(itemDiscountInputMode === 'amount' ? 'Số tiền giảm phải là một số từ 0 trở lên.' : 'Giảm giá phải là một số từ 0% đến 100%.');
      return;
    }
    if (scope === 'selected' && selectedDiscountCount === 0) {
      window.alert('Chọn ít nhất một hạng mục để áp chiết khấu.');
      return;
    }
    const targetKeys = scope === 'all' ? new Set(selectableDiscountRowKeys) : selectedDiscountRowKeys;
    let nextItems: QuoteItem[];
    if (itemDiscountInputMode === 'amount') {
      // Giữ nguyên số tiền giảm đã nhập làm giá trị tính toán chính (discountAmount),
      // phân bổ chính xác xuống các dòng trong phạm vi (dòng cuối nhận phần dư làm tròn
      // để tổng giảm bằng đúng số tiền nhập). % chỉ để hiển thị, không nhân ngược từ % làm tròn.
      const targetSubtotal = itemsDraft.reduce((sum, row, index) => {
        if (row.rowType === 'section') return sum;
        return targetKeys.has(discountRowKey(row, index)) ? sum + calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode) : sum;
      }, 0);
      if (targetSubtotal <= 0) {
        window.alert('Các hạng mục trong phạm vi chưa có Thành tiền để quy đổi % từ số tiền.');
        return;
      }
      const totalDiscountTarget = roundQuoteMoney(Math.max(0, Math.min(rawValue, targetSubtotal)), workspaceCurrency);
      const discountPercent = clampDiscountPercent((totalDiscountTarget / targetSubtotal) * 100);
      const positiveTargetIndices = itemsDraft
        .map((row, idx) =>
          row.rowType !== 'section' && targetKeys.has(discountRowKey(row, idx)) && calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode) > 0
            ? idx
            : -1
        )
        .filter(idx => idx >= 0);
      const lastPositiveIdx = positiveTargetIndices.length > 0 ? positiveTargetIndices[positiveTargetIndices.length - 1] : -1;
      let allocated = 0;
      nextItems = itemsDraft.map((row, index) => {
        if (row.rowType === 'section') return row;
        const key = discountRowKey(row, index);
        if (!targetKeys.has(key)) return row;
        const rowSubtotal = calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode);
        if (totalDiscountTarget <= 0 || rowSubtotal <= 0) {
          return { ...row, discountType: 'amount', discountPercent: totalDiscountTarget <= 0 ? 0 : discountPercent, discountAmount: 0 };
        }
        let rowDiscount: number;
        if (index === lastPositiveIdx) {
          rowDiscount = roundQuoteMoney(Math.max(0, Math.min(rowSubtotal, totalDiscountTarget - allocated)), workspaceCurrency);
        } else {
          const rawShare = (totalDiscountTarget * rowSubtotal) / targetSubtotal;
          rowDiscount = roundQuoteMoney(Math.max(0, Math.min(rowSubtotal, totalDiscountTarget - allocated, rawShare)), workspaceCurrency);
          allocated = roundQuoteMoney(allocated + rowDiscount, workspaceCurrency);
        }
        const rowPct = rowSubtotal > 0 ? clampDiscountPercent((rowDiscount / rowSubtotal) * 100) : 0;
        return { ...row, discountType: 'amount', discountPercent: rowPct, discountAmount: rowDiscount };
      });
    } else {
      const discountPercent = clampDiscountPercent(rawValue);
      nextItems = itemsDraft.map((row, index) => {
        if (row.rowType === 'section') return row;
        const key = discountRowKey(row, index);
        if (!targetKeys.has(key)) return row;
        const rowSubtotal = calculateItemSubtotal(row, workspaceCurrency, workspacePriceMode);
        const rowDiscount = roundQuoteMoney((rowSubtotal * discountPercent) / 100, workspaceCurrency);
        return { ...row, discountType: 'percent', discountPercent, discountAmount: rowDiscount };
      });
    }
    setItemsDraft(nextItems);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
    showToast(true, scope === 'all' ? 'Đã áp chiết khấu cho tất cả hạng mục.' : `Đã áp chiết khấu cho ${selectedDiscountCount} hạng mục.`);
  }



  function removeSelectedItemRows() {
    if (selectedDiscountCount === 0) return;
    if (typeof window !== 'undefined' && !window.confirm(`Xóa ${selectedDiscountCount} hạng mục đã chọn?`)) return;
    const selected = new Set(selectedDiscountRowKeys);
    const nextItems = itemsDraft.filter((row, index) => row.rowType === 'section' || !selected.has(discountRowKey(row, index)));
    setItemsDraft(nextItems);
    setSelectedDiscountRowKeys(new Set());
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
    showToast(true, `Đã xóa ${selectedDiscountCount} hạng mục.`);
  }

  // Ca 3 handler duoi day PHAI khong bao gio tao ra NaN/Infinity du nguoi
  // dung nhap ky tu la, so am hay de trong - dung Number.isFinite() thay vi
  // `Number(raw) || 0` (KHONG du: NaN||0 tinh cờ ve 0 dung, nhung Math.max(0,
  // NaN) van tra ve NaN - da xac nhan bug that qua test yeu cau, khong phai
  // gia dinh).
  // CurrencyInput da tu parse ra number|null (xem lib/currency.ts) - handler
  // chi con can kep am, khong tu parse chuoi rieng nua.
  function toSafeNonNegative(value: number | null): number | null {
    if (value === null) return null;
    return Math.max(0, value);
  }

  function applyCostToRow(row: QuoteItem, cost: number | null): QuoteItem {
    if (cost === null) return { ...row, costPrice: null, markupPercent: null };
    // BUG that da fix: truoc day markup mac dinh ve 0 khi chua dat, khien
    // Gia khach TU DONG nhay bang dung Gia von moi nhap (Sale chua he
    // dong vao Gia khach). CHI tinh lai unitPrice khi markup DA duoc dat
    // ro rang (khac null) - giu nguyen Gia khach neu markup chua xac dinh.
    // Chot lai them: CHI tu tinh lai unitPrice (Gia khach) khi nguoi dang
    // sua THAT SU co quyen pricing (canEditPricingCells) - Presale (chi co
    // quyen Cost, khong co quyen Pricing) sua Gia von KHONG duoc phep lam
    // Gia khach am tham doi theo, du markup dong do da co san tu truoc.
    return {
      ...row,
      costPrice: cost,
      // Sua tay gia von bao gia USD -> goc VND cu khong con dung, doi lai VND dung gia tri nhap * ty gia.
      ...(workspaceCurrency === 'USD' ? { costPriceVnd: null } : {}),
      costNotApplicable: false,
      markupPercent: calculateMarkupFromCostPrice(cost, row.unitPrice),
    };
  }

  // CHOT LAI LAN 2 ("Bỏ tự động lan Giá vốn từ dòng đầu"): TRUOC day nhap
  // Gia von o dong DAU TIEN cua 1 batch vua them se tu dong lan sang cac
  // dong con lai (dung 1 lan). Yeu cau ro rang lan nay: BO HOAN TOAN hanh vi
  // tu dong lan, KE CA lan nhap dau tien - sua/nhap Gia von o BAT KY dong
  // nao CHI doi dung dong do, khong bao gio tu dong anh huong dong khac.
  // Muon dien nhieu dong PHAI chu dong bam icon "Điền xuống" (xem
  // fillDownTargets/applyFillDown/fillDownUndo ben duoi) - tach biet hoan
  // toan 2 co che, khong con "1 lan tu dong + Dien xuong thu cong" nhu truoc.
  function handleCostPriceChange(index: number, value: number | null) {
    const cost = toSafeNonNegative(value);
    setItemsDraft(prev => prev.map((r, i) => (i === index ? applyCostToRow(r, cost) : r)));
  }

  /** Danh sach dong sheet IN cua file Excel da import - dung de Presale CHON
   * LAI dong tham chieu gia von khi parser khong tu khop duoc SKU/STT (vd
   * Transceiver trong file mau Asia Dragon). KHONG tu dien 0d, Presale phai
   * chu dong chon hoac go tay. */
  const excelInSheetRows: Array<{ stt?: string | null; description?: string | null; unitPrice?: number | null }> =
    (initialImportSnapshot?.businessSheets?.in as any[] | undefined) ??
    ((quote?.data as any)?.excelImport?.businessSheets?.in as any[] | undefined) ??
    [];

  function handlePickCostFromInSheet(index: number, rowIdx: number) {
    if (rowIdx < 0) return;
    const row = excelInSheetRows[rowIdx];
    if (!row || row.unitPrice == null) return;
    handleCostPriceChange(index, row.unitPrice);
  }

  function handleCostPriceBlur() {
    void persistQuote({}, { silent: true });
  }

  function handlePricingBlur() {
    void persistQuote({}, { silent: true });
  }

  // Tick "Khong ap dung gia von" xoa luon costPrice/markupPercent dang co -
  // 2 trang thai nay khong duoc cung ton tai (tranh vua co gia von vua danh
  // dau khong ap dung, vo nghia va se bi RPC ep ve NULL/false phia server
  // (migration 090) neu lo gui len).
  function handleCostNotApplicableChange(index: number, checked: boolean) {
    setItemsDraft(prev =>
      prev.map((row, i) => (i === index ? { ...row, costNotApplicable: checked, costPrice: checked ? null : row.costPrice, markupPercent: checked ? null : row.markupPercent } : row))
    );
  }

  /** Override Gia von cho dong nguon Bang gia VPS Zone (muc 13 yeu cau) - PHAI
   * co ly do, luu gia cu/moi/nguoi sua/thoi gian. CHI dung cho dong co
   * priceBookItemId (dong danh muc noi bo khong co khai niem "gia chuan" de
   * so sanh, khong can luong nay). KHONG goi API Bang gia VPS Zone - chi sua
   * dong quote_items hien tai (dung nguyen tac snapshot bat bien). */
  function applyCostOverride(index: number, newCost: number, reason: string) {
    setItemsDraft(prev =>
      prev.map((row, i) => {
        if (i !== index) return row;
        const original = row.costPriceOriginal ?? row.costPrice ?? null;
        return {
          ...row,
          costPriceOriginal: original,
          costPrice: newCost,
          costOverrideReason: reason,
          costOverrideBy: user?.id || null,
          costOverrideAt: new Date().toISOString(),
        };
      })
    );
    setCostOverrideModal(null);
    if (quote) void persistQuote({}, { silent: true });
  }

  function restoreCostFormula(index: number) {
    setItemsDraft(prev =>
      prev.map((row, i) =>
        i === index
          ? { ...row, costPrice: row.costPriceOriginal ?? row.costPrice, costPriceOriginal: null, costOverrideReason: null, costOverrideBy: null, costOverrideAt: null }
          : row
      )
    );
    if (quote) void persistQuote({}, { silent: true });
  }

  function handleMarkupChange(index: number, raw: string) {
    const parsed = raw.trim() === '' ? null : Number(raw);
    if (parsed != null && !isValidMarkupPercent(parsed)) {
      window.alert('Markup phải từ -100% trở lên.');
      return;
    }
    setItemsDraft(prev =>
      prev.map((row, i) => {
        if (i !== index || row.costPrice == null) return row;
        if (raw.trim() === '') return { ...row, markupPercent: null };
        if (parsed == null || !Number.isFinite(parsed)) return row;
        const markup = parsed;
        return { ...row, markupPercent: markup, unitPrice: roundForQuote(Math.max(0, row.costPrice * (1 + markup / 100))), discountAmount: undefined };
      })
    );
  }

  function handleUnitPriceChange(index: number, value: number | null) {
    const price = toSafeNonNegative(value);
    setItemsDraft(prev =>
      prev.map((row, i) => {
        if (i !== index) return row;
        // Bug thuc te (2026-10-10): Gia khach da co nhung Gia von con 0/rong thi Markup luon
        // hien "—" (khong tinh duoc), bat Sale tu dien Gia von tay moi thay Markup. Neu dong
        // da lien ket san pham danh muc co san defaultMarkupPercent, tu suy nguoc Gia von =
        // Gia khach / (1 + Markup% mac dinh cua san pham do) thay vi cho dien tay. Markup% la
        // ty le, dung chung duoc cho ca VND lan USD (khong phu thuoc don vi tien te).
        let costPrice = row.costPrice;
        let costPriceChanged = false;
        // Chi tu dien khi Sale THAT SU co quyen sua Gia von (canEditCostCells) - neu khong,
        // nguoi khong co quyen se thay/ghi 1 Gia von suy doan ma khong duoc phep dong vao
        // bao gia (backend se tu choi field nay neu thieu quyen, gay loi luu kho hieu).
        if (canEditCostCells && (costPrice == null || costPrice <= 0) && row.catalogItemId && price != null && price > 0) {
          const catalogItem = catalogFlatItems.find(entry => entry.id === row.catalogItemId);
          const defaultMarkup = catalogItem?.defaultMarkupPercent;
          if (defaultMarkup != null && defaultMarkup > -100) {
            costPrice = price / (1 + defaultMarkup / 100);
            costPriceChanged = true;
          }
        }
        return {
          ...row,
          unitPrice: price,
          discountAmount: undefined,
          // Sale da sua gia khach - so VAT literal lay tu Excel (neu co) khong
          // con dung nua, tra ve tinh lai binh thuong tu vatRate*subtotal.
          excelLocked: false,
          vatAmount: undefined,
          ...(workspaceCurrency === 'USD' ? { unitPriceVnd: undefined } : {}),
          costPrice,
          // Giong het pattern cua handleCostPriceChange (sua Gia von tay): costPriceVnd (goc VND
          // pin cho quote USD) khong con dung voi Gia von vua tu tinh - xoa de khong lech du lieu.
          ...(costPriceChanged && workspaceCurrency === 'USD' ? { costPriceVnd: null } : {}),
          markupPercent: calculateMarkupFromCostPrice(costPrice, price),
        };
      })
    );
  }

  /** Tinh nang "Chu ky" (migration 189) - doi Tra thang/Tra nam cho hang muc
   * CO SAN ca 2 gia da snapshot tu danh muc (catalogMonthlyPriceVnd/
   * catalogAnnualCommitMonthlyPriceVnd, dat o catalogItemToQuoteItem() luc
   * them hang). CHI doi dung 1 trong 2 muc gia DA CO SAN - khong phai sua gia
   * tuy y, nen backend (quote.py _is_billing_cycle_price_toggle) cho phep ca
   * Presale doi o dong DA LUU, khong can quyen sua gia ban nhu cac o khac. */
  function handleBillingCycleChange(index: number, cycle: 'monthly' | 'annual') {
    setItemsDraft(prev =>
      prev.map((row, i) => {
        if (i !== index) return row;
        const vnd = cycle === 'annual' ? row.catalogAnnualCommitMonthlyPriceVnd : row.catalogMonthlyPriceVnd;
        if (vnd == null) return row;
        const price = toQuoteMoney(vnd, workspaceFx) ?? 0;
        return {
          ...row,
          billingCycle: cycle,
          billingTermMonths: cycle === 'annual' ? 12 : 1,
          unitPrice: price,
          discountAmount: undefined,
          ...(workspaceCurrency === 'USD' ? { unitPriceVnd: vnd } : {}),
          markupPercent: calculateMarkupFromCostPrice(row.costPrice ?? null, price),
        };
      })
    );
  }

  function updateBundleComponents(parentIndex: number, componentIds: string[], patcher: (component: BundleSnapshotComponent) => BundleSnapshotComponent) {
    const targetIds = new Set(componentIds);
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== parentIndex) return row;
      const currentComponents = bundleSnapshotComponents(row);
      if (currentComponents.length === 0) return row;
      const nextComponents = currentComponents.map(component => (targetIds.has(component.componentId) ? patcher(component) : component));
      return recalculateBundleParent(row, nextComponents, undefined, undefined, workspaceFx);
    });
    setItemsDraft(nextItems);
  }

  function setBundleComponentCost(parentIndex: number, componentIds: string[], value: number | null) {
    // Hang muc con cua Combo hien thi theo tien te quote, nhung snapshot goc luu VND.
    const cost = fromQuoteMoney(toSafeNonNegative(value), workspaceFx);
    updateBundleComponents(parentIndex, componentIds, component => {
      const price = componentCustomerPrice(component);
      return {
        ...component,
        defaultCostPriceVnd: cost,
        defaultMarkupPercent: calculateMarkupFromCostPrice(cost, price),
      };
    });
  }

  function setBundleComponentPrice(parentIndex: number, componentIds: string[], value: number | null) {
    const price = fromQuoteMoney(toSafeNonNegative(value), workspaceFx) ?? 0;
    updateBundleComponents(parentIndex, componentIds, component => {
      const cost = componentCostPrice(component);
      return {
        ...component,
        unitPriceVnd: price,
        defaultCustomerPriceVnd: price,
        defaultMarkupPercent: calculateMarkupFromCostPrice(cost, price),
      };
    });
  }

  function deriveBundleComponentCost(parentIndex: number, componentIds: string[]) {
    updateBundleComponents(parentIndex, componentIds, component => {
      if (component.defaultCostPriceVnd != null) return component;
      if ((component.sku || '').toUpperCase() === 'MCHAT-AI-TOKEN') return component;
      const basis = Number(component.defaultCustomerPriceVnd ?? component.unitPriceVnd ?? 0) || 0;
      const derivedCost = basis > 0 ? roundBundlePrice(basis * 0.7) : null;
      return {
        ...component,
        defaultCostPriceVnd: derivedCost,
        defaultMarkupPercent: calculateMarkupFromCostPrice(derivedCost, componentCustomerPrice(component)),
      };
    });
  }

  function toggleBundleAutoPricing(parentIndex: number, auto: boolean) {
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== parentIndex) return row;
      return recalculateBundleParent(row, bundleSnapshotComponents(row), auto ? 'auto' : 'fixed', bundleSnapshotTargetGm(row), workspaceFx);
    });
    setItemsDraft(nextItems);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
  }

  /** "Ẩn/Hiện GIÁ thành phần con trên báo giá khách" (2026-10-14) - CHI patch
   * bundleSnapshot, KHONG goi recalculateBundleParent - thuan hien thi, khong
   * dung gi den gia von/gia ban/chiet khau/margin cua Combo. Ten thanh phan
   * con LUON hien voi khach (khong con gate), field nay chi quyet dinh co
   * hien GIA rieng tung thanh phan hay khong. */
  function toggleBundleShowComponentsOnQuote(parentIndex: number, show: boolean) {
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== parentIndex) return row;
      return {
        ...row,
        bundleSnapshot: makeBundleSnapshot(row, bundleSnapshotComponents(row), { showComponentsOnQuote: show }),
      };
    });
    setItemsDraft(nextItems);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
  }

  /** Yeu cau "xoá thành phần con trong Combo PHẢI hỏi lại 2 che do gia"
   * (2026-10-13): truoc day xoa xong tu dong giu NGUYEN che do dang co san
   * cua Combo (bundleSnapshotPricingMode), khong cho Sale chon lai tai thoi
   * diem xoa NAY. Gio CHI mo modal xac nhan (xem pendingBundleRemoval +
   * executeBundleRemoval ben duoi) - KHONG xoa ngay, KHONG doi gi neu bam
   * Huy. Dung chung cho ca xoa 1 (removeBundleComponent) lan xoa nhieu
   * (removeSelectedBundleComponents, tu checkbox). */
  function removeBundleComponent(parentIndex: number, child: QuoteItem) {
    const componentIds = child.__bundleComponentIds || [];
    if (componentIds.length === 0) return;
    setPendingBundleRemoval({ parentIndex, componentIds, label: child.serviceDescription || 'thành phần' });
  }

  /** Ban xoa HANG LOAT cua removeBundleComponent() o tren - mo CUNG 1 modal
   * xac nhan, chi khac nhan/label hien thi. */
  function removeSelectedBundleComponents(parentIndex: number, componentIds: string[]) {
    if (componentIds.length === 0) return;
    setPendingBundleRemoval({ parentIndex, componentIds, label: `${componentIds.length} thành phần đã chọn` });
  }

  /** Thuc thi xoa thanh phan Combo SAU KHI Sale da chon 1 trong 2 che do o
   * modal xac nhan (xem render <ConfirmModal> cho pendingBundleRemoval):
   * - 'auto' ("Gói tuỳ chỉnh"): tinh LAI gia ban combo theo cong thuc
   *   cost/(1-targetGM%) tu cac thanh phan CON LAI - xem recalculateBundleParent.
   * - 'fixed' ("Giữ giá gói cố định"): GIU NGUYEN gia ban dang co, chi tinh
   *   lai gia von/loi nhuan theo thanh phan con lai.
   * Ca 2 che do deu CUNG 1 cong thuc da co san (recalculateBundleParent,
   * dung chung voi nut "Tu tinh theo GM"/"Giu gia co dinh" o dau Combo) -
   * danh dau lai bundleSnapshot.pricingMode tuong ung, badge UI tu doi theo
   * (khong can sua rieng). Luu/mo lai bao gia van giu dung che do vi
   * pricingMode nam TRONG bundleSnapshot, duoc luu cung quote_items.bundle_snapshot. */
  function executeBundleRemoval(mode: 'auto' | 'fixed') {
    if (!pendingBundleRemoval) return;
    const { parentIndex, componentIds } = pendingBundleRemoval;
    const targetIds = new Set(componentIds);
    const nextItems = itemsDraft.map((row, i) => {
      if (i !== parentIndex) return row;
      const nextComponents = bundleSnapshotComponents(row).filter(component => !targetIds.has(component.componentId));
      return recalculateBundleParent(row, nextComponents, mode, bundleSnapshotTargetGm(row), workspaceFx);
    });
    setItemsDraft(nextItems);
    setSelectedBundleChildKeys(prev => {
      const next = new Set(prev);
      for (const key of next) {
        if (key.startsWith(`${parentIndex}__`)) next.delete(key);
      }
      return next;
    });
    setPendingBundleRemoval(null);
    if (quote) void persistQuote({ items: nextItems }, { silent: true });
  }

  // "Dien xuong" Gia von/Markup (yeu cau chung - KHONG phai autofill tu danh
  // muc, huong do da bi huy). Pham vi = cac dong LIEN TIEP ngay sau `index`
  // co CUNG parentItemId voi dong nguon - dung dung bat bien ma
  // recomputeParentIds() da giu xuyen suot (parentItemId luon suy tu vi tri,
  // Muc cha gan truoc no gan nhat), nen chi can dung lai khi gap 1 Section
  // hoac 1 parentItemId khac. Muc cha (rowType==='section') khong bao gio
  // duoc chon lam dong nguon/dich.
  type FillDownMode = 'empty' | 'all';
  const [fillDownConfirm, setFillDownConfirm] = useState<
    { index: number; field: 'costPrice' | 'markupPercent'; targetIndices: number[]; mode: FillDownMode } | null
  >(null);
  // "Sau khi áp dụng phải có toast thông báo và Undo" - snapshot TOAN BO
  // itemsDraft truoc khi ap dung fill-down, cho phep hoan tac dung 1 lan gan
  // nhat (khong phai stack nhieu buoc). Doc lap hoan toan voi co che autofill
  // tu dong da BI BO o tren - day CHI kich hoat khi nguoi dung CHU DONG bam
  // "Điền xuống", khong bao gio tu chay.
  const [fillDownUndo, setFillDownUndo] = useState<{ items: QuoteItem[]; message: string } | null>(null);

  // Pham vi "hang muc con" - chi cac dong LIEN TIEP ngay sau `index` cung
  // parentItemId (dung Section lam ranh gioi). Muc cha (rowType==='section')
  // khong bao gio duoc chon lam dong nguon/dich.
  function fillDownTargets(index: number): number[] {
    const source = itemsDraft[index];
    if (!source || source.rowType === 'section') return [];
    const targets: number[] = [];
    for (let i = index + 1; i < itemsDraft.length; i++) {
      const row = itemsDraft[i];
      if (row.rowType === 'section') break;
      if (row.parentItemId !== source.parentItemId) break;
      targets.push(i);
    }
    return targets;
  }

  // "Chỉ điền các dòng đang trống" - subset cua fillDownTargets() ma field
  // tuong ung dang null (chua nhap) - CHE DO NAY khong bao gio ghi de, nen
  // khong can ConfirmModal du co bao nhieu dong.
  function fillDownEmptyTargets(index: number, field: 'costPrice' | 'markupPercent'): number[] {
    return fillDownTargets(index).filter(i => {
      const row = itemsDraft[i];
      return field === 'costPrice' ? row.costPrice == null : row.markupPercent == null;
    });
  }

  function applyFillDown(index: number, field: 'costPrice' | 'markupPercent', targetIndices: number[], mode: FillDownMode) {
    const source = itemsDraft[index];
    if (!source) return;
    const undoSnapshot = cloneQuoteItems(itemsDraft);
    const targetSet = new Set(targetIndices);
    const next = itemsDraft.map((row, i) => {
      if (!targetSet.has(i)) return row;
      if (field === 'costPrice') {
        // Chi copy gia von don thuan - GIU NGUYEN markup/gia khach hien co
        // cua tung dong con (dung yeu cau "dien gia von", khong tu dong tinh
        // lai gia ban).
        return { ...row, costPrice: source.costPrice, costNotApplicable: false };
      }
      // markupPercent: ap CUNG % markup nhu dong nguon, roi tinh lai gia
      // khach - CHI cho dong da co gia von rieng (thieu gia von thi bo qua,
      // khong the suy unitPrice tu markup neu khong co cost).
      if (row.costPrice == null) return row;
      const markup = source.markupPercent ?? 0;
      return { ...row, markupPercent: markup, unitPrice: Math.max(0, row.costPrice * (1 + markup / 100)), discountAmount: undefined };
    });
    setItemsDraft(next);
    if (quote) void persistQuote({ items: next }, { silent: true });
    setFillDownConfirm(null);
    const fieldLabel = field === 'costPrice' ? 'Giá vốn' : 'Markup';
    const scopeLabel = mode === 'empty' ? 'đang trống' : 'đã chọn';
    const message = `Đã điền ${fieldLabel} xuống ${targetIndices.length} dòng ${scopeLabel}.`;
    setFillDownUndo({ items: undoSnapshot, message });
    showToast(true, message);
  }

  function undoFillDown() {
    if (!fillDownUndo) return;
    setItemsDraft(fillDownUndo.items);
    if (quote) void persistQuote({ items: fillDownUndo.items }, { silent: true });
    setFillDownUndo(null);
  }

  // Vao dung 1 trong 2 che do nguoi dung chon o popover cua icon "Điền
  // xuống" (xem renderFillDownIcon) - "empty" khong bao gio ghi de (bo qua
  // ConfirmModal), "all" moi can hoi xac nhan neu co dong da co gia tri.
  function fillDownWithMode(index: number, field: 'costPrice' | 'markupPercent', mode: FillDownMode) {
    const source = itemsDraft[index];
    if (!source) return;
    if (field === 'costPrice' && source.costPrice == null) return;
    if (field === 'markupPercent' && source.markupPercent == null) return;
    const targetIndices = mode === 'empty' ? fillDownEmptyTargets(index, field) : fillDownTargets(index);
    if (targetIndices.length === 0) return;
    if (mode === 'all') {
      const overwriteCount = targetIndices.filter(i => {
        const row = itemsDraft[i];
        return field === 'costPrice' ? row.costPrice != null : row.markupPercent != null;
      }).length;
      if (overwriteCount > 0) {
        setFillDownConfirm({ index, field, targetIndices, mode });
        return;
      }
    }
    applyFillDown(index, field, targetIndices, mode);
  }

  /** Icon nho "Điền xuống" (yeu cau rieng: khong hien chu, dung icon +
   * tooltip/aria-label) - bam mo popover (ActionMenu) cho chon 1 trong 2
   * pham vi RO RANG ("Chỉ điền các dòng đang trống" / "Điền toàn bộ các
   * dòng") thay vi chay thang 1 hanh dong duy nhat nhu ban truoc - dung yeu
   * cau moi "phải hiển thị phạm vi và số dòng sẽ bị ảnh hưởng" (hien so
   * dong ngay trong nhan cua tung lua chon). Chi hien khi dong nay CO the
   * lam nguon (da co gia tri o field tuong ung) VA co it nhat 1 hang muc
   * con. Dung lai ActionMenu (portal + position:fixed) - da xac nhan an
   * toan voi overflow:auto cua bang cha tu bug fix truoc do. */
  function renderFillDownIcon(index: number, field: 'costPrice' | 'markupPercent') {
    if (!canEdit || !isDraft || isLockedForReview) return null;
    const item = itemsDraft[index];
    const hasSourceValue = field === 'costPrice' ? item.costPrice != null : item.markupPercent != null;
    if (!hasSourceValue) return null;
    const allTargets = fillDownTargets(index);
    if (allTargets.length === 0) return null;
    const emptyTargets = fillDownEmptyTargets(index, field);
    const fieldLabel = field === 'costPrice' ? 'Giá vốn' : 'Markup';
    const label = `Điền ${fieldLabel} xuống`;
    return (
      <ActionMenu
        label={label}
        icon={ArrowDownToLine}
        triggerClassName="qc-fill-down-icon-btn"
        iconClassName="qc-inline-icon"
        items={[
          {
            key: 'empty',
            label: `Chỉ điền các dòng đang trống (${emptyTargets.length})`,
            disabled: emptyTargets.length === 0,
            title: emptyTargets.length === 0 ? 'Không còn dòng nào đang trống trong phạm vi này' : undefined,
            onSelect: () => fillDownWithMode(index, field, 'empty'),
          },
          {
            key: 'all',
            label: `Điền toàn bộ (${allTargets.length} dòng)`,
            onSelect: () => fillDownWithMode(index, field, 'all'),
          },
        ]}
      />
    );
  }

  function toItemInput(row: QuoteItem): QuoteItem {
    return {
      rowType: row.rowType === 'section' ? 'section' : 'item',
      description: row.description || '',
      serviceDescription: row.serviceDescription,
      warrantyScope: row.warrantyScope,
      unit: row.unit,
      quantity: row.quantity,
      unitPrice: row.unitPrice,
      discountPercent: row.discountPercent ?? 0,
      discountAmount: row.discountAmount,
      discountType: row.discountType,
      vatRate: row.vatRate ?? 0,
      // Chi forward khi excelLocked (xem giai thich o khai bao field trong
      // types/index.ts) - moi truong hop khac VAN giu nguyen hanh vi cu
      // (khong gui, BE tu tinh lai tu vatRate*subtotal) de khong doi gi cho
      // luong tao bao gia tay.
      ...(row.excelLocked && row.vatAmount != null ? { vatAmount: row.vatAmount } : {}),
      costPrice: row.costPrice ?? null,
      // Goc VND (migration 169) - chi co y nghia o bao gia USD; gui kem de doi lai VND khong troi do.
      costPriceVnd: row.costPriceVnd ?? null,
      unitPriceVnd: row.unitPriceVnd,
      markupPercent: row.markupPercent != null && isValidMarkupPercent(row.markupPercent) ? row.markupPercent : null,
      costNotApplicable: row.costNotApplicable ?? false,
      catalogItemId: row.catalogItemId,
      bundleSnapshot: row.bundleSnapshot,
      // BUG THAT DA GAP (phat hien khi test snapshot USD Bang gia VPS Zone):
      // toItemInput() liet ke tung field mot, THIEU HAN 3 field nay - moi
      // hang muc them tu "Bảng giá VPS Zone" (priceBookItemToQuoteItem())
      // gan priceBookItemId/priceBookVersionId/priceBookSnapshot ngay luc
      // them, nhung khi gui len BE qua ham nay thi 3 field do bi ROI RA
      // (undefined, khong nam trong object tra ve) - DB luu NULL, mat het
      // lien ket toi price_book_items goc LAN toan bo snapshot audit-trail
      // (costMode/unitPriceUsd/exchangeRate/costUsd/customerPriceUsd...),
      // du cot DB da co san tu migration 106. Anh huong CA yeu cau "reload
      // quote van giu dung snapshot" moi lan nay.
      priceBookItemId: row.priceBookItemId,
      priceBookVersionId: row.priceBookVersionId,
      priceBookSnapshot: row.priceBookSnapshot,
      // Chu ky (migration 189) - CUNG LOI y het bug priceBookItemId o tren:
      // toItemInput() liet ke tung field mot, quen 4 field nay se lam MOI
      // lan doi Chu ky (Trả tháng/Trả năm) bi ROI RA khi Luu/Bàn giao (xac
      // nhan thuc te qua network payload: billingCycle doi dung tren UI/
      // unitPrice tinh dung, nhung gui len BE billing_cycle=null) - DB luu
      // NULL, mat het lua chon Chu ky ngay sau lan Luu dau tien.
      billingCycle: row.billingCycle,
      billingTermMonths: row.billingTermMonths,
      catalogMonthlyPriceVnd: row.catalogMonthlyPriceVnd,
      catalogAnnualCommitMonthlyPriceVnd: row.catalogAnnualCommitMonthlyPriceVnd,
      // De quy - hang muc thuoc 1 nhom (Section) duoc gui long trong
      // `children` cua dong section do, dung DINH DANG API cu da co san
      // (xem buildItemTree() gop itemsDraft PHANG thanh cay truoc khi goi
      // ham nay o cap goc).
      children: (row.children || []).map(toItemInput),
    };
  }

  /** Gop itemsDraft (PHANG) thanh cay + anh xa qua toItemInput - dung DUY
   * NHAT 1 cho truoc moi lan gui hang muc len BE (thay cho
   * `itemsDraft.map(toItemInput)` cu, von bo lo cau truc nhom vi map phang
   * khong biet hang muc nao thuoc section nao). */
  function buildItemsPayload(flat: QuoteItem[]): QuoteItem[] {
    return buildItemTree(flat).map(toItemInput);
  }

  // Xem giai thich day du trong persistQuote() ben duoi - danh dau "sap dong,
  // dung autosave nua" tren onMouseDown cua nut Dong/Huy (chay TRUOC blur).
  const skipNextAutoSaveRef = useRef(false);
  const quoteContentRevisionRef = useRef(0);
  function markClosingIntent() {
    skipNextAutoSaveRef.current = true;
  }

  async function persistQuote(overrides: { data?: Quote['data']; items?: QuoteItem[]; overallDiscountPercent?: number | null; quoteTypeCodes?: string[]; currency?: QuoteCurrency; exchangeRate?: number | null; priceMode?: QuotePriceMode }, opts?: { silent?: boolean; force?: boolean }) {
    if (!quote) return;
    // BUG THAT DA GAP (fix 2026-09-22, xem commit e38f1635 "stabilize pricing
    // draft behavior" 2026-09-20): 1 dong `if (opts?.silent) return;` bi
    // chen NHAM ngay truoc check dung ben duoi, khien MOI cuoc goi silent
    // (autosave ngam onBlur cua Mo ta/SL/Gia von/Markup/keo-tha hang muc/sua
    // Custom block/doi Du an...) tren TOAN BO Workspace bi no-op tu do den
    // gio - go/sua xong roi rot khoi o KHONG con luu xuong DB nua (chi con
    // luu duoc khi bam nut "Lưu thay đổi" chinh, la nut goi persistQuote()
    // KHONG silent). Da xoa dong thua, chi giu lai check dung ben duoi (chan
    // rieng truong hop dang co "y dinh dong modal").
    // BUG THAT DA GAP ("sua nham 1 o roi bam X dong luon van bi luu"): moi o
    // sua trong bang hang muc (Markup/Gia von/Gia khach/Mo ta/SL...) deu
    // auto-save NGAM qua onBlur - khi bam nut Dong (X)/Huy/"← Danh sách", trinh
    // duyet BLUR o dang go TRUOC KHI chay onClick cua nut do, nen gia tri vua
    // go (co the go NHAM) van bi luu xuong DB truoc khi modal kip dong, du
    // nguoi dung chua he bam nut "Lưu thay đổi" chinh. Cac nut dong/huy nay
    // gio deu co onMouseDown={markClosingIntent} (mousedown chay TRUOC blur)
    // de bao truoc "sap dong, dung luu autosave nua" - CHI chan cuoc goi
    // SILENT (autosave ngam), KHONG anh huong nut "Lưu thay đổi" chinh (luon
    // goi khong co silent, van luu binh thuong khi nguoi dung chu dong bam).
    if (opts?.silent && !opts.force && skipNextAutoSaveRef.current) return;
    // silent=true: dung cho auto-save NGAM khi go/blur tung o (mo ta/SL/gia
    // von/markup...) - KHONG dung chung co `busy`/`activeAction` voi cac nut
    // hanh dong chinh (Bàn giao/Gửi duyệt...) nua. BUG THAT DA GAP: truoc day
    // MOI auto-save nay deu bat `busy=true`, khien nut "Bàn giao" bi disable
    // (khong the bam) DUNG NGAY luc nguoi dung vua nhap xong hang muc roi bam
    // lien tay - lan bam dau tien bi "nuot mat" (nut dang disable, trinh
    // duyet khong phat click), phai bam LAN 2 (luc auto-save da xong,
    // busy=false) moi thanh cong - nhin nhu phai bam 2 lan Bàn giao moi qua
    // duoc buoc 2. Auto-save van chay binh thuong ngam, chi khong con chan
    // cac nut hanh dong khac trong luc no dang luu.
    if (!opts?.silent) {
      setActiveAction('draftSave');
      setBusy(true);
    }
    try {
      const nextItems = overrides.items ?? itemsDraft;
      const contentRevision = quoteContentRevisionRef.current;
      const baseData = overrides.data ?? quote.data;
      const nextItemDiscountTypes = {
        ...(quote.data?.itemDiscountTypes || {}),
        ...(baseData?.itemDiscountTypes || {}),
        ...nextItems.reduce<Record<string, 'percent' | 'amount'>>((acc, item, idx) => {
          const key = item.id || `row_${idx}`;
          if (item.discountType) {
            acc[key] = item.discountType;
          }
          return acc;
        }, {}),
      };
      const mergedData = {
        ...baseData,
        overallDiscountType: overallDiscountInputMode,
        overallDiscountAmount:
          overallDiscountInputMode === 'amount'
            ? (typeof baseData?.overallDiscountAmount === 'number'
                ? baseData.overallDiscountAmount
                : (effectiveOverallDiscountAmount ?? liveCommercialSummary.overallDiscountAmount))
            : null,
        itemDiscountTypes: nextItemDiscountTypes,
      };
      const updated = await seedingQuoteRepository.updateQuote(quote.id, {
        data: mergedData,
        items: buildItemsPayload(nextItems),
        overallDiscountPercent: 'overallDiscountPercent' in overrides ? overrides.overallDiscountPercent : (quote.overallDiscountPercent ?? null),
        ...('quoteTypeCodes' in overrides ? { quoteTypeCodes: overrides.quoteTypeCodes } : {}),
        // Doi tien te (da kem toan bo items quy doi) - CHI gui khi nguoi dung doi tien te.
        ...(overrides.currency ? { currency: overrides.currency, exchangeRate: overrides.exchangeRate ?? null } : {}),
        // "Gia da gom VAT" (migration 204) - CHI gui khi nguoi dung doi mode,
        // khong can items di kem (khac currency).
        ...(overrides.priceMode ? { priceMode: overrides.priceMode } : {}),
      });
      setQuote(current => current?.id === updated.id && contentRevision !== quoteContentRevisionRef.current
        ? { ...updated, data: { ...updated.data, paymentPlan: current.data.paymentPlan, customBlocks: current.data.customBlocks } }
        : updated);
      const savedItems = cloneQuoteItems(flattenItemTree(updated.items || []));
      setItemsDraft(savedItems);
      persistedItemsDraftRef.current = cloneQuoteItems(savedItems);
      persistedQuoteDataRef.current = updated.data ? deepClone(updated.data) : updated.data;
      persistedOverallDiscountRef.current = updated.overallDiscountPercent ?? null;
      persistedDraftSnapshotRef.current = makeWorkspaceSnapshot(savedItems, updated.data, updated.overallDiscountPercent ?? null);
      await onChanged();
      if (!opts?.silent) showToast(true, 'Đã lưu thành công.');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không lưu được thay đổi.');
    } finally {
      if (!opts?.silent) {
        setBusy(false);
        setActiveAction(null);
      }
    }
  }

  function addItemRow() {
    clearRequiredError('items');
    setItemsDraft(prev => [
      ...prev,
      { description: '', quantity: 1, unitPrice: 0, vatRate: 0, discountPercent: 0, costPrice: null, markupPercent: null, parentItemId: trailingParentItemId(prev) },
    ]);
  }

  // Muc cha (Section, migration 104) - dong tieu de nhom THUAN TUY, khong
  // tinh tien (server tu ep qty/gia ve 0 du client gui gi). `id` TAM (client-
  // side, chua luu that) de cac hang muc con moi them ngay sau do co the tro
  // toi qua `parentItemId` TRUOC ca khi bam Luu - buildItemsPayload() gop lai
  // dung nhom nay luc gui len, BE se tra ve id THAT sau khi luu/tai lai.
  function addSectionRow() {
    setItemsDraft(prev => [
      ...prev,
      { id: newBlockId(), rowType: 'section', description: 'Mục mới', quantity: 0, unitPrice: 0, vatRate: 0, discountPercent: 0 },
    ]);
  }

  // "+" tren TUNG dong hang muc (yeu cau rieng "thao tác thêm hạng mục" -
  // KHONG con nut tren Muc cha nua) - them 1 dong TRONG NGAY SAU dong o
  // index, ke thua dung parentItemId cua dong nguon (dong thuoc Muc cha nao
  // thi dong moi cung vao dung Muc cha do, dong ngoai Muc cha nao thi cung
  // khong gan Muc cha - dung tinh chat "cac hang muc cua 1 nhom nam LIEN
  // TIEP trong mang" ma vong lap render dang dua vao).
  function addBlankItemAfterIndex(index: number) {
    setItemsDraft(prev => {
      const sourceRow = prev[index];
      if (!sourceRow) return prev;
      const newRow: QuoteItem = {
        description: '', quantity: 1, unitPrice: 0, vatRate: 0, discountPercent: 0,
        costPrice: null, markupPercent: null, parentItemId: sourceRow.parentItemId,
      };
      return [...prev.slice(0, index + 1), newRow, ...prev.slice(index + 1)];
    });
  }

  function duplicateItemRow(index: number) {
    setItemsDraft(prev => {
      const source = prev[index];
      if (!source) return prev;
      const clone: QuoteItem = {
        ...deepClone(source),
        id: undefined,
        costTotal: undefined,
        totalAmount: undefined,
        amountAfterDiscount: undefined,
        vatAmount: undefined,
        excelLocked: false,
      };
      const next = [...prev.slice(0, index + 1), clone, ...prev.slice(index + 1)];
      if (quote) void persistQuote({ items: next }, { silent: true });
      return next;
    });
  }

  // Keo-tha sap xep/chuyen nhom bang hang muc - dung API HTML5 Drag and Drop
  // thuan (khong them thu vien ngoai, bang chi vai chuc dong la nhieu). Chi
  // luu INDEX dang keo trong 1 ref (khong can state, khong lam re-render moi
  // khi keo qua tung hang). Tha 1 hang muc VAO 1 Muc cha se tu chuyen no vao
  // dung nhom do (thanh hang muc DAU TIEN cua nhom) - tha VAO 1 hang muc
  // khac se xep truoc dong do (thua ke DUNG nhom cua dong do, ke ca "khong
  // thuoc nhom nao"). Keo ca 1 Muc cha se mang theo CA hang muc con cua no
  // (xem getRowBlockRange/moveRowBlock).
  const dragRowIndexRef = useRef<number | null>(null);
  function handleRowDragStart(index: number) {
    dragRowIndexRef.current = index;
  }
  function handleRowDrop(targetIndex: number, targetIsSection: boolean) {
    const fromIndex = dragRowIndexRef.current;
    dragRowIndexRef.current = null;
    if (fromIndex === null || fromIndex === targetIndex) return;
    setItemsDraft(prev => {
      const draggedIsSection = prev[fromIndex]?.rowType === 'section';
      let insertBeforeIndex = targetIndex;
      if (targetIsSection && !draggedIsSection) {
        // Drop an item on a section: make it the section's first child.
        insertBeforeIndex = targetIndex + 1;
      } else if (targetIsSection && draggedIsSection && fromIndex < targetIndex) {
        // Moving a section downward must place its whole block after the
        // target block. Inserting before the target collapses back to the
        // original index once the dragged block is removed.
        insertBeforeIndex = getRowBlockRange(prev, targetIndex)[1];
      }
      const next = moveRowBlock(prev, fromIndex, insertBeforeIndex);
      if (quote) void persistQuote({ items: next }, { silent: true });
      return next;
    });
  }
  // Doi cho voi CA khoi lien ke (tren/duoi) - dung getRowBlockRange 2 lan de
  // biet dung ranh gioi khoi lang gieng (phong khoi do la 1 Section nhieu
  // hang muc con, khong phai luon dung 1 dong).
  function moveRowUpDown(index: number, direction: -1 | 1) {
    setItemsDraft(prev => {
      const [start, end] = getRowBlockRange(prev, index);
      let insertBeforeIndex: number;
      if (direction === -1) {
        if (start === 0) return prev;
        insertBeforeIndex = blockStartEndingAt(prev, start - 1);
      } else {
        if (end >= prev.length) return prev;
        insertBeforeIndex = getRowBlockRange(prev, end)[1];
      }
      const next = moveRowBlock(prev, index, insertBeforeIndex);
      if (quote) void persistQuote({ items: next }, { silent: true });
      return next;
    });
  }

  // Danh sach phang cac dong BAN DUOC (bundle/component) tu cay catalog day
  // du - group chi dung lam ten nhom + loc, khong tu chon duoc. Gan kem
  // groupName cua group CHA GAN NHAT (catalog hien chi 1 cap group->item,
  // nhung ham nay van de quy vong sau phong khi mo rong).
  function flattenCatalogTree(roots: ServiceCatalogItem[]): ServiceCatalogItem[] {
    const out: ServiceCatalogItem[] = [];
    function walk(nodes: ServiceCatalogItem[], nearestGroupName?: string) {
      for (const node of nodes) {
        if (node.itemType === 'group') {
          walk(node.children || [], node.name);
        } else {
          out.push({ ...node, groupName: nearestGroupName });
          if (node.children?.length) walk(node.children, nearestGroupName);
        }
      }
    }
    walk(roots);
    return out;
  }

  function addItemsFromCatalog(itemsIn: QuoteItem[]) {
    if (itemsIn.length === 0) return;
    clearRequiredError('items');
    // Gan id ON DINH cho tung dong MOI ngay tu day (thay vi de trong cho tam
    // server sinh sau khi luu) - can co id THAT SU de theo doi dung batch
    // qua costBatchIds, khong phu thuoc vao index (index se doi khi chen/xoa/
    // keo tha dong khac).
    const items = itemsIn.map(item => (item.id ? item : { ...item, id: newBlockId() }));
    if (items.length > 1) setCostBatchIds(items.map(item => item.id!));
    else setCostBatchIds([]);
    let next = itemsDraft;
    if (catalogInsertAfterIndex != null && itemsDraft[catalogInsertAfterIndex]) {
      // "+" tren 1 dong cu the - chen NGAY SAU dung dong do, ke thua
      // parentItemId cua chinh dong nguon (dong thuoc Muc cha nao thi hang
      // muc moi vao dung Muc cha do; dong khong thuoc Muc cha nao - vd nam
      // ngoai moi Section - thi hang muc moi cung khong co parentItemId,
      // dung yeu cau "nếu dòng không thuộc Mục cha → chèn ngay sau dòng đó
      // ở cấp ngoài").
      const sourceRow = itemsDraft[catalogInsertAfterIndex];
      const insertAt = catalogInsertAfterIndex + 1;
      next = [
        ...next.slice(0, insertAt),
        ...items.map(item => ({ ...item, parentItemId: sourceRow.parentItemId })),
        ...next.slice(insertAt),
      ];
    } else if (catalogTargetSectionId) {
      const sectionIndex = next.findIndex(row => row.id === catalogTargetSectionId);
      if (sectionIndex !== -1) {
        let insertAt = sectionIndex + 1;
        while (insertAt < next.length && next[insertAt].parentItemId === catalogTargetSectionId) insertAt += 1;
        next = [
          ...next.slice(0, insertAt),
          ...items.map(item => ({ ...item, parentItemId: catalogTargetSectionId })),
          ...next.slice(insertAt),
        ];
      } else {
        const parentItemId = trailingParentItemId(next);
        next = [...next, ...items.map(item => ({ ...item, parentItemId }))];
      }
    } else {
      const parentItemId = trailingParentItemId(next);
      next = [...next, ...items.map(item => ({ ...item, parentItemId }))];
    }
    setItemsDraft(next);
    if (quote) void persistQuote({ items: next }, { silent: true });
  }

  /** Mapping khi them tu danh muc: snapshot day du ma/ten, mo ta, don vi, VAT, SL, gia von, markup va Gia khach mac dinh tu catalog. Quyen sua o tren UI/backend van theo role + buoc hien tai. */
  function catalogItemToQuoteItem(item: ServiceCatalogItem): QuoteItem {
    const bundleSnapshot = (item.components || []).map(component => ({
      componentId: component.componentId,
      sku: component.sku,
      name: component.name,
      description: component.description,
      unit: component.unit,
      quantity: component.quantity,
      computedQuantity: component.computedQuantity,
      displayText: component.displayText,
      unitPriceVnd: component.unitPriceVnd,
      monthlyPriceVnd: component.monthlyPriceVnd,
      annualCommitMonthlyPriceVnd: component.annualCommitMonthlyPriceVnd,
      defaultCostPriceVnd: component.defaultCostPriceVnd,
      defaultMarkupPercent: component.defaultCostPriceVnd != null && firstPositiveNumber(component.defaultCustomerPriceVnd, component.monthlyPriceVnd, component.annualCommitMonthlyPriceVnd, component.unitPriceVnd) != null
        ? calculateMarkupFromCostPrice(component.defaultCostPriceVnd, firstPositiveNumber(component.defaultCustomerPriceVnd, component.monthlyPriceVnd, component.annualCommitMonthlyPriceVnd, component.unitPriceVnd)!)
        : null,
      defaultCustomerPriceVnd: firstPositiveNumber(component.defaultCustomerPriceVnd, component.monthlyPriceVnd, component.annualCommitMonthlyPriceVnd, component.unitPriceVnd) ?? component.defaultCustomerPriceVnd ?? component.unitPriceVnd,
      quota: component.quota,
      customerDisplayName: component.customerDisplayName,
      crmNote: component.crmNote,
      quotaPoolKey: component.quotaPoolKey,
      quotaPoolName: component.quotaPoolName,
      quotaPoolQuota: component.quotaPoolQuota,
      quotaPoolLimit: component.quotaPoolLimit,
      required: component.required,
      overagePolicy: component.overagePolicy,
      showOnQuote: component.showOnQuote,
      sortOrder: component.sortOrder,
    }));
    // Gia danh muc luon VND goc; quote USD: quy doi theo ty gia da dong bang cua quote
    // (khong sua danh muc), giu goc VND o unitPriceVnd/costPriceVnd de doi lai khong troi.
    const defaultUnitPriceVnd = resolveCatalogCustomerPrice(item);
    // "Chuan hoa gia von Combo" (2026-10-14) - Combo tu dong dung combo_target
    // (item.defaultCostPriceVnd CUA CHINH Combo, o "Giá vốn target" luc tao/sua
    // Combo trong Thu vien San pham) NEU catalog DA khai bao; chua khai bao (NULL,
    // vd 3 goi Markee Chat hien tai) thi giu nguyen rollup (calculateBundleComponentCost).
    // Khong co toggle nao cho Sale chon - hoan toan tu dong theo du lieu catalog.
    const bundleCostSource: 'target' | 'rollup' = item.itemType === 'bundle' && item.defaultCostPriceVnd != null ? 'target' : 'rollup';
    let defaultCostPriceVnd = item.itemType === 'bundle'
      ? (bundleCostSource === 'target' ? item.defaultCostPriceVnd : calculateBundleComponentCost(bundleSnapshot))
      : (item.defaultCostPriceVnd ?? null);
    // "VAT cộng luôn vào Giá vốn hiển thị" (2026-10-13) - item.defaultCostPriceVnd
    // la gia von THUAN (truoc VAT, xem migration 191); nhan them VAT dau vao
    // RIENG (defaultCostVatRate, KHAC defaultVatRate la VAT dau ra ap cho Gia
    // khach) NGAY luc them vao bao gia - tu do Gia von/Cost tong/Markup/Margin
    // cua dong bao gia nay deu tinh tren gia von DA GOM VAT. Combo khong ap
    // (calculateBundleComponentCost tinh tu tung thanh phan rieng, ngoai pham
    // vi dot nay).
    if (item.itemType !== 'bundle' && defaultCostPriceVnd != null && item.defaultCostVatRate) {
      defaultCostPriceVnd = defaultCostPriceVnd * (1 + item.defaultCostVatRate / 100);
    }
    // Bug thuc te (2026-10-11, mentor bao cao): san pham le chi cau hinh san Gia khach
    // + Markup mac dinh (khong luu san Gia von) thi luc "Chon tu danh muc" hang muc bi
    // them vao voi Gia von RONG ("Bat buoc nhap"), bat Sale tu nham tinh Gia khach /
    // (1+Markup%) roi dien tay - cung cong thuc he thong DA tu lam khi Sale go Gia khach
    // tay o dong trong (handleUnitPriceChange). Ap dung NGAY luc them tu danh muc, dung
    // chung item.defaultMarkupPercent (da duoc backend tra san, xem service_catalog.py),
    // khong doi hanh vi cac san pham DA co san Gia von (item.defaultCostPriceVnd != null).
    if (
      item.itemType !== 'bundle' &&
      defaultCostPriceVnd == null &&
      item.defaultMarkupPercent != null &&
      item.defaultMarkupPercent > -100 &&
      defaultUnitPriceVnd != null &&
      defaultUnitPriceVnd > 0
    ) {
      defaultCostPriceVnd = defaultUnitPriceVnd / (1 + item.defaultMarkupPercent / 100);
    }
    const defaultUnitPrice = toQuoteMoney(defaultUnitPriceVnd, workspaceFx) ?? 0;
    const defaultCostPrice = toQuoteMoney(defaultCostPriceVnd, workspaceFx);
    // Chu ky "tra thang/tra nam" (migration 189, mo rong cho Combo 2026-10-13)
    // - ap dung cho MOI loai hang muc co du CA 2 gia trong danh muc (vd Markee
    // Chat MCHAT-AGENT: Gia thang 39.000/Gia tra nam-thang 29.000), KE CA
    // Combo (card "Giá gói" luc tao Combo da co san 2 o Gia thang/Gia tra
    // nam-thang, chi truoc day bi loai tru o day). Dung CHUNG 1 co che voi
    // san pham le - khong xay dung rieng cho Combo (yeu cau ro). Chon Chu ky
    // MAC DINH khop voi gia resolveCatalogCustomerPrice() DA chon
    // (firstPositiveNumber uu tien defaultCustomerPriceVnd truoc - Combo luon
    // gui defaultCustomerPriceVnd=Gia thang luc tao, nen mac dinh tu nhien la
    // 'monthly') - giu dung hanh vi/con so hien thi NHU CU luc moi them, chi
    // mo khoa dropdown doi qua lai, khong tu doi gia mac dinh đang co. Rieng
    // Combo dang o pricingMode==='auto' (Tu tinh theo GM%) se KHONG cho doi
    // Chu ky o day (xem dieu kien render dropdown ben duoi) vi 2 co che xung
    // dot nhau (gia tu tinh lai vs gia co dinh da snapshot).
    const hasDualCatalogPrice =
      typeof item.monthlyPriceVnd === 'number' && item.monthlyPriceVnd > 0 &&
      typeof item.annualCommitMonthlyPriceVnd === 'number' && item.annualCommitMonthlyPriceVnd > 0;
    const defaultBillingCycle: 'monthly' | 'annual' = defaultUnitPriceVnd === item.annualCommitMonthlyPriceVnd ? 'annual' : 'monthly';
    return {
      ...(workspaceCurrency === 'USD'
        ? { unitPriceVnd: defaultUnitPriceVnd, costPriceVnd: costViewAllowed ? defaultCostPriceVnd : null }
        : {}),
      // Bug thuc te (2026-10-10, xac nhan tu mentor): truoc day fallback ve item.name khi
      // "Mo ta chi tiet" de trong luc tao san pham - Sale co y de trong (khong go gi) nhung
      // cot Mo ta van bi dien trung ten san pham, tuong nham la da luu dung du lieu go. Chi lay
      // dung mo ta that (quoteDescription uu tien, roi toi description), de trong neu ca 2 trong.
      description: item.quoteDescription || item.description || '',
      serviceDescription: item.quoteDisplayName || (item.sku ? `${item.sku} - ${item.name}` : item.name),
      unit: item.unit || '',
      quantity: item.specQuantityPerUnit || 1,
      // Uu tien Gia khach da cau hinh o Bo gia mac dinh (migration 107) -
      // fallback ve Don gia Sale cu (default_unit_price_vnd) cho san pham
      // CHUA duoc cau hinh bo gia moi, tranh Gia khach ve 0 vo ly.
      unitPrice: defaultUnitPrice,
      discountPercent: item.defaultDiscountPercent || 0,
      vatRate: item.defaultVatRate ?? 0,
      // Bo gia MAC DINH cua danh muc chung (migration 107,
      // service_catalog_item_pricing) - CHI la GIA TRI MAC DINH luc chon,
      // sua trong quote KHONG ghi nguoc ve danh muc (dung nguyen tac
      // snapshot, giong het Bang gia VPS Zone). item.defaultCostPriceVnd co
      // the la `undefined` (khong du quyen xem, API da loai han field) hoac
      // `null` (du quyen nhung chua cau hinh) - ca 2 truong hop deu quy ve
      // costPrice=null, KHONG bia so 0.
      costPrice: costViewAllowed ? defaultCostPrice : null,
      // BUG THAT DA GAP: markupPercent truoc day gate theo canEditCostCells
      // (chi yeu cau stage != 'request') nhung backend coi markupPercent la
      // field PRICING (_PRICING_ITEM_FIELD_PAIRS trong quote.py), CHI duoc
      // sua o dung stage 'pricing' - Presale them hang muc o Buoc 2 (technical)
      // co san defaultMarkupPercent se bi BACKEND TU CHOI CA REQUEST voi loi
      // "Markup/Giá khách chỉ được nhập ở Bước 3" du costPrice hoan toan hop
      // le, khien hang muc KHONG luu duoc. Doi sang canEditPricingCells cho
      // dung phan loai field cua backend.
      markupPercent: item.itemType === 'bundle'
        ? calculateMarkupFromCostPrice(costViewAllowed ? defaultCostPrice : null, defaultUnitPrice)
        : calculateMarkupFromCostPrice(costViewAllowed ? defaultCostPrice : null, defaultUnitPrice) ?? item.defaultMarkupPercent ?? null,
      catalogItemId: item.id,
      bundleSnapshot: item.itemType === 'bundle'
        ? {
            pricingMode: 'fixed',
            targetGrossMarginPercent: item.targetGrossMarginPercent ?? 30,
            components: bundleSnapshot,
            costSource: bundleCostSource,
            targetCostPerMonthVnd: bundleCostSource === 'target' ? item.defaultCostPriceVnd ?? null : null,
          }
        : undefined,
      ...(hasDualCatalogPrice
        ? {
            billingCycle: defaultBillingCycle,
            billingTermMonths: defaultBillingCycle === 'annual' ? 12 : 1,
            catalogMonthlyPriceVnd: item.monthlyPriceVnd,
            catalogAnnualCommitMonthlyPriceVnd: item.annualCommitMonthlyPriceVnd,
          }
        : {}),
    };
  }

  /** Mapping cho nguon "Bang gia VPS Zone" (migration 106) - SONG SONG voi
   * catalogItemToQuoteItem(), KHONG sua ham do. Khac 1 diem CO CHU DICH: Zone
   * co san gia von/Rate THAT (khong nhu danh muc noi bo khong co khai niem
   * cost), nen dien san costPrice/markupPercent lam GIA TRI MAC DINH - nhung
   * 2 gate canEditCostCells/canEditPricingCells VAN quyet dinh co duoc SUA
   * hay khong, khong bi mo khoa som hon quy dinh boi nguon Zone. */
  function priceBookItemToQuoteItem(item: PriceBookItem): QuoteItem {
    const preview = previewPriceBookItem({
      costMode: item.costMode,
      unitPriceUsd: item.unitPriceUsd,
      exchangeRate: item.exchangeRate,
      unitPriceVndDirect: item.unitPriceVndDirect,
      importDutyPercent: item.importDutyPercent,
      vatInPercent: item.vatInPercent,
      vatEuPercent: item.vatEuPercent,
      defaultQuantity: item.defaultQuantity,
      defaultRatePercent: item.defaultRatePercent,
      referencePrice: item.referencePrice,
    });
    return {
      description: item.description || item.name,
      serviceDescription: `${item.sku} - ${item.name}`,
      unit: item.unit || '',
      quantity: item.defaultQuantity || 1,
      unitPrice: canEditPricingCells ? toQuoteMoney(preview.unitPrice || 0, workspaceFx) ?? 0 : 0,
      discountPercent: 0,
      vatRate: item.vatEuPercent ?? 0,
      costPrice: canEditCostCells ? toQuoteMoney(preview.costUnit ?? null, workspaceFx) : null,
      ...(workspaceCurrency === 'USD'
        ? {
            unitPriceVnd: canEditPricingCells ? preview.unitPrice || 0 : undefined,
            costPriceVnd: canEditCostCells ? preview.costUnit ?? null : null,
          }
        : {}),
      // Cung bug/fix voi catalogItemToQuoteItem() o tren - markupPercent la
      // field PRICING (chi sua duoc o stage 'pricing'), khong phai canEditCostCells.
      markupPercent: canEditPricingCells ? item.defaultRatePercent ?? null : null,
      catalogItemId: undefined,
      priceBookItemId: item.id,
      priceBookVersionId: item.priceBookVersionId,
      priceBookSnapshot: { ...item, computedAtSelection: preview },
    };
  }

  async function loadPriceBookItems() {
    // BUG THAT DA GAP ("SAO ĐANG TẠO CÁI MỚI MÀ BÊN VPS ZONE K HIỂN DANH MỤC
    // TA"): truoc day chan han khi !quote?.id (dang tao moi, chua co quote
    // that) - khien tab "Bảng giá VPS Zone" luon 0 san pham trong luc tao
    // moi, khac voi "Danh mục nội bộ" van xem binh thuong. quote_id gio la
    // optional o ca repository lan backend (tra danh sach day du, chi an gia
    // von/markup neu thieu quote that) - goi duoc ca khi !quote.
    if (priceBookItems !== null) return;
    setPriceBookLoading(true);
    try {
      const list = await priceBookZoneRepository.listPublishedForQuote(quote?.id);
      setPriceBookItems(list);
    } catch {
      setPriceBookItems([]);
    } finally {
      setPriceBookLoading(false);
    }
  }

  // `target` tuy chon (yeu cau rieng "thao tác thêm hạng mục" - bam "+" tai
  // 1 Muc cha hoac tai 1 dong hang muc, khong chi qua nut "Chọn từ danh mục"
  // chung o cuoi bang nhu truoc): { sectionId } = luon them vao CUOI dung
  // Muc cha do; { afterIndex } = chen NGAY SAU dung dong o vi tri do (dong
  // do co the thuoc 1 Muc cha hay khong, addItemsFromCatalog() tu suy
  // parentItemId tu chinh dong nguon). Khong truyen gi = giu nguyen hanh vi
  // cu (them vao cuoi bang, nguoi dung tu chon Muc cha dich qua dropdown
  // extraToolbar neu muon).
  const draftCatalogIssuerCompanyId =
    quote?.issuerCompanyId ?? quoteForms.find(form => form.id === (draftFormId || defaultFormId))?.issuerCompanyId ?? null;
  // "Đơn vị phát hành mặc định theo workspace" (feedback 2026-10-11, "zone/markee
  // chưa có mặc định đúng tên workspace"): truoc day mac dinh CHI suy tu mau bao
  // gia dang chon (draftCatalogIssuerCompanyId) - mau mac dinh toan he thong chi
  // co 1 (vd "MARKEE..."), khien workspace khac (SecurityZone/Markee tu mau rieng
  // chua gan) khong ra dung ten minh. Uu tien KHOP WORKSPACE HIEN TAI truoc (dung
  // 1 dong active co instance == CRM_INSTANCE, mirror luat da test o backend
  // contract.py:_issuer_of_quote() va CreateQuoteModal.tsx) - chi fallback ve
  // draftCatalogIssuerCompanyId (theo mau) khi workspace khong co/co qua 1 dong
  // khop (khong doan mu).
  const instanceDefaultIssuerCompanyId = (() => {
    const matches = issuerCompanies.filter(company => company.status === 'active' && company.instance === CRM_INSTANCE);
    return matches.length === 1 ? matches[0].id : null;
  })();
  // "Đơn vị phát hành" THAT SU se duoc dung (che do tao moi, !quote) - mac
  // dinh uu tien dung workspace hien tai, sau do moi toi mau bao gia, Sale van
  // doi duoc qua dropdown moi (draftIssuerCompanyIdOverride) ma khong mat mac
  // dinh ban dau. Quote da ton tai (co quote) van giu nguyen issuerCompanyId
  // da luu, KHONG bi override nay anh huong.
  const effectiveIssuerCompanyId = quote
    ? quote.issuerCompanyId ?? null
    : draftIssuerCompanyIdOverride || instanceDefaultIssuerCompanyId || draftCatalogIssuerCompanyId;
  // "Mặc định luôn hiện Markee" (feedback 2026-09-24): quote DA TON TAI ma
  // chua tung gan issuerCompanyId (tao truoc khi tinh nang nay co, hoac Presale
  // tao yeu cau chua dung toi Buoc thuong mai) - hien "MARKEE AI" (code 'MK',
  // xem migration 069_quote_issuer_companies.sql) lam mac dinh thay vi de
  // trong "Chưa chọn" - CHI ap dung cho quote da ton tai, khong dung anh
  // huong luong tao moi (co logic default rieng o CreateQuoteModal/QuoteCenterPage).
  const effectiveIssuerCompany =
    issuerCompanies.find(company => company.id === effectiveIssuerCompanyId) ||
    (quote ? issuerCompanies.find(company => company.code === 'MK') || null : null);

  async function openCatalogPicker(target?: { sectionId?: string; afterIndex?: number }) {
    setCatalogHydrationError(null);
    setCatalogHydrationRetryItem(null);
    setCatalogModalOpen(true);
    setCatalogTargetSectionId(target?.sectionId || '');
    setCatalogInsertAfterIndex(target?.afterIndex ?? null);
    if (catalogSource === 'zone') {
      void loadPriceBookItems();
    }
    // Cache theo DUNG quote?.id da fetch lan truoc - neu quote vua duoc tao
    // that (chuyen tu chua co sang co id that) phai FETCH LAI, khong dung
    // cay cu (fetch luc chua co quote_id se KHONG kem Gia von/Markup - giu
    // nguyen cay do mai mai se ket "khong bao gio thay cost" du bao gia da
    // luu xong).
    if (catalogTree && catalogTreeQuoteId === (quote?.id ?? null)) return;
    setCatalogLoading(true);
    try {
      // context='quote_picker' + quoteId THAT (khi da co) - dieu kien BAT
      // BUOC de backend cap Gia von/Markup (xem _resolve_catalog_pricing_visibility,
      // routers/service_catalog.py). Che do TAO MOI (quote?.id con undefined)
      // se KHONG kem quote_id - Picker van dung duoc binh thuong (Gia khach
      // luon hien), chi CHUA thay Gia von/Markup cho toi khi bao gia duoc
      // luu that (khong con ngoai le "tu cap cho nguoi goi" nhu thiet ke cu
      // - da bi audit bat lo hong bao mat, xem plan).
      const tree = await serviceCatalogRepository.list({
        context: 'quote_picker',
        quoteId: quote?.id,
        issuerCompanyId: draftCatalogIssuerCompanyId,
        // Workspace isolation (issue A): clone standalone LUON pin dung
        // workspace cua minh — giong guard cua useWorkspaceFilter (P&S page);
        // MAIN giu nguyen multi-workspace vi IS_STANDALONE_CRM = false.
        instances: IS_STANDALONE_CRM ? [CURRENT_WORKSPACE_INSTANCE] : undefined,
      });
      setCatalogTree(tree);
      setCatalogTreeQuoteId(quote?.id ?? null);
    } catch {
      setCatalogTree([]);
      setCatalogTreeQuoteId(quote?.id ?? null);
    } finally {
      setCatalogLoading(false);
    }
  }

  // Dau "+" canh 1 hang muc CHUA lien ket (xem cot ten hang muc) - mo THANG
  // QuickAddProductModal, khong can mo ca popup Chọn từ danh mục truoc. Phai
  // tu dam bao catalogTree da tai (dau "+" nay co the la LAN DAU nguoi dung
  // cham toi danh muc trong phien lam viec nay, khac voi luong tu popup Chọn
  // từ danh mục von da goi openCatalogPicker() truoc do).
  function openQuickAddForRow(index: number, locked?: boolean) {
    setQuickAddProductTarget({ linkIndex: index, locked });
    if (!catalogTree || catalogTreeQuoteId !== (quote?.id ?? null)) void refreshCatalogTree();
  }

  const catalogFlatItems = useMemo(() => (catalogTree ? flattenCatalogTree(catalogTree) : []), [catalogTree]);
  const catalogSectionOptions = useMemo(
    () => itemsDraft.filter(row => row.rowType === 'section' && row.id).map(row => ({ id: row.id as string, label: row.description || 'Mục cha' })),
    [itemsDraft]
  );

  // Khoa trung lap: catalogItemId/priceBookItemId -> index dong DA CO trong
  // itemsDraft (bo qua Muc cha). Tinh lai moi render - phan anh dung state
  // THAT ngay luc bam "Them vao bao gia", khong cache.
  const existingCatalogKeys = useMemo(() => {
    const map = new Map<string, number>();
    itemsDraft.forEach((row, index) => {
      if (row.rowType !== 'section' && row.catalogItemId) map.set(row.catalogItemId, index);
    });
    return map;
  }, [itemsDraft]);
  const existingZoneKeys = useMemo(() => {
    const map = new Map<string, number>();
    itemsDraft.forEach((row, index) => {
      if (row.rowType !== 'section' && row.priceBookItemId) map.set(row.priceBookItemId, index);
    });
    return map;
  }, [itemsDraft]);

  // Dung CHUNG useCatalogItemAdd (module service-catalog) cho ca 2 nguon -
  // dam bao hanh vi "san pham da co trong bang" GIONG HET nhau (hien "Da
  // them" + ConfirmModal tang SL/them dong moi) nhu FillQuoteStep dung cho
  // luong "Tao bao gia nhanh" (xem CatalogPickerModal + useCatalogItemAdd).
  const catalogAdd = useCatalogItemAdd<QuoteItem>({ existingKeys: existingCatalogKeys, onAdd: addItemsFromCatalog });
  const zoneAdd = useCatalogItemAdd<QuoteItem>({ existingKeys: existingZoneKeys, onAdd: addItemsFromCatalog });

  const internalPickerItems: CatalogPickerListItem[] = useMemo(
    () =>
      catalogFlatItems.map(item => ({
        id: item.id,
        // BUG THAT DA GAP: thieu itemType khien CatalogPickerModal loc
        // item.itemType === 'bundle' luon ra RONG (tab "Goi Combo" luon hien
        // 0 du API/DB co du lieu dung) - Combo khong bao gio hien duoc trong
        // Product Picker cua Quote Workspace. components/monthlyPriceVnd/...
        // cung thieu (can cho phan "Xem thanh phan" khi expand 1 Combo).
        // flattenCatalogTree() chi push node itemType='component'|'bundle'
        // (group luon bi "walk" xuyen qua, khong bao gio vao mang phang nay) -
        // ep kieu hep lai dung voi thuc te runtime, khop CatalogPickerListItem.
        itemType: item.itemType as 'component' | 'bundle',
        components: item.components,
        sku: item.sku,
        name: item.name,
        description: item.description,
        quoteDisplayName: item.quoteDisplayName,
        quoteDescription: item.quoteDescription,
        quoteCta: item.quoteCta,
        groupName: item.groupName,
        unit: item.unit,
        vatRate: item.defaultVatRate,
        costPriceVnd: item.defaultCostPriceVnd,
        markupPercent: item.defaultMarkupPercent,
        customerPriceVnd: resolveCatalogCustomerPrice(item),
        monthlyPriceVnd: item.monthlyPriceVnd,
        annualCommitMonthlyPriceVnd: item.annualCommitMonthlyPriceVnd,
        annualTotalPriceVnd: item.annualTotalPriceVnd,
        status: item.status,
        alreadyAdded: existingCatalogKeys.has(item.id),
      })),
    [catalogFlatItems, existingCatalogKeys]
  );
  function handleAddSelectedCatalogItems(ids: string[]) {
    const selectedItems = catalogFlatItems.filter(item => ids.includes(item.id));
    const dedupCount = catalogAdd.handleAddSelected(
      selectedItems.map(item => ({ key: item.id, item: catalogItemToQuoteItem(item), label: item.name }))
    );
    if (dedupCount === 0) setCatalogModalOpen(false);
  }

  function handleAddSelectedZoneItems(ids: string[]) {
    const selectedItems = (priceBookItems || []).filter(item => ids.includes(item.id));
    const dedupCount = zoneAdd.handleAddSelected(
      selectedItems.map(item => ({ key: item.id, item: priceBookItemToQuoteItem(item), label: item.name }))
    );
    if (dedupCount === 0) setCatalogModalOpen(false);
  }

  // Lam moi catalogTree SAU KHI tao san pham/nhom moi (QuickAddProductModal/
  // QuickAddGroupModal) - dung LAI DUNG API/cache-key voi openCatalogPicker()
  // (context='quote_picker' + quote?.id) de san pham/nhom vua tao "xuất hiện
  // ngay trong danh sách" voi DAY DU gia von/markup (khong phai ban rong).
  async function refreshCatalogTree(): Promise<ServiceCatalogItem[] | null> {
    try {
      const tree = await serviceCatalogRepository.list({
        context: 'quote_picker',
        quoteId: quote?.id,
        issuerCompanyId: draftCatalogIssuerCompanyId,
        // Workspace isolation (issue A): clone standalone LUON pin dung
        // workspace cua minh — giong guard cua useWorkspaceFilter (P&S page);
        // MAIN giu nguyen multi-workspace vi IS_STANDALONE_CRM = false.
        instances: IS_STANDALONE_CRM ? [CURRENT_WORKSPACE_INSTANCE] : undefined,
      });
      setCatalogTree(tree);
      setCatalogTreeQuoteId(quote?.id ?? null);
      return tree;
    } catch {
      // Giu nguyen cay cu neu lam moi loi - khong lam hong popup dang mo.
      return null;
    }
  }

  // "+ Nhóm sản phẩm" - nhom tao xong: lam moi cay + tu dong loc sang dung
  // nhom vua tao (rong, chua co san pham nao) de Sale "chuyển sang nhóm vừa
  // tạo và thêm sản phẩm ngay" nhu yeu cau, khong bat thoat popup.
  useEffect(() => {
    const needsBundlePricing = itemsDraft.some(item =>
      item.catalogItemId &&
      bundleSnapshotComponents(item).some(component =>
        component.showOnQuote !== false &&
        (component.defaultCostPriceVnd === undefined || component.defaultMarkupPercent === undefined || component.defaultCustomerPriceVnd === undefined)
      )
    );
    if (!needsBundlePricing) return;
    if (catalogTree && catalogTreeQuoteId === (quote?.id ?? null)) return;
    void refreshCatalogTree();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsDraft, catalogTree, catalogTreeQuoteId, quote?.id]);

  // Sua / ngung kinh doanh / xoa san pham ngay trong popup chon san pham (nut o cot "Thao tac").
  function handleCatalogEditItem(item: { id: string }) {
    const full = catalogFlatItems.find(entry => entry.id === item.id);
    if (!full) {
      showToast(false, 'Không tìm thấy sản phẩm để sửa.');
      return;
    }
    setQuickEditProduct(full);
  }
  async function handleCatalogToggleItemStatus(item: { id: string; name?: string; status?: string }) {
    const next = item.status === 'inactive' ? 'active' : 'inactive';
    await serviceCatalogRepository.update(item.id, { status: next });
    await refreshCatalogTree();
    showToast(true, next === 'inactive' ? `Đã ngừng kinh doanh "${item.name || 'sản phẩm'}".` : `Đã kích hoạt lại "${item.name || 'sản phẩm'}".`);
  }
  async function handleCatalogDeleteItem(item: { id: string; name?: string }) {
    const label = item.name || 'sản phẩm này';
    if (!window.confirm(`Xoá "${label}" khỏi Sản phẩm & dịch vụ?`)) return;
    try {
      const result = await serviceCatalogRepository.delete(item.id);
      await refreshCatalogTree();
      if (result?.deactivated) {
        showToast(true, `"${label}" đang được báo giá khác tham chiếu nên không xoá hẳn được, hệ thống đã chuyển sang Ngừng kinh doanh.`);
      } else {
        showToast(true, `Đã xoá "${label}".`);
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không xoá được sản phẩm.');
    }
  }

  async function handleGroupCreated(created: ServiceCatalogItem) {
    await refreshCatalogTree();
    setPickerGroupFilter(created.name);
    setQuickAddGroupOpen(false);
    showToast(true, `Đã tạo nhóm "${created.name}".`);
  }

  // "+ Sản phẩm mới" (tu popup, them thanh DONG MOI) HOAC dau "+" canh 1
  // hang muc co san (chi GAN ID nguoc lai dong do, khong tao dong moi) - xem
  // giai thich quickAddProductTarget o khai bao state.
  async function hydrateQuickCreatedProduct(created: ServiceCatalogItem) {
    setCatalogHydratingItem(created);
    setCatalogHydrationRetryItem(null);
    setCatalogHydrationError(null);
    const tree = await refreshCatalogTree();
    if (!tree) {
      setCatalogHydrationError(`Không tải lại được giá của “${created.name}”.`);
      setCatalogHydrationRetryItem(created);
      setCatalogHydratingItem(null);
      setQuickAddProductTarget(null);
      return null;
    }
    const fetched = flattenCatalogTree(tree).find(item => item.id === created.id);
    if (!fetched) {
      setCatalogHydrationError(`Không tìm thấy “${created.name}” sau khi tạo.`);
      setCatalogHydrationRetryItem(created);
      setCatalogHydratingItem(null);
      setQuickAddProductTarget(null);
      return null;
    }
    // Response pricing cua QuickAdd la authoritative neu list bi cache cham;
    // response list lai bo sung group/issuer context. Khong de undefined tu
    // list ghi de mat bo gia vua luu thanh cong.
    const hydrated = {
      ...created,
      ...fetched,
      defaultCostPriceVnd: fetched.defaultCostPriceVnd !== undefined ? fetched.defaultCostPriceVnd : created.defaultCostPriceVnd,
      defaultMarkupPercent: fetched.defaultMarkupPercent !== undefined ? fetched.defaultMarkupPercent : created.defaultMarkupPercent,
      defaultCustomerPriceVnd: fetched.defaultCustomerPriceVnd !== undefined ? fetched.defaultCustomerPriceVnd : created.defaultCustomerPriceVnd,
    };
    setCatalogTree(current => current ? current.map(group => ({
      ...group,
      children: (group.children || []).map(item => item.id === hydrated.id ? hydrated : item),
    })) : tree);
    setCatalogHydratingItem(null);
    setCatalogHydrationRetryItem(null);
    return hydrated;
  }

  async function handleQuickAddProductCreated(created: ServiceCatalogItem) {
    const hydrated = await hydrateQuickCreatedProduct(created);
    if (!hydrated) return;
    if (quickAddProductTarget && typeof quickAddProductTarget === 'object') {
      const { linkIndex, locked } = quickAddProductTarget;
      if (locked) {
        // "k cần tạo phiên bản mới bro" - quote/version da khoa: VAN cho tao
        // san pham vao "Sản phẩm & dịch vụ" binh thuong (khong con bat qua
        // luong "Tạo phiên bản mới" nua), nhung KHONG ghi catalogItemId
        // nguoc lai dong hang muc cua version da khoa (giu nguyen bat bien
        // du lieu quote da duyet - dung tinh than yeu cau truoc do "có thể
        // cho tạo vào Sản phẩm & dịch vụ, nhưng không được ghi ngược ID vào
        // version đã khóa").
        showToast(true, `Đã tạo "${created.name}" vào Sản phẩm & dịch vụ. Báo giá đã khoá nên chưa liên kết vào hạng mục này.`);
        setQuickAddProductTarget(null);
        return;
      }
      // Gia khach/gia von/markup/VAT cua san pham vua tao phai hien NGAY tren dong hang muc (truoc day chi gan catalogItemId nen
      // phai xoa dong them lai moi thay gia). Giu nguyen mo ta/so luong Sale da go TREN BANG; nhung neu dong con
      // trong mo ta (chua go gi) thi lay mo ta Sale vua nhap trong modal tao san pham (bug thuc te 2026-10-10: go
      // "Mo ta chi tiet" trong modal + bam luu nhung dong bao gia van trong vi field nay bi loai khoi danh sach patch).
      const priced = catalogItemToQuoteItem(hydrated);
      setItemsDraft(prev => {
        const next = prev.map((row, i) => {
          if (i !== linkIndex) return row;
          return {
            ...row,
            catalogItemId: hydrated.id,
            description: row.description?.trim() ? row.description : priced.description,
            unit: row.unit || priced.unit,
            vatRate: priced.vatRate,
            discountPercent: row.discountPercent || priced.discountPercent,
            // Dong con TRONG (gia khach/gia von = 0) thi luon lay gia san pham vua tao - giong luc them tu danh muc (khong phu thuoc
            // quyen sua o; neu khong, Sale khong co quyen sua gia khach se thay 0 d / markup -100%). Dong da co gia thi chi ghi de khi duoc quyen sua.
            ...((canEditPricingCells || !Number(row.unitPrice))
              ? { unitPrice: priced.unitPrice, markupPercent: priced.markupPercent, ...(priced.unitPriceVnd !== undefined ? { unitPriceVnd: priced.unitPriceVnd } : {}) }
              : {}),
            ...((canEditCostCells || !Number(row.costPrice))
              ? { costPrice: priced.costPrice, ...(priced.costPriceVnd !== undefined ? { costPriceVnd: priced.costPriceVnd } : {}) }
              : {}),
          };
        });
        if (quote) void persistQuote({ items: next }, { silent: true });
        return next;
      });
      showToast(true, `Đã thêm "${created.name}" vào Sản phẩm & dịch vụ và điền giá vào hạng mục này.`);
    } else {
      // 'newRow' - CHI tao san pham + tu tich chon trong Picker (van dang
      // mo), KHONG tu dong them vao bao gia (xem giai thich o khai bao
      // autoSelectCatalogItemId) - Sale tu bam "+ Thêm vào báo giá" khi da
      // san sang.
      setAutoSelectCatalogItemId(hydrated.id);
      // Tao xong thi nhay vao dung nhom cua san pham moi (de thay no ngay trong danh sach).
      setPickerGroupFilter(hydrated.groupName || 'Chưa phân nhóm');
      showToast(true, `Đã tạo "${created.name}" và tự chọn trong danh sách — bấm "+ Thêm vào báo giá" khi sẵn sàng.`);
    }
    setQuickAddProductTarget(null);
  }

  async function requestCurrencyChange(target: QuoteCurrency) {
    if (target === workspaceCurrency || !canSwitchQuoteCurrency) return;
    // Chon USD: lay TY GIA HE THONG MOI NHAT (khong dung ban cache cu) de khong bat nhap tay.
    let rate: number | null;
    if (target === 'USD') {
      const info = await fetchSystemUsdVndRateInfo(true);
      rate = info?.rate ?? null;
      setSystemRateInfo(info);
      setSystemExchangeRate(rate);
    } else {
      rate = workspaceExchangeRate;
    }
    if (!hasPricedItems && (target === 'VND' || (rate != null && rate > 0))) {
      void applyCurrencySwitch(target, target === 'USD' ? rate : null);
      return;
    }
    setCurrencySwitch({ target, rateInput: target === 'USD' ? rate : null });
  }

  // "Gia da gom VAT" (migration 204) - KHONG rescale unitPrice gi ca (khac
  // currency), chi doi cach dien giai cong thuc -> doi don gian hon han:
  // chua co hang muc nao gia thi doi thang luon, da co hang muc roi thi
  // canh bao truoc (window.confirm, khong lam modal rieng) vi tong tien se
  // THAY DOI sau khi xac nhan du so unitPrice khong doi.
  function requestPriceModeChange(target: QuotePriceMode) {
    if (target === workspacePriceMode || !canSwitchPriceMode) return;
    if (!hasPricedItems) {
      void applyPriceModeSwitch(target);
      return;
    }
    const label = target === 'inclusive' ? 'Giá đã gồm VAT' : 'Giá chưa gồm VAT';
    const ok = window.confirm(
      `Đổi cách tính VAT sang "${label}"?\n\nĐơn giá của các hạng mục đã nhập sẽ KHÔNG bị quy đổi/tính lại số — chỉ thay đổi cách hiểu đơn giá đó. Tổng tiền thanh toán của báo giá sẽ thay đổi sau khi xác nhận.`
    );
    if (ok) void applyPriceModeSwitch(target);
  }

  async function applyPriceModeSwitch(target: QuotePriceMode) {
    if (!quote) {
      setDraftPriceMode(target);
      return;
    }
    await persistQuote({ priceMode: target });
  }

  async function applyCurrencySwitch(target: QuoteCurrency, rate: number | null) {
    const to: QuoteFx = { currency: target, rate: target === 'USD' ? rate : null };
    if (target === 'USD' && !(to.rate && to.rate > 0)) {
      window.alert('Vui lòng nhập tỷ giá USD → VND lớn hơn 0.');
      return;
    }
    const nextItems = convertQuoteItemsCurrency(itemsDraft, workspaceFx, to);
    if (!quote) {
      setDraftCurrency(target);
      setDraftExchangeRate(to.rate);
      setItemsDraft(nextItems);
      if (draftOverallDiscountAmount != null && draftOverallDiscountAmount > 0) {
        const vndVal = fromQuoteMoney(draftOverallDiscountAmount, workspaceFx);
        setDraftOverallDiscountAmount(toQuoteMoney(vndVal ?? draftOverallDiscountAmount, to));
      }
      return;
    }
    // Quote da ton tai: luu NGAY (currency + ty gia chot + hang muc da quy doi trong cung 1 request)
    // de DB khong bao gio lech tien te voi gia tung dong.
    setLastAppliedMarkupPct(null);
    setLastAppliedMarginPct(null);
    const convertedOverallAmount =
      typeof quote.data?.overallDiscountAmount === 'number' && quote.data.overallDiscountAmount > 0
        ? toQuoteMoney(fromQuoteMoney(quote.data.overallDiscountAmount, workspaceFx) ?? quote.data.overallDiscountAmount, to)
        : quote.data?.overallDiscountAmount;
    await persistQuote({
      items: nextItems,
      data: {
        ...quote.data,
        currency: target,
        ...(convertedOverallAmount !== undefined ? { overallDiscountAmount: convertedOverallAmount } : {}),
      },
      currency: target,
      exchangeRate: to.rate,
    });
  }

  function increaseExistingRowQty(existingIndex: number, addQuantity: number) {
    setItemsDraft(prev => {
      const next = prev.map((row, index) => (index === existingIndex ? { ...row, quantity: (row.quantity || 0) + (addQuantity || 1), discountAmount: undefined } : row));
      if (quote) void persistQuote({ items: next }, { silent: true });
      return next;
    });
  }


  // "Nap tu bao gia gan nhat" - CHI hien CTA khi thuc su tim thay 1 bao gia
  // KHAC (cung deal) co hang muc that qua API that (getQuotes() + loc client
  // theo dealId) - khong bao gio bia san 1 nut "co ve nhu co du lieu".
  useEffect(() => {
    if (quote) return; // chi ap dung luc tao moi
    if (!draftDealId) {
      setRecentDealQuote(null);
      return;
    }
    let alive = true;
    seedingQuoteRepository
      .getQuotes()
      .then(all => {
        if (!alive) return;
        const candidates = all
          .filter(q => q.dealId === draftDealId && q.items && q.items.length > 0)
          .sort((a, b) => new Date(b.updatedAt || b.createdAt).getTime() - new Date(a.updatedAt || a.createdAt).getTime());
        setRecentDealQuote(candidates[0] || null);
      })
      .catch(() => {
        if (alive) setRecentDealQuote(null);
      });
    return () => {
      alive = false;
    };
  }, [draftDealId, quote]);

  function loadFromRecentQuote() {
    if (!recentDealQuote) return;
    // Yeu cau that: nap tu bao gia gan nhat CHI nap Gia von (costPrice) -
    // Markup/Gia khach la quyet dinh rieng cua Sale cho TUNG khach/deal,
    // KHONG duoc tu dong keo theo gia cu cua 1 khach/deal khac - Presale/Sale
    // luon phai tu dinh gia lai tu dau cho bao gia moi nay, chi do lai duoc
    // phan uoc luong ky thuat (gia von) da lam truoc do.
    const cloned = recentDealQuote.items.map(item => ({
      description: item.description,
      serviceDescription: item.serviceDescription,
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: 0,
      discountPercent: item.discountPercent ?? 0,
      vatRate: item.vatRate ?? 0,
      costPrice: item.costPrice ?? null,
      markupPercent: null,
      catalogItemId: item.catalogItemId,
    }));
    const next = [...itemsDraft, ...cloned];
    setItemsDraft(next);
    if (quote) void persistQuote({ items: next }, { silent: true });
  }

  function removeItemRow(index: number) {
    const target = itemsDraft[index];
    // Xoa 1 Muc cha (Section) thi xoa LUON toan bo hang muc con thuoc nhom do
    // (khop hanh vi ON DELETE CASCADE tren parent_item_id da co san o DB tu
    // migration 063 - khong de lai hang muc "mo coi" khong thuoc nhom nao ma
    // nguoi dung khong co y dinh giu lai rieng).
    const next = target?.rowType === 'section' && target.id
      ? itemsDraft.filter((row, i) => i !== index && row.parentItemId !== target.id)
      : itemsDraft.filter((_, i) => i !== index);
    setItemsDraft(next);
    if (quote) void persistQuote({ items: next }, { silent: true });
  }

  // Markup nhanh (preset +15/20/25/30% hoac Tuy chinh) - CHI ap cho hang muc
  // THAT (row.costPrice != null da tu loai Muc cha, vi Muc cha luon co
  // costPrice=null). Neu >=1 dong da co markupPercent (da tung nhap gia
  // truoc do) thi phai xac nhan ghi de qua ConfirmModal (yeu cau rieng - benh
  // vien nhieu lan ghi de nham markup dang dung khi bam preset khac).
  function doApplyQuickMarkup(percent: number) {
    if (!isValidMarkupPercent(percent)) return;
    const next = itemsDraft.map(row =>
      row.costPrice != null ? { ...row, markupPercent: percent, unitPrice: roundForQuote(Math.max(0, row.costPrice * (1 + percent / 100))), discountAmount: undefined } : row
    );
    setItemsDraft(next);
    setLastAppliedMarkupPct(percent);
    setLastAppliedMarginPct(null);
    if (quote) void persistQuote({ items: next }, { silent: true });
  }
  // Margin mục tiêu (KHOI PHUC - yeu cau rieng): suy nguoc gia khach tu
  // margin MUON DAT (margin = loi nhuan/gia khach, KHONG phai loi nhuan/
  // cost) - unitPrice = cost / (1 - margin/100), roi tu do suy lai
  // markupPercent (LUON chi luu markupPercent tren row, margin CHUA BAO GIO
  // luu rieng - chi tinh lai o render, xem bien `margin` trong vong lap
  // render ben duoi) - dam bao Markup/Margin khong bao gio mau thuan nhau vi
  // chi co DUY NHAT markupPercent la nguon that.
  function doApplyTargetMargin(marginPercent: number) {
    const next = itemsDraft.map(row => {
      if (row.costPrice == null) return row;
      const rawUnitPrice = customerPriceFromTargetGrossMargin(row.costPrice, marginPercent);
      if (rawUnitPrice == null) return row;
      return { ...row, unitPrice: roundForQuote(rawUnitPrice), markupPercent: marginPercent, discountAmount: undefined };
    });
    setItemsDraft(next);
    setLastAppliedMarginPct(marginPercent);
    setLastAppliedMarkupPct(null);
    if (quote) void persistQuote({ items: next }, { silent: true });
  }

  const [markupApplyConfirm, setMarkupApplyConfirm] = useState<{ percent: number } | null>(null);
  function applyQuickMarkup(percent: number) {
    if (!isValidMarkupPercent(percent)) {
      window.alert('Markup phải từ -100% trở lên.');
      return;
    }
    const hasExisting = itemsDraft.some(row => row.costPrice != null && row.markupPercent != null);
    if (hasExisting) {
      setMarkupApplyConfirm({ percent });
      return;
    }
    doApplyQuickMarkup(percent);
  }

  function applyCustomMarkup(percent: number) {
    if (!isValidMarkupPercent(percent)) {
      window.alert('Markup phải từ -100% trở lên.');
      return;
    }
    doApplyQuickMarkup(percent);
  }

  const [marginApplyConfirm, setMarginApplyConfirm] = useState<{ percent: number } | null>(null);
  function applyTargetMargin(marginPercent: number) {
    if (!isValidTargetMarginPercent(marginPercent)) {
      window.alert('Margin phải trong khoảng 0% đến dưới 100%.');
      return;
    }
    const hasExisting = itemsDraft.some(row => row.costPrice != null && row.markupPercent != null);
    if (hasExisting) {
      setMarginApplyConfirm({ percent: marginPercent });
      return;
    }
    doApplyTargetMargin(marginPercent);
  }

  // Markup Tuy chinh (o nhap % rieng, canh cac nut preset - yeu cau rieng,
  // dung CHUNG applyQuickMarkup/doApplyQuickMarkup nhu preset, khong tach
  // logic rieng).
  const [markupCustomInput, setMarkupCustomInput] = useState('');
  // Margin Tuy chinh - tuong tu Markup Tuy chinh o tren.
  const [marginCustomInput, setMarginCustomInput] = useState('');
  // Highlight dung nut preset Markup/Margin vua ap de biet dang o muc nao - 2
  // nhom loai tru nhau (ap Markup thi bo highlight Margin va nguoc lai, vi 2
  // cach nhap khac nhau du cung chi ra 1 markupPercent duy nhat).
  const [lastAppliedMarkupPct, setLastAppliedMarkupPct] = useState<number | null>(null);
  const [lastAppliedMarginPct, setLastAppliedMarginPct] = useState<number | null>(null);

  // Thu gon Activity (yeu cau chung, khong rieng 1 stage) - mac dinh chi hien
  // ACTIVITY_COLLAPSED_LIMIT dong moi nhat, toggle "Xem tat ca (N)"/"Thu gon"
  // dung chung 1 state cho ca 2 panel Activity trong workspace.
  const [activityExpanded, setActivityExpanded] = useState(false);

  // CK tong (yeu cau rieng): TRUOC DAY co 1 o "CK tổng" trong quickbar tu
  // set `discountPercent` cho TUNG DONG (ap dung o buoc Thanh tien = subtotal
  // - subtotal*discountPercent/100 - xem lineSubtotal ben duoi) - BUG vi CK
  // tong lai am tham thay doi so lieu tung dong, trai voi yeu cau "CK tổng
  // chỉ giảm trên tổng tiền cuối báo giá, không đổi Markup/Giá khách/ĐV từng
  // dòng". Quote DA CO SAN dung 1 co che nay roi: cot `overall_discount_percent`
  // tren quotes (KHONG dung tren tung quote_items) - chi tru thang vao
  // `totalAmount` sau cung (xem "Giá sau giảm" o khoi Loi nhuan ben duoi, cung
  // dùng chính field nay) - XOA hang "CK tổng" cu (tung set discountPercent
  // tung dong) va THAY bang o nhap CUNG tro toi `quote.overallDiscountPercent`
  // ngay trong quickbar (ke Markup nhanh) de de thao tac, khong tao co che
  // thu 2 nao moi.

  const paymentTermsBlockDraft = quote?.data?.customBlocks?.find(b => b.kind === 'payment_terms');
  const paymentTermsDaysMatch = paymentTermsBlockDraft?.content.match(/(\d+)/);
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  useEffect(() => {
    setPaymentTermsDays(paymentTermsDaysMatch ? paymentTermsDaysMatch[1] : '30');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id]);

  function applyPaymentTerms(days: string) {
    if (!quote) {
      // Che do tao moi: chua co quote.data that - giu tam o state rieng,
      // gop vao customBlocks that luc createRequest().
      setDraftPaymentTermsDays(days);
      return;
    }
    const blocks = [...(quote.data?.customBlocks || [])];
    const idx = blocks.findIndex(b => b.kind === 'payment_terms');
    const newBlock = {
      id: idx >= 0 ? blocks[idx].id : newBlockId(),
      kind: 'payment_terms' as const,
      title: 'Điều khoản thanh toán',
      content: `Thanh toán trong ${days} ngày kể từ ngày duyệt báo giá.`,
    };
    if (idx >= 0) blocks[idx] = newBlock;
    else blocks.push(newBlock);
    void persistQuote({ data: { ...quote.data, customBlocks: blocks } }, { silent: true });
  }

  // Popup nho canh nut "+ Điều khoản" (thay window.prompt() cu) - o nhap
  // ngay ke ben, khong con hop thoai native cua trinh duyet.
  const [termNotePopoverOpen, setTermNotePopoverOpen] = useState(false);
  const [termNoteInput, setTermNoteInput] = useState('');

  function submitTermNote() {
    const text = termNoteInput.trim();
    if (!text) return;
    if (!quote) {
      setDraftExtraTerms(prev => [...prev, { id: newBlockId(), title: 'Điều khoản', content: text }]);
    } else {
      const blocks = [...(quote.data?.customBlocks || []), { id: newBlockId(), kind: 'custom_field' as const, title: 'Điều khoản', content: text }];
      void persistQuote({ data: { ...quote.data, customBlocks: blocks } }, { silent: true });
    }
    setTermNoteInput('');
    setTermNotePopoverOpen(false);
  }

  // Danh sach dieu khoan bo sung da them (nut "+ Điều khoản") - hien NGAY
  // duoi quickbar kem Sửa/Xóa, ca 2 che do: che do tao moi doc draftExtraTerms
  // (chua ghi DB that), quote da ton tai doc thang tu quote.data.customBlocks
  // (kind='custom_field' - KHONG lay payment_terms/scope_of_work, 2 kind do
  // co UI rieng o cho khac).
  const extraTermsList = quote
    ? (quote.data?.customBlocks || []).filter(b => b.kind === 'custom_field').map(b => ({ id: b.id, title: b.title, content: b.content }))
    : draftExtraTerms;

  function editTermNote(id: string) {
    const current = extraTermsList.find(t => t.id === id);
    if (!current) return;
    const text = window.prompt('Sửa điều khoản:', current.content);
    if (text === null || !text.trim()) return;
    if (!quote) {
      setDraftExtraTerms(prev => prev.map(t => (t.id === id ? { ...t, content: text.trim() } : t)));
      return;
    }
    const blocks = (quote.data?.customBlocks || []).map(b => (b.id === id ? { ...b, content: text.trim() } : b));
    void persistQuote({ data: { ...quote.data, customBlocks: blocks } }, { silent: true });
  }

  function removeTermNote(id: string) {
    if (!quote) {
      setDraftExtraTerms(prev => prev.filter(t => t.id !== id));
      return;
    }
    const blocks = (quote.data?.customBlocks || []).filter(b => b.id !== id);
    void persistQuote({ data: { ...quote.data, customBlocks: blocks } }, { silent: true });
  }

  // The gon "Yeu cau & pham vi cong viec" cho bao gia DA TON TAI - hien tom
  // tat readonly (giong mockup), bam "Chinh sua" moi lo textarea. Luu vao
  // cung noi da dung o che do tao moi (customBlocks kind='scope_of_work' +
  // data.requestSummary) - KHONG tao co che luu rieng thu hai.
  const scopeBlock = quote?.data?.customBlocks?.find(b => b.kind === 'scope_of_work');
  const requestSummaryText = typeof quote?.data?.requestSummary === 'string' ? quote.data.requestSummary : '';
  // Bug da xac nhan (audit trude): expectedProducts duoc GHI luc tao quote
  // nhung khong co cho nao DOC lai sau khi quote da ton tai - them bien nay
  // + dua vao form Chinh sua/tom tat de nguoi dung con thay lai duoc.
  const expectedProductsText = typeof quote?.data?.expectedProducts === 'string' ? quote.data.expectedProducts : '';
  const [scopeEditing, setScopeEditing] = useState(false);
  const [editSummary, setEditSummary] = useState('');
  const [editScope, setEditScope] = useState('');
  // BUG THAT DA GAP ("card Yêu cầu & phạm vi đóng sẵn không mở được"): truoc
  // day `open` cua <details> duoc TINH LAI moi lan render (theo
  // editSummary/editScope hien tai) - component nay re-render RAT thuong
  // xuyen (autosave onBlur o hang chuc o input khac), nen ngay sau khi
  // nguoi dung bam mo tay, 1 render tiep theo (do 1 o BAT KY khac thay doi)
  // se tinh lai `open` va React DONG LAI NGAY, ghi de thao tac bam cua
  // nguoi dung. Fix: chi tinh gia tri MAC DINH 1 LAN duy nhat luc mount
  // (lazy initializer), sau do doc/ghi qua state rieng nay + onToggle - la
  // pattern dung de bien 1 <details> "uncontrolled tu nhien" thanh co the
  // set MAC DINH ban dau ma khong bi ep lai lien tuc.
  // Chot lai theo yeu cau ro rang cua nguoi dung: LUON mac dinh DONG (khong
  // con phan biet co/khong co du lieu nua) - "cần thì mới mở", tu bam mo khi
  // muon xem/sua lai.
  const [scopeCardOpen, setScopeCardOpen] = useState(false);
  // Card "Bàn giao kỹ thuật" - CHOT LAI LAN 3 (yeu cau ro rang "Khối này mặc
  // định đóng khi mở popup yêu cầu báo giá... Bàn giao kỹ thuật chỉ là tính
  // năng hỗ trợ, không phải điều kiện bắt buộc"): mac dinh DONG (dao nguoc
  // lai quyet dinh truoc do). Checklist trong card nay KHONG con dung de
  // chan Luu/Chuyen buoc/Ban giao/Duyet nua; card chi con la tinh nang ho tro.
  const [handoffCardOpen, setHandoffCardOpen] = useState(false);
  // "Kế hoạch thanh toán" - KHAC voi scope/handoff o tren (luon mac dinh
  // dong): card nay lien quan truc tiep den tien nen phai TU MO khi con
  // thieu/sai de Sale khong bo qua (yeu cau rieng) - dong bo lai theo dung
  // paymentPlan CUA QUOTE trong effect [quote?.id] ben duoi (cung ly do
  // "QuoteCenterPage khong unmount modal" nhu scopeCardOpen/handoffCardOpen).
  const [paymentPlanCardOpen, setPaymentPlanCardOpen] = useState(false);
  // Card "Hạng mục & giá khách" o ban tom tat quote da khoa (review/
  // approved/published) - yeu cau rieng "cho thu gon" - mac dinh dong,
  // giong "Yêu cầu & phạm vi".
  const [summaryItemsCardOpen, setSummaryItemsCardOpen] = useState(false);
  const [editExpectedProducts, setEditExpectedProducts] = useState('');
  // "Giới hạn xem link báo giá bằng Email hoặc Số điện thoại" (migration 118,
  // thay the checkbox+email don le cu) - state cuc bo cho khoi sua trong card
  // "Thông tin phát hành", dong bo lai TU quote moi lan doi quote?.id (cung
  // pattern voi scopeCardOpen/handoffCardOpen ben tren - QuoteCenterPage
  // khong unmount modal giua 2 lan mo quote khac nhau).
  const [accessMode, setAccessMode] = useState<'none' | 'email' | 'phone'>('none');
  const [accessEmailsText, setAccessEmailsText] = useState('');
  const [accessPhonesText, setAccessPhonesText] = useState('');
  const [accessSaving, setAccessSaving] = useState(false);
  // Goi y Email/SDT cho picker ben duoi (xem AccessAllowListPicker) - lay tu
  // CHINH quote nay (khach hang/nguoi lien he/Sale/Presale phu trach) nen chi
  // fetch duoc SAU KHI quote da ton tai (co quote.id) - rong cho quote moi
  // chua luu, khong chan Sale nhap tay.
  const [accessSuggestions, setAccessSuggestions] = useState<QuoteAccessSuggestion[]>([]);
  useEffect(() => {
    if (!quote?.id) {
      setAccessSuggestions([]);
      return;
    }
    let alive = true;
    seedingQuoteRepository.getAccessSuggestions(quote.id).then(list => {
      if (alive) setAccessSuggestions(list);
    }).catch(() => {
      if (alive) setAccessSuggestions([]);
    });
    return () => {
      alive = false;
    };
  }, [quote?.id]);
  useEffect(() => {
    setEditSummary(requestSummaryText);
    setEditScope(scopeBlock?.content || '');
    setEditExpectedProducts(expectedProductsText);
    setScopeEditing(false);
    // Dong bo lai mac dinh mo/dong THEO DUNG quote vua tai (chi chay 1 lan
    // khi doi quote, khong phai moi render - xem giai thich o khai bao
    // scopeCardOpen ben tren).
    setScopeCardOpen(false);
    // BUG THAT DA GAP ("Bàn giao kỹ thuật không mặc định đóng"): QuoteCenterPage
    // KHONG unmount QuoteWorkspaceModal giua 2 lan mo bao gia khac nhau (chi
    // doi prop quoteId) - component INSTANCE dung lai nguyen, nen state cuc
    // bo handoffCardOpen tung mo o bao gia A se "ro ri" sang bao gia B ke
    // tiep neu khong tu reset khi doi quote. Reset lai o DUNG effect nay
    // (chay moi lan quote?.id doi that su).
    setHandoffCardOpen(false);
    setSummaryItemsCardOpen(false);
    const currentPaymentPlan = quote?.data.paymentPlan || draftPaymentPlan;
    setPaymentPlanCardOpen(currentPaymentPlan.length === 0 || paymentPlanPercent(currentPaymentPlan) !== 100);
    // "set mặc định sẵn chọn Giới hạn theo Số điện thoại trước" (feedback
    // 2026-09-24) - quote CHUA TUNG luu publicAccessMode (chua ai chon gi ca,
    // gia tri falsy) mac dinh hien 'phone' thay vi 'none' - Sale van doi
    // duoc sang 3 che do binh thuong qua radio ben duoi, quote DA TUNG luu
    // 'none' ro rang truoc do (that su ="Không giới hạn") KHONG bi doi lai.
    // (Cot DB luon NOT NULL - mac dinh 'phone' + backfill quote cu nam o
    // migration 149, fallback `|| 'phone'` chi con la luoi an toan.)
    setAccessMode(quote?.publicAccessMode || 'phone');
    setAccessEmailsText((quote?.publicAllowedEmails || []).join('\n'));
    // Danh sach SDT rong o che do 'phone' -> backend get_public_quote() dung
    // SDT khach hang tren bao gia (data.customerPhone) de doi chieu, hien san
    // dung so do o day de Sale thay dung so dang duoc phep xem.
    const storedPhones = (quote?.publicAllowedPhones || []).join('\n');
    const fallbackPhone = typeof quote?.data?.customerPhone === 'string' ? quote.data.customerPhone.trim() : '';
    setAccessPhonesText(storedPhones || fallbackPhone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id]);

  async function saveAccessRestriction() {
    if (!quote) return;
    const emails = accessEmailsText.split(/[\n,;]/).map(e => e.trim()).filter(Boolean);
    const phones = accessPhonesText.split(/[\n,;]/).map(p => p.trim()).filter(Boolean);
    setAccessSaving(true);
    try {
      // BUG THAT DA GAP ("tắt giới hạn nhưng vẫn yêu cầu Email"): fix o day la
      // CHI gui dung 1 `mode` duy nhat (enum) - khong con gui song song 1
      // boolean rieng nen KHONG the xay ra truong hop "tat qua duong nay
      // nhung code khac van doc co cu". Khi mode==='none', backend tu bo qua
      // moi kiem tra Email/SDT (xem get_public_quote()) - khach mo tab an
      // danh la xem duoc ngay, khong con man hinh xac minh nao ca.
      const updated = await seedingQuoteRepository.setPublicAccessRestriction(quote.id, accessMode, emails, phones);
      setQuote(updated);
      showToast(true, 'Đã lưu cấu hình giới hạn xem link.');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không lưu được cấu hình giới hạn xem link.');
    } finally {
      setAccessSaving(false);
    }
  }

  async function saveScopeSummary() {
    if (!quote) return;
    const blocks = [...(quote.data?.customBlocks || [])];
    const idx = blocks.findIndex(b => b.kind === 'scope_of_work');
    if (editScope.trim()) {
      const newBlock = { id: idx >= 0 ? blocks[idx].id : newBlockId(), kind: 'scope_of_work' as const, title: 'Mô tả scope / yêu cầu cần estimate', content: editScope.trim() };
      if (idx >= 0) blocks[idx] = newBlock;
      else blocks.push(newBlock);
    } else if (idx >= 0) {
      blocks.splice(idx, 1);
    }
    await persistQuote({
      data: { ...quote.data, customBlocks: blocks, requestSummary: editSummary.trim() || undefined, expectedProducts: editExpectedProducts.trim() || undefined },
    }, { silent: true });
    setScopeEditing(false);
  }

  const agentsById = useMemo(() => new Map(agents.map(agent => [agent.id, agent.name])), [agents]);
  function nameFor(id?: string | null): string {
    if (!id) return 'Chưa gán';
    if (id === user?.id && user?.name) return repairUtf8Mojibake(user.name);
    const roleUser = businessRoleUsersById.get(id);
    if (roleUser) return ownerOptionLabel(roleUser);
    const agentName = agentsById.get(id);
    return agentName ? repairUtf8Mojibake(agentName) : 'Không rõ';
  }

  async function load(id: string, opts?: { silent?: boolean }) {
    // "silent" - dung cho reload() sau 1 thao tac nho (gan nguoi phu trach,
    // sua 1 field...) - KHONG duoc bat lai "loading" toan man hinh (truoc day
    // luon bat, khien ca form bi thay bang "Đang tải báo giá..." roi hien lai
    // - giat/nhay y het load lai trang, du chi doi 1 truong nho). Chi lan tai
    // DAU TIEN (mo modal) moi can man hinh loading day du.
    if (!opts?.silent) setLoading(true);
    try {
      const [q, log, hc] = await Promise.all([
        seedingQuoteRepository.getQuote(id),
        seedingQuoteRepository.getQuoteActivityLog(id).catch(() => []),
        seedingQuoteRepository.getQuoteHandoffChecklist(id).catch(() => null),
      ]);
      setQuote(q);
      setActivity(log);
      setChecklist(hc);
      setChecklistDraft(hc || emptyChecklist());
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không tải được báo giá.');
      onClose();
    } finally {
      setLoading(false);
    }
  }

  // Chi can kiem tra "da co draft moi hon" khi quote dang xem la approved
  // (chi luc nay nut "Tao phien ban moi" moi enable) - khong goi cho draft/
  // request/technical/pricing/review (chua the tao version moi tu do).
  useEffect(() => {
    let cancelled = false;
    if (!quote || quote.status !== "approved") {
      setExistingDraftVersion(null);
      return;
    }
    seedingQuoteRepository.getQuoteVersions(quote.id).then(versions => {
      if (cancelled) return;
      const draft = versions.find(v => v.status === "draft" && (v.versionNumber || 1) > (quote.versionNumber || 1)) || null;
      setExistingDraftVersion(draft);
    }).catch(() => {
      if (!cancelled) setExistingDraftVersion(null);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quote?.id, quote?.status, quote?.versionNumber]);

  useEffect(() => {
    if (quoteId) {
      void load(quoteId);
    } else {
      setQuote(null);
      setActivity([]);
      setChecklist(null);
      setChecklistDraft(emptyChecklist());
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteId]);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  // Danh sach Khach hang (ho so crm_customers that, KHAC voi Deal/Co hoi) -
  // chi can khi mo o che do tao moi. page_size lon vi list nay chi dung de
  // loc nhanh trong 1 dropdown local (giong cach `deals` cua ca trang da
  // load full roi loc client-side), khong phan trang server.
  useEffect(() => {
    if (quoteId) return;
    let alive = true;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (API_KEY) headers['X-API-Key'] = API_KEY;
    fetch(`${API_BASE_URL}/api/all-platform/crm/customers?page=1&page_size=200`, { credentials: 'include', headers })
      .then(async res => {
        const body = await res.json();
        if (!res.ok || body.success === false) throw new Error(body.message || 'load failed');
        return body.data as {
          items?: Array<{
            id: string;
            customer_name?: string;
            company_name?: string;
            short_name?: string | null;
            customer_code?: string | null;
            phone?: string;
            email?: string;
            address?: string;
            tax_code?: string;
          }>;
        };
      })
      .then(data => {
        if (!alive) return;
        setCustomers(
          (data.items || []).map(row => ({
            id: row.id,
            label: `${row.customer_name || 'Khách hàng chưa tên'}${row.company_name ? ' · ' + row.company_name : ''}`,
            name: row.customer_name,
            companyName: row.company_name,
            shortName: row.short_name || null,
            customerCode: row.customer_code || null,
            phone: row.phone,
            email: row.email,
            address: row.address,
            taxCode: row.tax_code,
          }))
        );
      })
      .catch(() => {
        if (alive) setCustomers([]);
      });
    return () => {
      alive = false;
    };
  }, [quoteId]);

  // "deal"/effectiveCustomerIdForProjects va useEffect ngay duoi day PHAI
  // dung TRUOC bat ky early return nao (vd "if (loading) return" ben duoi) -
  // Rules of Hooks: 1 useEffect nam SAU 1 return co dieu kien se bi SKIP tren
  // nhung render co dieu kien do dung (vd loading=true giua luc load(id) sau
  // khi tao bao gia), gay loi that "change in the order of Hooks" (bug that
  // da xay ra khi bam Luu nhap/Gui yeu cau xu ly trong che do tao moi).
  const deal = quote?.dealId ? effectiveDealsById.get(quote.dealId) : draftDealId ? effectiveDealsById.get(draftDealId) : undefined;

  function selectDraftCustomer(value: string) {
    setDraftCustomerId(value);
    if (value) clearRequiredError('customer');
    // Doi khach hang -> co hoi da chon (neu co) co the khong con thuoc
    // khach hang moi - bo chon de tranh luu sai lech.
    if (draftDealId && effectiveDealsById.get(draftDealId)?.customerId !== value) setDraftDealId('');
    // Du an cung thuoc DUNG 1 khach hang - doi khach hang thi bo chon Du an cu.
    setDraftProjectId('');
  }

  async function handleCustomerCreated(customerId: string) {
    setCustomerDrawerOpen(false);
    selectDraftCustomer(customerId);
    try {
      const nextCustomers = await loadQuoteCustomerOptions();
      if (nextCustomers.some(customer => customer.id === customerId)) {
        setCustomers(nextCustomers);
        return;
      }
      const createdCustomer = await loadQuoteCustomerOption(customerId);
      if (createdCustomer) setCustomers(prev => [createdCustomer, ...prev.filter(customer => customer.id !== customerId)]);
    } catch {
      // Khong chan flow tao bao gia: customer vua tao van duoc gan vao draft,
      // list dropdown se nap lai o lan mo sau neu fetch tam thoi loi.
    }
  }

  // Goi y + tu dien email/SDT khach hang cua chinh quote nay (cung nguon voi
  // autofill customerEmail/customerPhone luc tao quote o tren - uu tien ho so
  // Khach hang that, fallback ve Co hoi) - dung de goi y khi Sale bat 1 trong
  // 2 che do gioi han o card "Thông tin phát hành" ma chua nhap gi ca, KHONG
  // tu dong ghi de neu da co du lieu nguoi dung tung nhap.
  const suggestedCustomerEmail = useMemo(() => {
    const customerId = deal?.customerId || draftCustomerId;
    const customerRecord = customerId ? customers.find(c => c.id === customerId) : undefined;
    return customerRecord?.email || deal?.email || '';
  }, [deal, draftCustomerId, customers]);
  const suggestedCustomerPhone = useMemo(() => {
    const customerId = deal?.customerId || draftCustomerId;
    const customerRecord = customerId ? customers.find(c => c.id === customerId) : undefined;
    return customerRecord?.phone || deal?.phone || '';
  }, [deal, draftCustomerId, customers]);

  function setAccessModeAndSuggest(mode: 'none' | 'email' | 'phone') {
    setAccessMode(mode);
    if (mode === 'email' && !accessEmailsText.trim() && suggestedCustomerEmail) {
      setAccessEmailsText(suggestedCustomerEmail);
    } else if (mode === 'phone' && !accessPhonesText.trim() && suggestedCustomerPhone) {
      setAccessPhonesText(suggestedCustomerPhone);
    }
  }

  // Du an cascade THEO KHACH HANG that (Khach hang -> Du an -> Co hoi) - chua
  // biet khach hang (create-mode chua chon, hoac quote da ton tai khong gan
  // Co hoi nao) thi Project luon rong ([]) - disable dropdown, KHONG goi API
  // vo ich.
  const effectiveCustomerIdForProjects = quote ? deal?.customerId : draftCustomerId;
  useEffect(() => {
    if (!effectiveCustomerIdForProjects) {
      setProjects([]);
      return;
    }
    let cancelled = false;
    setProjects(null);
    projectsService.list(effectiveCustomerIdForProjects).then(res => {
      if (!cancelled) setProjects(res.success ? (res.data || []) : []);
    }).catch(() => { if (!cancelled) setProjects([]); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveCustomerIdForProjects]);

  const status = quote ? quoteDisplayStatus(quote, deal) : { key: 'draft' as const, label: 'Yêu cầu mới', className: 'qc-badge-amber' };
  const canEdit = quote ? canWriteDeal(user, deal) || canApproveQuote(user) : true;
  const canApprove = canApproveQuote(user);
  // Admin/leader (dung cho cac cho KHONG lien quan quy tac phe duyet, vd
  // NoStaffConfigured Presale/Sale ben duoi - tach rieng khoi
  // canManageApprovalRules de doi rieng gia tri kia khong lam sai cho nay).
  const isAdminOrLeader = user?.role === 'admin' || user?.role === 'leader';
  // Mirror can_manage_quote_approval_rules() o backend (SUA LAI: chi Admin,
  // khong con Leader) - CHI dung de hien goi y trong card "Quy tắc phê
  // duyệt", sua that da chuyen het sang trang "Cài đặt báo giá" rieng.
  const canManageApprovalRules = user?.role === 'admin';
  const opportunityDisplayName = deal ? [deal.customerName, deal.companyName].filter(Boolean).join(' · ') : '';
  const opportunityName = deal ? getServicePackageText(deal.servicePackage) || getPackageText(deal.package) : '';
  const stage = quote?.processingStage || 'request';
  const isDraft = quote ? quote.status === 'draft' : true;
  const isCancelled = quote ? status.key === 'lost' : false;
  // "Bản tóm tắt báo giá" (feedback 2026-09-25, PDF muc 7): bao gia da duyet
  // xong (!isDraft) VA co hop dong duoc gan quote_id = quote nay (chon o
  // form "Ghi nhận hợp đồng có sẵn", xem RegisterExternalContractModal.tsx)
  // thi hien them thong tin hop dong ngay tai day.
  const [linkedContracts, setLinkedContracts] = useState<Contract[]>([]);
  // Xem hop dong da gan voi bao gia ngay trong 1 modal (feedback 2026-09-25,
  // "giống phần xem bản khách hàng") - khong dieu huong sang trang khac.
  const [contractPreviewId, setContractPreviewId] = useState<string | null>(null);
  useEffect(() => {
    if (!quote?.id || isDraft) {
      setLinkedContracts([]);
      return;
    }
    let alive = true;
    seedingContractRepository.getContracts({ quoteId: quote.id })
      .then(list => { if (alive) setLinkedContracts(list); })
      .catch(() => { if (alive) setLinkedContracts([]); });
    return () => { alive = false; };
  }, [quote?.id, isDraft]);
  const hasCostData = Boolean(quote?.hasCostData);
  // Bang hang muc THONG NHAT (Section 4) - 1 bang duy nhat, KHONG con toggle
  // 2 giao dien roi (Thong tin ky thuat / Gia ban) khien Sale khong doi chieu
  // duoc gia von + markup CUNG dong. Cot Gia von luon hien thi tren CUNG dong
  // voi cot Markup/Gia khach; editable/read-only tach theo QUYEN THAT (mirror
  // backend can_edit_technical_quote/can_edit_quote_pricing), KHONG theo tab
  // nguoi dung tu bam. Backend van la lop chan that qua
  // _check_item_field_level_permission - day chi la UX.
  // stage 'review' = dang cho Admin duyet/tra ve - KHONG ai (ke ca Presale/
  // Sale) duoc sua hang muc nua, chi Admin xem READ-ONLY + quyet dinh duyet/
  // tra ve (dung yeu cau "Review/Admin: hien thi Cost+Pricing+Profitability
  // dang read-only"). Sau 'review' (approved) da tu khoa qua isDraft roi.
  const isLockedForReview = stage === 'review';
  // Khoa theo BUOC (moi, SUA LAI lan 2: bo han ngoai le Admin/Leader - khoa
  // that cho TAT CA, khong con bypass): Buoc 1 (request) chi dien Hang
  // muc+SL, CHUA duoc dien Gia von (tu Buoc 2 - technical - tro di moi
  // duoc); Markup/Gia khach CHI dien duoc dung o Buoc 3 (pricing). Backend
  // enforce lai y het qua _check_item_field_level_permission - day chi la
  // UX, khong phai lop chan that.
  // Che do TAO MOI (!quote) gio la man hinh GOP Buoc 1+2 - Gia von phai dien
  // duoc ngay tai day (khong con man "Thong tin ky thuat" rieng nua), du
  // `stage` fallback ve 'request' khi chua co quote that. Quote CU da ton
  // tai nhung con ket o 'request' (truoc khi co thay doi nay) van GIU khoa
  // cho toi khi tu chuyen qua nut "Gửi yêu cầu xử lý" (duong lui cu, xem
  // footer) - tranh mo khoa nham cho du lieu cu chua qua luong moi.
  // Bao gia VERSION MOI (V2, V3...) la BAN SAO cua 1 bao gia DA DUYET - da co
  // san Gia von/Markup/Gia khach day du tu ban nguon ngay luc tao (khong phai
  // rong nhu bao gia tao moi tu dau) - yeu cau nguoi dung xac nhan ro (khong
  // doan): cho sua gia NGAY o Buoc 1 khi tao V2, KHONG bat di lai tu dau
  // luong "Bàn giao kỹ thuật -> Hoàn thiện giá bán" nhu bao gia tao moi hoan
  // toan. Chi ap dung cho quote CO version_number > 1 (that su la 1 phien
  // ban tiep theo trong chuoi) - quote V1/tao moi van giu dung khoa theo
  // stage nhu cu, tranh sua gia non khi chua qua xac nhan ky thuat.
  const isVersionedQuote = (quote?.versionNumber || 1) > 1;
  const costStageOk = true;
  // Admin "Yêu cầu chỉnh sửa" tra bao gia ve Buoc 1/2: phai sua duoc nhu binh thuong (khong khoa) - mo khoa
  // giong Version moi (V2+), backend mirror cung dieu kien o _check_item_field_level_permission.
  const isReturnedForChanges = Boolean(quote?.requestedChangesAt) && (stage === 'technical' || stage === 'pricing');
  const pricingStageOk = stage === 'pricing' || isVersionedQuote || isReturnedForChanges;
  const canEditCostCells = canEdit && isDraft && !isLockedForReview && canEditQuoteCost(user, quote) && costStageOk;
  const canEditPricingCells = canEdit && isDraft && !isLockedForReview && canEditQuotePricingFields(user, quote) && pricingStageOk;
  // "chưa cho chỉnh giảm ở bước 2" (2026-10-13) - rieng cot "Giảm giá (%)" MO
  // KHOA tu Buoc 2 (khong cho pricingStageOk), KHAC voi Giá khách/Markup/VAT
  // (van khoa den dung Buoc 3 nhu truoc) - van giu nguyen dieu kien quyen +
  // trang thai ban nhap (canEdit/isDraft/isLockedForReview/canEditQuotePricingFields),
  // backend KHONG stage-gate truong nay (chi gate theo quyen, xem
  // _check_item_field_level_permission/_PRICING_ITEM_FIELD_PAIRS) nen mo o FE
  // la an toan, khong can doi gi o backend.
  const canEditDiscountCell = canEdit && isDraft && !isLockedForReview && canEditQuotePricingFields(user, quote);
  // "Loai bao gia" (yeu cau rieng, sua lai 2026-09-24): truoc day chi khoa o
  // stage 'review' nen Presale VAN sua duoc luc con o Buoc 1 (bug nguoi dung
  // phat hien qua screenshot thuc te) - day la phan loai thuong mai giong
  // Don vi phat hanh/Du an ("Presale không làm phần thương mại"), doi sang
  // dung chung pricingStageOk voi cac field thuong mai khac, chi Sale sua
  // duoc tu Buoc 2 tro di.
  const canEditQuoteType = canEdit && !isLockedForReview && pricingStageOk;
  // "Presale không làm phần thương mại" (feedback 2026-09-24) - cac khoi
  // thuong mai (Dự án/Kế hoạch thanh toán...) chi hien tu Buoc 2 (pricing)
  // tro di, AN het khoi Presale luc con o Buoc 1 (request/technical) hoac
  // dang tao yeu cau (!quote). isVersionedQuote van cho hien (giong
  // pricingStageOk) vi tao V2+ la Sale lam lai tu dau, khong qua lai Buoc 1.
  const beyondStep1 = Boolean(quote) && (stage !== 'request' && stage !== 'technical' || isVersionedQuote || isReturnedForChanges);
  // BUG THAT DA GAP: zonePickerItems truoc day khai bao O TREN (gan
  // catalogPickerItems, ~dong 1248) - nhung lai doc canEditCostCells (khai
  // bao O DUOI, dong nay) ngay trong THAN useMemo, chay NGAY LUC RENDER nen
  // bi crash "Cannot access 'canEditCostCells' before initialization" (Runtime
  // ReferenceError, phat hien khi mo tab "Bảng giá VPS Zone" trong Catalog
  // Picker). Chuyen useMemo nay xuong DAY, SAU khi canEditCostCells da khoi
  // tao xong, va them canEditCostCells vao dependency array (truoc day thieu,
  // se khong re-tinh khi quyen thay doi).
  const zonePickerItems: CatalogPickerListItem[] = useMemo(
    () =>
      (priceBookItems || []).map(item => {
        const preview = previewPriceBookItem({
          costMode: item.costMode,
          unitPriceUsd: item.unitPriceUsd,
          exchangeRate: item.exchangeRate,
          unitPriceVndDirect: item.unitPriceVndDirect,
          importDutyPercent: item.importDutyPercent,
          vatInPercent: item.vatInPercent,
          vatEuPercent: item.vatEuPercent,
          defaultQuantity: item.defaultQuantity,
          defaultRatePercent: item.defaultRatePercent,
          referencePrice: item.referencePrice,
        });
        return {
          id: item.id,
          sku: item.sku,
          name: item.name,
          description: item.description,
          groupName: item.sourceSheet?.startsWith('1.') ? 'Mục I' : item.sourceSheet?.startsWith('2.') ? 'Mục II' : undefined,
          unit: item.unit,
          vatRate: item.vatEuPercent,
          // Bang gia VPS Zone da co san gia von/Rate THAT (khac danh muc noi
          // bo truoc day khong co khai niem cost) - hien luon trong Picker
          // giong het danh muc noi bo, van gate theo canEditCostCells
          // (undefined = an han neu khong du quyen, dung PATTERN da dung o
          // priceBookItemToQuoteItem()).
          costPriceVnd: canEditCostCells ? preview.costUnit ?? null : undefined,
          markupPercent: canEditCostCells ? item.defaultRatePercent ?? null : undefined,
          customerPriceVnd: preview.unitPrice || 0,
          // Lop XEM QUY DOI USD (tham khao) - da tinh THAT o backend bang
          // Decimal (attach_usd_conversion(), price_book_service.py), chi
          // truyen qua day, KHONG tu tinh lai o FE. costPriceUsd gate giong
          // costPriceVnd; customerPriceUsd/exchangeRate KHONG gate (backend
          // da tu strip exchangeRate rieng cho nguoi khong du quyen xem gia
          // von, customerPriceUsd van tinh dung du co bi strip exchangeRate
          // hay khong).
          costPriceUsd: canEditCostCells ? item.costUsd ?? null : undefined,
          customerPriceUsd: item.customerPriceUsd ?? null,
          exchangeRate: item.exchangeRate ?? null,
          alreadyAdded: existingZoneKeys.has(item.id),
        };
      }),
    [priceBookItems, existingZoneKeys, canEditCostCells]
  );
  // "Chưa có/Chưa tính" (khong du du lieu) khac "Không có quyền xem" (bi
  // chan boi apply_quote_field_permissions o backend) - quote moi (chua co
  // quote.id, dang tao) mac dinh coi la duoc xem/sua (draft cua chinh minh).
  const costViewAllowed = quote ? quote.costViewAllowed !== false : true;
  const pricingViewAllowed = quote ? quote.pricingViewAllowed !== false : true;
  const profitabilityViewAllowed = quote ? quote.profitabilityViewAllowed !== false : true;
  // Tinh nang "Chu ky" (migration 189) - cot chi hien KHI CO it nhat 1 hang
  // muc hien tai ho tro ca 2 gia (duoc danh dau boi catalogMonthlyPriceVnd +
  // catalogAnnualCommitMonthlyPriceVnd deu khac null luc them tu danh muc) -
  // ap dung cho MOI nhom san pham, khong rieng VPS/Markee Chat nao. Xoa het
  // hang muc co 2 gia thi cot tu an, dung yeu cau "cột tự ẩn".
  const hasAnyBillingCycleItem = itemsDraft.some(
    it => it.catalogMonthlyPriceVnd != null && it.catalogAnnualCommitMonthlyPriceVnd != null
  );

  // Sau khi chon Co hoi CRM (che do tao moi), tu dien cac field nghiep vu tu
  // CHINH Deal that (khong bia noi dung) - CHI dien field dang TRONG, hoi xac
  // nhan truoc khi ghi de field da co du lieu nguoi dung tu nhap. Deal khong
  // co du lieu cho field nao thi bao ro that (khong de trang im lang khien
  // tuong nut khong hoat dong - dung phan hoi UI da xac nhan can sua).
  function handleSelectDeal(dealId: string) {
    if (dealId === CREATE_NEW_DEAL_OPTION) {
      setDealModalOpen(true);
      return;
    }
    setDraftDealId(dealId);
    if (dealId) clearRequiredError('deal');
    const selected = dealId ? effectiveDealsById.get(dealId) : undefined;
    // Co hoi da co san Du an -> tu chon dung Du an do (dung yeu cau "Chon
    // Opportunity co project_id: tu chon dung Project").
    if (selected?.projectId) setDraftProjectId(selected.projectId);
    if (!selected) return;

    const needSummary = selected.note?.trim() || selected.nextStep?.trim() || '';
    const needProducts = getServicePackageText(selected.servicePackage) || getPackageText(selected.package) || '';
    let filledAny = false;

    if (needSummary) {
      if (!draftSummary.trim()) {
        setDraftSummary(needSummary);
        filledAny = true;
      } else if (draftSummary.trim() !== needSummary && window.confirm('Tóm tắt nhu cầu đã có nội dung bạn tự nhập. Ghi đè bằng dữ liệu thật từ cơ hội này?')) {
        setDraftSummary(needSummary);
        filledAny = true;
      }
    }
    if (needProducts) {
      if (!draftExpectedProducts.trim()) {
        setDraftExpectedProducts(needProducts);
        filledAny = true;
      } else if (draftExpectedProducts.trim() !== needProducts && window.confirm('Sản phẩm/dịch vụ dự kiến đã có nội dung bạn tự nhập. Ghi đè bằng dữ liệu thật từ cơ hội này?')) {
        setDraftExpectedProducts(needProducts);
        filledAny = true;
      }
    }

    setAutofillMessage(filledAny ? 'Đã nạp thông tin từ cơ hội' : 'Cơ hội chưa có thông tin phạm vi/hạng mục');
    window.setTimeout(() => setAutofillMessage(''), 4000);
  }

  async function createRequest(submitFully: boolean) {
    // Gop Buoc 1 (Yeu cau bao gia) + Buoc 2 (Thong tin ky thuat) lam MOT -
    // cung 1 nguoi (thuong la Presale) dien hang muc VA gia von ngay tai day.
    // 2 nut goi ham nay: header "Lưu / Chỉnh sửa" (submitFully=false, CHI luu
    // ban nhap, giu nguyen o 'request', KHONG bat SLA) va footer "Bàn giao"
    // (submitFully=true, luu VA tu chuyen sang 'technical' ngay, bat dau SLA).
    if (!validateRequiredWorkspaceFields()) return;
    // Bam "Bàn giao" (submitFully=true) la muon chuyen sang buoc 2 ngay -
    // backend (set_quote_processing_stage) bat buoc phai co sla_due_at hop
    // le (da dat + con trong tuong lai) moi cho chuyen buoc, neu khong se
    // chan luon o day thay vi tao xong quote roi lang le "ket" o buoc 1 (bug
    // that da gap: Sale bam Bàn giao nhung khong thay gi doi, phai tu bam
    // nut du phong "Gửi yêu cầu xử lý" moi hieu ra vi sao).
    setActiveAction(submitFully ? 'handoff' : 'draftSave');
    setBusy(true);
    try {
      const legacyBlocks = [
        ...(draftScope.trim()
          ? [{ id: newBlockId(), kind: 'scope_of_work' as const, title: 'Mô tả scope / yêu cầu cần estimate', content: draftScope.trim() }]
          : []),
        // Dieu khoan thanh toan/bo sung nguoi dung da nhap TRUOC khi quote
        // that ton tai (che do tao moi) - gop vao cung luc tao, khong bat
        // nguoi dung phai lam lai sau khi luu.
        {
          id: newBlockId(),
          kind: 'payment_terms' as const,
          title: 'Điều khoản thanh toán',
          content: `Thanh toán trong ${draftPaymentTermsDays} ngày kể từ ngày duyệt báo giá.`,
        },
        ...draftExtraTerms.map(t => ({ id: t.id, kind: 'custom_field' as const, title: t.title, content: t.content })),
      ];
      const customBlocks = [...legacyBlocks.filter(block => !draftCustomBlocks.some(b => b.kind !== 'custom_field' && b.kind === block.kind)), ...draftCustomBlocks].filter(b => b.content.trim());
      const createData: QuoteData = {
        quoteTitle: draftTitle.trim() || 'Yêu cầu hỗ trợ báo giá',
        customBlocks,
        paymentPlan: draftPaymentPlan,
        ...(draftOverallDiscountAmount != null ? { overallDiscountAmount: draftOverallDiscountAmount } : {}),
        ...(draftVisibleColumns ? { visibleColumns: draftVisibleColumns } : {}),
        ...(draftVisibleSummaryFields ? { visibleSummaryFields: draftVisibleSummaryFields } : {}),
        ...(draftVisibleCustomerFields ? { visibleCustomerFields: draftVisibleCustomerFields } : {}),
        ...(draftHiddenDocumentSections ? { hiddenDocumentSections: draftHiddenDocumentSections } : {}),
      ...(draftRecipientFields.sellerContactNameOverride ? { sellerContactNameOverride: draftRecipientFields.sellerContactNameOverride } : {}),
      ...(draftRecipientFields.sellerPhone ? { sellerPhone: draftRecipientFields.sellerPhone } : {}),
      ...(draftRecipientFields.sellerEmail ? { sellerEmail: draftRecipientFields.sellerEmail } : {}),
        ...(draftPrintLayoutPrefs ? { printLayoutPrefs: draftPrintLayoutPrefs } : {}),
        // Snapshot wizard "Import Báo Giá Excel" (CHI khi tao tu wizard do) -
        // noi bo rieng (sheet IN/TONG HOP/EU), 3 tab chi tiet bao gia doc lai
        // field nay (QuoteDetailPage) - KHONG bao gio doc o QuoteDocumentRenderer
        // (ban khach/public/PDF).
        ...(initialImportSnapshot ? { excelImport: initialImportSnapshot } : {}),
        // Field noi bo rieng cho luong "Yeu cau ho tro bao gia" - KHONG phai
        // customBlocks (customBlocks la du lieu hien cho khach qua public
        // link/PDF) - luu truc tiep vao `data` (JSONB schema-less, khong can
        // migration) de khong bao gio lo ra ban khach hang.
        requestSummary: draftSummary.trim() || undefined,
        expectedProducts: draftExpectedProducts.trim() || undefined,
        internalRequestNote: draftInternalNote.trim() || undefined,
        // BUG that da fix: khoi "THONG TIN KHACH HANG" tren ban khach truoc
        // day luon rong ([Kinh gui]/[Khach hang]...) du da chon dung Khach
        // hang/Co hoi o tren, vi day la field text tu do rieng cua tung
        // quote (data.customerRecipient...), KHONG tu dong lay tu ho so CRM
        // - copy san tu `deal`/Khach hang da chon luc tao, Sale van sua lai
        // duoc binh thuong neu can khac di.
        // BUG THAT DA GAP LAN 2 ("autofill thi bien mat"): `deal` (Co hoi,
        // bang customer_leads) chi la ban ghi pipeline, cot phone/email/
        // tax_code cua no THUONG XUYEN de trong (Sale khong nhap lai) - chi
        // co address la hay duoc dien. Ho so Khach hang that (crm_customers,
        // tim qua `customers` da fetch o tren) moi la noi luu day du SDT/
        // Email/MST/Dia chi that su - uu tien ho so Khach hang lam nguon
        // chinh, CHI fallback ve field cua deal khi Khach hang khong co du
        // lieu (vd deal.address con nhap tay rieng khac dia chi ho so).
        ...(() => {
          const customerId = deal?.customerId || draftCustomerId;
          const customerRecord = customerId ? customers.find(c => c.id === customerId) : undefined;
          if (!deal && !customerRecord) return {};
          // (Redesign Buoc 1) "Kính gửi"/SĐT/Email UU TIEN snapshot tu Contact
          // THAT da chon o dropdown "Người liên hệ" (draftRecipientFields, tu
          // dong dien theo Contact hoac sua tay qua popover "Chỉnh thông tin
          // hiển thị") - CHI fallback ve ten Khach hang/Deal khi chua co
          // Contact nao duoc chon (vd khach hang chua co Contact nao trong
          // CRM) - KHONG con luon uu tien ten ho so Khach hang nhu truoc day
          // (bug that da gap, xem quoteDraftFromForm.ts).
          const displayName = draftRecipientFields.customerRecipient.trim() || customerRecord?.name || deal?.customerName;
          return {
            customerRecipient: displayName || undefined,
            customerCompanyName: customerRecord?.companyName || deal?.companyName || undefined,
            customerContactName: draftRecipientFields.customerContactName.trim() || displayName || undefined,
            customerAddress: customerRecord?.address || deal?.address || undefined,
            customerPhone: draftRecipientFields.customerPhone.trim() || customerRecord?.phone || deal?.phone || undefined,
            customerEmail: draftRecipientFields.customerEmail.trim() || customerRecord?.email || deal?.email || undefined,
            customerTaxCode: customerRecord?.taxCode || deal?.taxCode || undefined,
            // Snapshot id Contact THAT (crm_contacts.id) da chon luc tao bao
            // gia nay - CHI de tham chieu/debug, KHONG dung de doc lai song
            // (mirror dung pattern quoteDraftFromForm.ts).
            customerContactId: draftContactId || undefined,
          };
        })(),
      };
      // "Đơn vị phát hành" (redesign Buoc 1) - snapshot THONG TIN cong ty ban
      // (sellerCompanyName/...) + Dieu khoan thanh toan mac dinh cua don vi do
      // (chi ap dung neu block 'payment_terms' con RONG - applyIssuerPaymentTermsSnapshot
      // tu tra ve som neu legacyBlocks o tren da dien san noi dung) - dung
      // LAI 2 helper co san (types.ts), KHONG viet lai logic snapshot rieng.
      // Bug thuc te (2026-10-10, nghi van race condition): `issuerCompanies` fetch 1 lan
      // luc mount (useEffect []) - neu Sale tao bao gia ngay khi vua mo form (truoc khi
      // fetch xong), effectiveIssuerCompany tinh tu state con rong -> mat snapshot (dac
      // biet logo, text field khac co the da duoc dien san tu defaultValue cua MAU nen
      // "nhin van dung"). Fetch lai THAT TUOI o day thay vi tin tuong closure co the cu.
      const freshIssuerCompanies = await seedingQuoteRepository.getIssuerCompanies().catch(() => issuerCompanies);
      const freshEffectiveIssuerCompany =
        freshIssuerCompanies.find(company => company.id === effectiveIssuerCompanyId) || effectiveIssuerCompany;
      if (freshEffectiveIssuerCompany) {
        applyIssuerCompanySnapshot(createData, freshEffectiveIssuerCompany);
        applyIssuerPaymentTermsSnapshot(createData, freshEffectiveIssuerCompany, freshIssuerCompanies);
      }
      const created = await seedingQuoteRepository.createQuote({
        dealId: draftDealId,
        // Da validate o tren (!draftFormId && !defaultFormId -> return som) -
        // toi day chac chan co 1 trong 2 gia tri, an toan non-null assert.
        quoteFormId: (draftFormId || defaultFormId)!,
        // BUG THAT DA GAP: truoc day KHONG gui issuer_company_id luc tao quote
        // (backend create_quote() luu thang payload.get("issuer_company_id"),
        // KHONG tu suy tu mau bao gia) - moi bao gia tao qua Workspace nay bi
        // issuer_company_id=NULL vinh vien, ban PDF/khach mat het thong tin
        // cong ty phat hanh (sellerCompanyName...) du da "chon" o dropdown moi.
        issuerCompanyId: effectiveIssuerCompanyId || undefined,
        projectId: draftProjectId || null,
        slaDueAt: datetimeLocalValueToIso(draftSlaDueAt),
        quoteTypeCodes: draftQuoteTypeCodes,
        data: { ...createData, currency: workspaceCurrency },
        // Tien te cap quote + ty gia DONG BANG luc tao (USD) - VND khong gui ty gia.
        currency: workspaceCurrency,
        exchangeRate: workspaceCurrency === 'USD' ? workspaceExchangeRate : null,
        // "Gia da gom VAT" (migration 204) - chi gui khi khac mac dinh 'exclusive'.
        ...(draftPriceMode === 'inclusive' ? { priceMode: draftPriceMode } : {}),
        // Hang muc da nhap truoc khi quote that ton tai (che do tao moi) -
        // gui luon cung luc tao, KHONG bat nguoi dung phai luu roi moi duoc
        // nhap hang muc (yeu cau da xac nhan).
        items: buildItemsPayload(itemsDraft),
      });
      createdQuoteIdRef.current = created.id;
      if (draftOverallDiscountPercent != null && draftOverallDiscountPercent > 0) {
        await seedingQuoteRepository.updateQuote(created.id, {
          overallDiscountPercent: draftOverallDiscountPercent,
          ...(draftOverallDiscountAmount != null ? { data: { ...created.data, overallDiscountAmount: draftOverallDiscountAmount } } : {}),
        }).catch(() => undefined);
      }
      // Hai vai tro nay la bat buoc tren form. Khong fallback ngam ve nguoi
      // dang dang nhap, vi nhu vay du lieu luu khac voi lua chon hien tren UI.
      const resolvedTechnicalOwnerId = draftTechnicalOwnerId;
      const resolvedQuoteOwnerId = draftQuoteOwnerId;
      if (resolvedTechnicalOwnerId || resolvedQuoteOwnerId) {
        await seedingQuoteRepository.assignQuoteOwners(created.id, {
          technicalOwnerId: resolvedTechnicalOwnerId || undefined,
          quoteOwnerId: resolvedQuoteOwnerId || undefined,
        });
      }
      // submitFully=true (nut "Bàn giao"): tu dong chuyen processing_stage tu
      // 'request' -> 'technical' ngay sau khi tao - day chinh la moc SLA bat
      // dau tinh (sla_started_at chi set o lan dau request->technical, xem
      // set_quote_processing_stage). SLA da duoc validate hop le O TREN
      // (truoc khi tao quote) khi submitFully=true, nen toi day chac chan
      // chuyen buoc duoc - khong con nhanh "im lang bo qua" nua. submitFully
      // =false (nut header "Lưu / Chỉnh sửa"): CHI luu ban nhap, KHONG chuyen
      // buoc - giu nguyen o 'request' de Sale con sua thoai mai.
      let advancedToTechnical = false;
      if (submitFully) {
        try {
          await seedingQuoteRepository.setQuoteProcessingStage(created.id, 'technical');
          advancedToTechnical = true;
        } catch (stageErr) {
          window.alert(
            (stageErr instanceof Error ? stageErr.message : 'Không chuyển được sang bước Thông tin kỹ thuật.') +
              ' Báo giá đã được lưu — bạn có thể tự bấm "Bàn giao" trong workspace sau khi sửa.'
          );
        }
      }
      await onChanged();
      // Sale co the da tick san checklist ban giao (Scope/Cost/Timeline/
      // Assumption) NGAY tu luc con o Buoc 1, TRUOC khi quote tu tao xong -
      // luu lai truoc khi load() ben duoi lam mat (load() luon nap checklist
      // THAT tu server, luc nay chi la record rong vua tao, se de mat trang
      // tick cuc bo neu khong luu lai truoc).
      const pendingChecklist = checklistDraft;
      const hasChecklistInput = Boolean(
        pendingChecklist.scopeConfirmed || pendingChecklist.costConfirmed ||
        pendingChecklist.timelineConfirmed || pendingChecklist.assumptionConfirmed ||
        pendingChecklist.scopeNote?.trim() || pendingChecklist.costNote?.trim() ||
        pendingChecklist.timelineNote?.trim() || pendingChecklist.assumptionNote?.trim() ||
        pendingChecklist.handoffNote?.trim()
      );
      // silent:true - tranh giat/nhay y het reload() (xem comment o load()) -
      // vua tao xong quote, form dang hien day du du lieu, khong can che het
      // bang man hinh "Đang tải báo giá..." roi hien lai.
      await load(created.id, { silent: true });
      if (hasChecklistInput) {
        try {
          const saved = await seedingQuoteRepository.saveQuoteHandoffChecklist(created.id, {
            scopeConfirmed: pendingChecklist.scopeConfirmed,
            scopeNote: pendingChecklist.scopeNote,
            costConfirmed: pendingChecklist.costConfirmed,
            costNote: pendingChecklist.costNote,
            timelineConfirmed: pendingChecklist.timelineConfirmed,
            timelineNote: pendingChecklist.timelineNote,
            assumptionConfirmed: pendingChecklist.assumptionConfirmed,
            assumptionNote: pendingChecklist.assumptionNote,
            handoffNote: pendingChecklist.handoffNote,
          });
          setChecklist(saved);
          setChecklistDraft(saved);
        } catch {
          // Khong critical - Sale van tu tick lai binh thuong o Buoc 2/3 duoc.
        }
      }
      // Bam "Bàn giao" tuc la Presale coi nhu DA XONG ca hang muc lan gia
      // von NGAY tai buoc gop (bubble "Yêu cầu & Kỹ thuật") - neu moi thu da
      // du dieu kien (dung DUNG dieu kien RPC quote_set_processing_stage:
      // co hang muc, SL>0, da nhap gia von hoac tick "khong ap dung") thi chuyen
      // luon tiep sang 'pricing' TRONG CUNG 1 lan bam - tranh nguoi dung
      // tuong "bam bàn giao xong roi" ma van con ket o bubble buoc 1 (bug
      // that da gap: du da chuyen 'technical' that su duoi DB, bubble van
      // hien "current" vi bubble nay gop chung request+technical). Neu con
      // thieu dieu kien nao, IM LANG dung lai o 'technical' - nut "Bàn giao
      // xử lý giá" rieng trong workspace van con do de Sale/Presale tu bam
      // tiep sau khi bo sung du.
      if (submitFully && advancedToTechnical) {
        const realDraftItems = itemsDraft.filter(item => item.rowType !== 'section');
        const stillMissingCost = realDraftItems.some(item => !item.costNotApplicable && item.costPrice == null);
        const stillMissingQty = realDraftItems.some(item => !(item.quantity > 0));
        // Ly do CU THE khien chua chuyen tiep duoc sang 'pricing' - hien ro
        // cho nguoi dung (KHONG im lang nua, bug that da gap: nguoi dung
        // khong hieu vi sao bam "Bàn giao" xong van con nut "Bàn giao xử lý
        // giá" o Buoc 1, tuong he thong bi loi).
        const blockingReasons = [
          realDraftItems.length === 0 ? 'chưa có hạng mục nào' : null,
          stillMissingQty ? 'còn hạng mục chưa nhập số lượng' : null,
          stillMissingCost ? 'còn hạng mục chưa nhập giá vốn (hoặc chưa tick "Không áp dụng")' : null,
        ].filter((reason): reason is string => Boolean(reason));
        if (blockingReasons.length === 0) {
          try {
            await seedingQuoteRepository.setQuoteProcessingStage(created.id, 'pricing');
            // BUG THAT DA GAP ("không được mặc định hoàn thành Bước 1 là luôn
            // điều hướng sang Bước 2") - dung y het logic o handoffStep1ToPricing()
            // (quote da ton tai): so sale_user_id (resolvedQuoteOwnerId) voi
            // current_user_id (user?.id) bang ID THAT, khong so ten.
            const currentUserId = user?.id || null;
            if (resolvedQuoteOwnerId && currentUserId && resolvedQuoteOwnerId === currentUserId) {
              await load(created.id, { silent: true });
            } else {
              showToast(
                true,
                resolvedQuoteOwnerId
                  ? `Đã hoàn thành Bước 1 và bàn giao cho ${nameFor(resolvedQuoteOwnerId)}.`
                  : 'Đã hoàn thành Bước 1. Báo giá đang chờ phân công Sale.'
              );
              window.setTimeout(() => {
                markClosingIntent();
                onClose();
              }, 1200);
            }
          } catch (pricingErr) {
            showToast(false, `Đã lưu, nhưng chưa chuyển được sang "Hoàn thiện giá bán": ${pricingErr instanceof Error ? pricingErr.message : 'lỗi không xác định'}. Bổ sung rồi bấm "Bàn giao" lại.`);
          }
        } else {
          showToast(false, `Đã lưu, nhưng CHƯA sang được "Hoàn thiện giá bán" vì: ${blockingReasons.join(', ')}. Bổ sung rồi bấm "Bàn giao" lại.`);
        }
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không lưu được yêu cầu hỗ trợ báo giá.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  // SUA LAI lan 2 (bo tu dong): Sale phan hoi la tu dong tao ngam ngay khi co
  // hang muc dau tien lam form GIAT/RELOAD giua luc dang go du da them dieu
  // kien "phai co noi dung" - van con dinh do khong on. Quay lai bam nut ro
  // rang ("Tạo báo giá") thay vi tu chay ngam - Sale tu quyet dinh luc nao
  // xong de bam, khong bi ngat ngang khi dang nhap lieu nua.

  async function reload() {
    if (!quote) return;
    await load(quote.id, { silent: true });
    await onChanged();
  }

  function stageState(target: QuoteProcessingStage): 'done' | 'current' | 'upcoming' | 'halted' {
    if (isCancelled) return 'halted';
    if (!isDraft) return 'done'; // da duyet/confirmed -> ca 4 buoc coi nhu da qua
    const currentIdx = STAGE_ORDER.indexOf(stage);
    const idx = STAGE_ORDER.indexOf(target);
    if (idx < currentIdx) return 'done';
    if (idx === currentIdx) return 'current';
    return 'upcoming';
  }

  // Buoc 4 dung CHUNG 1 gia tri DB 'review' (chi co 4 gia tri trong
  // processing_stage) cho ca "dang cho duyet" LAN "da duyet, san sang phat
  // hanh" - phan biet bang label hien thi (KHONG them gia tri DB moi):
  // quote.status='approved' -> "San sang phat hanh", con lai (draft o buoc
  // review) -> "Cho duyet".
  function stageLabel(target: QuoteProcessingStage): string {
    // Gio da co state THAT rieng (migration 087/089: ready_to_publish/
    // published) - khong con phai dung nhan FE gia tren cung 1 gia tri DB
    // 'review' nua, doc thang tu quote.processingStage that.
    if (target === 'review') {
      if (quote?.processingStage === 'published') return 'Đã phát hành';
      if (quote?.processingStage === 'ready_to_publish') return 'Đã duyệt · Chưa phát hành';
    }
    return STAGE_LABELS[target];
  }

  // Nhan card "Pham vi" doi theo DUNG phase - truoc day dung chung 1 label
  // cho moi phase ("Yêu cầu & phạm vi công việc"), gay sai ngu canh o
  // technical/pricing/locked (khong con la "yeu cau" nua, ma la pham vi da
  // CHOT/da BAN GIAO). KHONG giu text sai chi vi test cu key cung vao no -
  // test phai tro qua data-testid="qc-scope-card-title" (xem JSX).
  function scopeCardLabel(target: QuoteProcessingStage): string {
    if (target === 'technical') return 'Phạm vi kỹ thuật';
    if (target === 'pricing') return 'Phạm vi đã bàn giao';
    if (target === 'review' || target === 'ready_to_publish' || target === 'published') return 'Phạm vi công việc';
    return 'Yêu cầu & phạm vi công việc';
  }

  function stageOwnerName(target: QuoteProcessingStage): string {
    if (!quote) {
      if (target === 'request') return nameFor(user?.id);
      if (target === 'technical') return nameFor(draftTechnicalOwnerId);
      if (target === 'pricing') return nameFor(draftQuoteOwnerId);
      return 'Chưa duyệt';
    }
    if (target === 'request') return nameFor(quote.createdById);
    if (target === 'technical') return ownerNameFor(quote.technicalOwnerId);
    if (target === 'pricing') return ownerNameFor(quote.quoteOwnerId);
    if (quote.processingStage === 'published') return nameFor(quote.publishedById);
    return nameFor(quote.approvedById);
  }

  function stageTimeLabel(target: QuoteProcessingStage): string {
    if (!quote) return target === 'request' ? 'Đang soạn' : '';
    if (target === 'request') return relativeTime(quote.createdAt);
    if (target === 'technical') return relativeTime(checklist?.updatedAt || quote.updatedAt);
    if (target === 'pricing') return relativeTime(quote.updatedAt);
    if (!quote.approvedAt) return 'Chưa duyệt';
    if (quote.processingStage === 'published' && quote.publishedAt) return relativeTime(quote.publishedAt);
    return relativeTime(quote.approvedAt);
  }

  async function assignOwner(field: 'technicalOwnerId' | 'quoteOwnerId', value: string) {
    setBusy(true);
    try {
      await seedingQuoteRepository.assignQuoteOwners(quote!.id, { [field]: value || null });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không gán được người phụ trách.');
    } finally {
      setBusy(false);
    }
  }

  // <input type="datetime-local"> lam viec theo GIO DIA PHUONG cua trinh
  // duyet, con quote.slaDueAt la ISO UTC - PHAI tu doi 2 chieu, khong duoc
  // .slice(0,16) truc tiep (se lech dung bang so gio UTC offset cua nguoi
  // dung, vd sai 7 tieng o VN).
  function isoToDatetimeLocalValue(iso?: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function datetimeLocalValueToIso(value: string): string | null {
    if (!value) return null;
    const d = new Date(value); // parse nhu gio dia phuong (dung hanh vi cua datetime-local)
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  async function updateQuoteSlaDueAt(localValue: string) {
    const iso = datetimeLocalValueToIso(localValue);
    setBusy(true);
    try {
      await seedingQuoteRepository.updateQuote(quote!.id, { slaDueAt: iso });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không lưu được SLA.');
    } finally {
      setBusy(false);
    }
  }

  async function updateQuoteProject(projectId: string) {
    setBusy(true);
    try {
      await seedingQuoteRepository.updateQuote(quote!.id, { projectId: projectId || null });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không gán được dự án.');
    } finally {
      setBusy(false);
    }
  }

  // "Sale vẫn chọn được mẫu báo giá chứ" (feedback 2026-09-24) - doi Mau bao
  // gia THU CONG, doc lap voi auto-fill "an theo" Don vi phat hanh o
  // updateQuoteIssuerCompany() - 2 duong deu cung goi updateQuote({quoteFormId})
  // nen deu dong bo lai form_snapshot/form_schema_version o backend (xem
  // update_quote(), supabase_quote_service.py), khong bi lech schema render.
  async function updateQuoteFormId(quoteFormId: string) {
    setBusy(true);
    try {
      await seedingQuoteRepository.updateQuote(quote!.id, { quoteFormId });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không đổi được mẫu báo giá.');
    } finally {
      setBusy(false);
    }
  }

  // BUG THAT DA GAP (fix 2026-09-22): "Đơn vị phát hành" tren 1 quote DA TON
  // TAI truoc gio LUON bi khoa (dropdown disabled) - ke ca khi quote chua he
  // co issuer nao (tao TRUOC khi tinh nang nay ton tai, issuerCompanyId
  // NULL) - nguoi dung KHONG CO CACH nao gan issuer cho cac quote cu nay.
  // Mirror dung pattern updateQuoteProject() o tren (cho phep sua khi
  // `isDraft && canEdit`, xem cho goi ham nay trong JSX ben duoi). Luon ap
  // lai applyIssuerCompanySnapshot + applyIssuerPaymentTermsSnapshot moi lan
  // chon/doi issuer - AN TOAN du quote da co issuer khac tu truoc, vi
  // applyIssuerPaymentTermsSnapshot() (types.ts) CHI ghi de block
  // 'payment_terms' khi no dang RONG hoac dang la mau tu-dong-sinh boi
  // dropdown "Thanh toán X ngày" (khong phai noi dung Sale tu go that su).
  async function updateQuoteIssuerCompany(issuerCompanyId: string) {
    setBusy(true);
    try {
      const company = issuerCompanies.find(c => c.id === issuerCompanyId) || null;
      let dataOverride: Quote['data'] | undefined;
      if (company) {
        const nextData = deepClone(quote!.data) || {};
        applyIssuerCompanySnapshot(nextData, company);
        applyIssuerPaymentTermsSnapshot(nextData, company, issuerCompanies);
        dataOverride = nextData;
      }
      // "Mẫu ăn theo Đơn vị phát hành" (feedback 2026-09-24, "chọn Markee thì
      // mẫu báo giá auto fill mẫu thuộc đơn vị phát hành đó") - doi Don vi
      // phat hanh se tu dong doi luon Mau bao gia sang company.defaultQuoteFormId
      // (dung DUNG pattern CreateQuoteModal.tsx dang dung luc TAO moi, gio ap
      // dung them cho SUA 1 quote da ton tai o Buoc 2/3) - chi doi khi cong ty
      // MOI thuc su co gan san 1 mau mac dinh rieng, KHONG dung gi neu chua
      // cau hinh (giu nguyen mau dang dung).
      const nextQuoteFormId = company?.defaultQuoteFormId || undefined;
      await seedingQuoteRepository.updateQuote(quote!.id, {
        issuerCompanyId,
        ...(dataOverride ? { data: dataOverride } : {}),
        ...(nextQuoteFormId ? { quoteFormId: nextQuoteFormId } : {}),
      });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không gán được đơn vị phát hành.');
    } finally {
      setBusy(false);
    }
  }

  async function advanceStage(target: QuoteProcessingStage) {
    // Chi con dung cho 'review' (Hoan tat phan gia ban) - hop request-
    // >technical->pricing gio di qua handoffStep1ToPricing() rieng (nut
    // "Bàn giao" hop nhat Buoc 1), khong con goi ham nay voi 'technical' nua.
    setActiveAction('reviewPricing');
    setBusy(true);
    try {
      // Cac o gia/gia von khong con tu luu ngam - luu ban dang sua truoc khi chuyen buoc.
      if (workspaceDirty) await persistQuote({}, { silent: true, force: true });
      await seedingQuoteRepository.setQuoteProcessingStage(quote!.id, target);
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không chuyển được bước xử lý.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  /** Bam "Hoàn tất phần giá bán" (Buoc 2 -> Buoc 3 review) - feedback
   * 2026-09-24: Dự án bat buoc (*) phai duoc chon TRUOC khi gui duyet, chua
   * chon phai chan lai + hien thong bao ro rang (toast + field error ngay
   * tai o Dự án), khong chi am tham disable nut. */
  function handoffPricingToReview(skipZeroPriceCheck = false) {
    if (!quote) return;
    // Ten bao gia BAT BUOC (khong de mac dinh "Yêu cầu hỗ trợ báo giá") truoc khi hoan tat phan gia ban.
    if (isQuoteTitleMissing(quote.data?.quoteTitle)) {
      const errors: Record<string, string> = { quoteTitle: 'Vui lòng nhập tên báo giá trước khi hoàn tất phần giá bán.' };
      if (!quote.projectId) errors.project = 'Vui lòng chọn dự án.';
      setRequiredFieldErrors(current => ({ ...current, ...errors }));
      focusFirstRequiredError(errors);
      showToast(false, 'Cần nhập Tên báo giá (dấu * đỏ) trước khi hoàn tất phần giá bán.');
      return;
    }
    if (!quote.projectId) {
      const errors = { project: 'Vui lòng chọn dự án.' };
      setRequiredFieldErrors(current => ({ ...current, ...errors }));
      focusFirstRequiredError(errors);
      showToast(false, 'Vui lòng chọn dự án trước khi gửi duyệt.');
      return;
    }
    // Gia khach = 0 la hop le (tang kem/free) - khong chan, chi hoi xac nhan.
    if (!skipZeroPriceCheck) {
      const zeroNames = itemsDraft
        .filter(row => row.rowType !== 'section' && (row.unitPrice ?? 0) === 0)
        .map(row => (row.description || row.serviceDescription || 'Hạng mục chưa đặt tên').trim());
      if (zeroNames.length > 0) {
        setZeroPriceConfirm(zeroNames);
        return;
      }
    }
    void advanceStage('review');
  }

  async function saveChecklist() {
    if (!checklistDraft) return;
    setActiveAction('draftSave');
    setBusy(true);
    try {
      const saved = await seedingQuoteRepository.saveQuoteHandoffChecklist(quote!.id, {
        scopeConfirmed: checklistDraft.scopeConfirmed,
        scopeNote: checklistDraft.scopeNote,
        costConfirmed: checklistDraft.costConfirmed,
        costNote: checklistDraft.costNote,
        timelineConfirmed: checklistDraft.timelineConfirmed,
        timelineNote: checklistDraft.timelineNote,
        assumptionConfirmed: checklistDraft.assumptionConfirmed,
        assumptionNote: checklistDraft.assumptionNote,
        handoffNote: checklistDraft.handoffNote,
      });
      setChecklist(saved);
      setChecklistDraft(saved);
      await onChanged();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không lưu được checklist bàn giao.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  // BUG THAT DA GAP (phan anh tu nguoi dung): quote da luu (khong phai vua
  // tao) dang o Buoc 1 gop ("Yêu cầu & Kỹ thuật") nhung UI van bat bam HAI
  // nut lien tiep - "Gửi yêu cầu xử lý" (request->technical, UI KHONG doi vi
  // van con Buoc 1) roi moi hien "Bàn giao xử lý giá" (technical->pricing,
  // luc nay UI moi qua Buoc 2) - nhin nhu Buoc 1 bi lap lai 2 lan. Gop lam
  // MOT hanh dong "Bàn giao" duy nhat cho ca 2 truong hop (stage='request'
  // HOAC 'technical'): luu toan bo du lieu dang sua truoc, chuyen
  // request->technical NEU con o request (khong hien rieng buoc nay ra UI -
  // bubble 1 van gop chung ca 2), roi chuyen tiep technical->pricing luon -
  // CHI 1 lan bam la xong, giong dung hanh vi cua nut "Bàn giao" luc tao moi
  // (createRequest). That bai o buoc nao (vd thieu scope/checklist chua du)
  // thi dung lai dung do, KHONG mat du lieu, bam lai se tu bo qua buoc da
  // xong (processingStage da doc lai tu response, khong goi lai buoc thua).
  async function handoffStep1ToPricing() {
    if (busy || !quote) return;
    if (!validateRequiredWorkspaceFields(quote)) return;
    if (itemsMissingCost.length > 0) {
      window.alert(`Còn ${itemsMissingCost.length} hạng mục chưa nhập giá vốn hoặc chưa đánh dấu "Không áp dụng giá vốn". Vui lòng bổ sung trước khi bàn giao.`);
      return;
    }
    setActiveAction('handoff');
    setBusy(true);
    try {
      const savedQuote = await seedingQuoteRepository.updateQuote(quote.id, {
        data: quote.data,
        items: buildItemsPayload(itemsDraft),
      });
      setQuote(savedQuote);

      if (checklistDraft && checklistDirty) {
        const savedChecklist = await seedingQuoteRepository.saveQuoteHandoffChecklist(quote.id, {
          scopeConfirmed: checklistDraft.scopeConfirmed,
          scopeNote: checklistDraft.scopeNote,
          costConfirmed: checklistDraft.costConfirmed,
          costNote: checklistDraft.costNote,
          timelineConfirmed: checklistDraft.timelineConfirmed,
          timelineNote: checklistDraft.timelineNote,
          assumptionConfirmed: checklistDraft.assumptionConfirmed,
          assumptionNote: checklistDraft.assumptionNote,
          handoffNote: checklistDraft.handoffNote,
        });
        setChecklist(savedChecklist);
        setChecklistDraft(savedChecklist);
      }

      // Neu van con o 'request' (chua tung Gui yeu cau xu ly lan nao), tu
      // chuyen sang 'technical' TRUOC (day chinh la moc bat SLA that -
      // set_quote_processing_stage chi set sla_started_at o LAN DAU tien
      // request->technical, Admin tra ve 'technical' sau nay se KHONG bi bat
      // lai SLA lan 2 vi da co sla_started_at tu truoc). KHONG reload/doi UI
      // giua chung - bubble 1 van gop ca 2 stage nay, nguoi dung khong can
      // thay buoc trung gian.
      if (savedQuote.processingStage === 'request') {
        await seedingQuoteRepository.setQuoteProcessingStage(quote.id, 'technical');
      }
      const finalQuote = await seedingQuoteRepository.setQuoteProcessingStage(quote.id, 'pricing');
      if (finalQuote.processingStage !== 'pricing') {
        throw new Error('Chưa thể hoàn tất bàn giao. Vui lòng thử lại.');
      }

      // BUG THAT DA GAP ("không được mặc định hoàn thành Bước 1 là luôn điều
      // hướng sang Bước 2"): truoc day luon `await reload()` roi de nguyen UI
      // hien buoc moi nhat cua quote (pricing) - Presale KHONG phai Sale
      // duoc phan cong cung bi "keo theo" sang man hinh Buoc 2 (thuc chat
      // khong lam gi duoc o do vi khong co quyen sua Buoc 2). Dung DUNG
      // sale_user_id (quote.quoteOwnerId) so voi current_user_id (user?.id)
      // - so bang ID THAT, KHONG so ten/email/text role.
      await reload();
      showToast(true, `Đã bàn giao sang Bước 2${finalQuote.quoteOwnerId ? ` cho ${nameFor(finalQuote.quoteOwnerId)}` : ''}.`);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Chưa thể hoàn tất bàn giao. Vui lòng thử lại.');
      // Du that bai o buoc nao, tai lai du lieu THAT tu server (co the da
      // qua duoc request->technical) - khong de UI dung sai lech voi DB
      // that. Popup GIU NGUYEN MO (khong dong) - dung yeu cau "Nếu API lỗi
      // thì giữ popup mở, giữ nguyên dữ liệu" - nguoi dung tu bam "Bàn giao"
      // lai de thu lai (dong vai tro nut "thu lai").
      await reload();
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  async function approveNow() {
    if (busy) return; // chong double-click
    if (workspaceDirty) await persistQuote({});
    setActiveAction('approve');
    setBusy(true);
    try {
      // Duyet KHONG con tu bat public link nua (tach rieng khoi publish, xem
      // quote_approve RPC migration 089) - sau khi duyet processingStage se
      // la 'ready_to_publish', PHAI bam "Phat hanh" rieng moi co public link that.
      await seedingQuoteRepository.approveQuote(quote!.id);
      setApproveModalOpen(false);
      await reload();
    } catch (err) {
      if (err instanceof QuoteApprovalRequiresExceptionError) {
        // Rule Engine khong dat - dong modal duyet thuong, mo modal "Phê
        // duyệt ngoại lệ" rieng (Section 5), bat nhap ly do.
        setApproveModalOpen(false);
        setExceptionApprovalModal({ open: true, reason: '', evaluation: err.evaluation });
        return;
      }
      window.alert(err instanceof Error ? err.message : 'Không duyệt được báo giá.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  async function approveWithExceptionNow() {
    if (busy) return;
    const reason = exceptionApprovalModal.reason.trim();
    if (!reason) {
      window.alert('Vui lòng nhập lý do phê duyệt ngoại lệ.');
      return;
    }
    if (workspaceDirty) await persistQuote({});
    setActiveAction('approve');
    setBusy(true);
    try {
      await seedingQuoteRepository.approveQuote(quote!.id, reason);
      setExceptionApprovalModal({ open: false, reason: '', evaluation: null });
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không duyệt ngoại lệ được báo giá.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  async function publishNow() {
    if (busy) return;
    setActiveAction('publish');
    setBusy(true);
    try {
      await seedingQuoteRepository.publishQuote(quote!.id);
      setPublishModalOpen(false);
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không phát hành được báo giá.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  async function requestChangesNow() {
    if (busy) return;
    if (!requestChangesReason.trim()) {
      window.alert('Vui lòng nhập lý do yêu cầu chỉnh sửa.');
      return;
    }
    setActiveAction('requestChanges');
    setBusy(true);
    try {
      await seedingQuoteRepository.requestQuoteChanges(quote!.id, requestChangesSection, requestChangesReason.trim());
      setRequestChangesModalOpen(false);
      setRequestChangesReason('');
      await reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không gửi được yêu cầu chỉnh sửa.');
    } finally {
      setBusy(false);
      setActiveAction(null);
    }
  }

  async function copyPublicLink() {
    const url = buildPublicQuoteUrl(quote!.publicUrl);
    if (!url) return;
    await navigator.clipboard.writeText(url);
    showToast(true, 'Đã sao chép link báo giá.');
  }

  function printPublicQuotePdf() {
    const url = buildPublicQuoteUrl(quote!.publicUrl, { print: true });
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  // "Xuất Excel" (.xlsx that, co format/merge/mau - yeu cau CloudGate qua
  // Zalo "anh muốn convert từ form hiện tại sang excel luôn được hong",
  // 2026-11-20) - dung lai o CA 2 cho co nut "Xem trước/In PDF" (toolbar
  // preview VA toolbar sau khi da duyet/publish), dung CHUNG 1 nguon du
  // lieu voi khoi QuoteDocumentRenderer (buildItemTree(itemsDraft),
  // quote.data, calculateQuoteTotals) - khong tu tinh rieng.
  async function handleExportQuoteExcel() {
    setExportingExcel(true);
    try {
      await exportQuoteToExcel({
        quoteNumber: quote?.quoteNumber,
        quoteTitle: (quote ? quote.data?.quoteTitle : draftPreviewData?.quoteTitle) as string | undefined,
        quoteData: quote ? quote.data : draftPreviewData,
        quoteItems: buildItemTree(itemsDraft),
        totals: isVillaLayout && quote ? {
          subtotalAmount: quote.subtotalAmount ?? 0,
          totalVatAmount: quote.vatAmount ?? 0,
          totalAmount: quote.totalAmount ?? 0,
        } : calculateQuoteTotals(itemsDraft, 0, workspaceCurrency, workspacePriceMode),
        currency: workspaceCurrency,
        priceMode: workspacePriceMode,
        overallDiscountPercent: quote ? quote.overallDiscountPercent ?? null : draftOverallDiscountPercent ?? null,
        contactPersonName: plainNameFor(quote ? quote.quoteOwnerId : draftQuoteOwnerId),
      });
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : 'Không xuất được file Excel.');
    } finally {
      setExportingExcel(false);
    }
  }

  async function printCustomerPreviewPdf() {
    const sourceRoot = previewPrintRootRef.current;
    if (!sourceRoot) return;

    // In DUNG DOM dang xem (ke ca thay doi chua luu) trong mot iframe tam
    // cung origin. Iframe chi chua quote-print-root, khong co CRM shell,
    // header hay modal backdrop nen khong bi day xuong/danh them trang trang;
    // nguoi dung van o nguyen popup hien tai, khong mo tab/trang khac.
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    Object.assign(frame.style, {
      position: 'fixed',
      left: '-20000px',
      top: '0',
      width: '1200px',
      height: '1600px',
      border: '0',
      opacity: '0',
      pointerEvents: 'none',
    });
    document.body.appendChild(frame);

    const printDocument = frame.contentDocument;
    const printWindow = frame.contentWindow;
    if (!printDocument || !printWindow) {
      frame.remove();
      return;
    }

    printDocument.documentElement.lang = document.documentElement.lang || 'vi';
    printDocument.title = quote?.quoteNumber ? `Bao-gia-${quote.quoteNumber}` : 'Bao-gia';
    const base = printDocument.createElement('base');
    base.href = document.baseURI;
    printDocument.head.appendChild(base);

    const stylesheetReady: Promise<void>[] = [];
    document.head.querySelectorAll('link[rel="stylesheet"], style').forEach(node => {
      const clone = node.cloneNode(true) as HTMLElement;
      if (clone instanceof HTMLLinkElement) {
        stylesheetReady.push(new Promise(resolve => {
          clone.addEventListener('load', () => resolve(), { once: true });
          clone.addEventListener('error', () => resolve(), { once: true });
        }));
      }
      printDocument.head.appendChild(clone);
    });
    printDocument.body.appendChild(sourceRoot.cloneNode(true));

    const timeout = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
    await Promise.race([Promise.all(stylesheetReady), timeout(3000)]);
    const imageReady = Array.from(printDocument.images).map(image => image.complete
      ? Promise.resolve()
      : new Promise<void>(resolve => {
          image.addEventListener('load', () => resolve(), { once: true });
          image.addEventListener('error', () => resolve(), { once: true });
        }));
    await Promise.race([
      Promise.all([printDocument.fonts.ready.then(() => undefined), ...imageReady]),
      timeout(3000),
    ]);

    const cleanup = () => frame.remove();
    printWindow.addEventListener('afterprint', cleanup, { once: true });
    window.setTimeout(cleanup, 60000);
    printWindow.focus();
    printWindow.print();
  }

  // "Khoá link báo giá" - yeu cau rieng "gui khach xong lam sao khoa link lai
  // duoc" (endpoint /revoke-public da co san o backend/repository tu truoc,
  // dung o menu "..." tren trang Danh sach bao gia - nhung CHUA co trong
  // Quote Workspace, dung nga can nguoi dung nhat khi ho dang xem chinh link
  // vua gui). Dung lai API cu, chi them nut + cap nhat lai state tai cho.
  async function revokePublicLinkFromWorkspace() {
    if (!quote) return;
    if (!window.confirm('Khoá link báo giá này? Khách hàng sẽ không truy cập được link cũ nữa cho tới khi bạn gửi lại.')) return;
    setBusy(true);
    try {
      const updated = await seedingQuoteRepository.revokePublicQuote(quote.id);
      setQuote(updated);
      showToast(true, 'Đã khoá link báo giá.');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không khoá được link báo giá.');
    } finally {
      setBusy(false);
    }
  }

  // "Mở lại link báo giá" - yeu cau rieng ("khóa link rồi ... k thấy nút mở
  // link nha bro"): truoc day chi co chieu khoa (tren), khong co cach nao mo
  // lai link cu ma khong lam gi ca - gio dung API moi (/enable-public,
  // migration 115), giu nguyen public_token cu nen link cu hoat dong lai y
  // het, khong can gui lai link moi cho khach.
  async function enablePublicLinkFromWorkspace() {
    if (!quote) return;
    setBusy(true);
    try {
      const updated = await seedingQuoteRepository.enablePublicQuote(quote.id);
      setQuote(updated);
      showToast(true, 'Đã mở lại link báo giá.');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không mở lại được link báo giá.');
    } finally {
      setBusy(false);
    }
  }

  function newSendIdempotencyKey(quoteId: string): string {
    return `${quoteId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  async function viewDeliveryLog() {
    if (!quote) return;
    setDeliveryLogModal({ open: true, loading: true, entries: [], error: null });
    try {
      const entries = await seedingQuoteRepository.getQuoteDeliveryLog(quote.id);
      setDeliveryLogModal({ open: true, loading: false, entries, error: null });
    } catch (err) {
      setDeliveryLogModal({ open: true, loading: false, entries: [], error: err instanceof Error ? err.message : 'Không tải được lịch sử gửi.' });
    }
  }

  // Mo popup "Gui khach hang" - LUON mo duoc (du thieu recipient), CHI nut
  // submit ben trong bi disable neu thieu du lieu (dung yeu cau "Thieu
  // recipient -> mo popup nhung submit disabled", KHONG chan mo popup).
  async function openSendModal() {
    if (!quote) return;
    setSendError(null);
    setSendSuccess(false);
    setSendAttachPdf(false);
    setSendMessage('');
    setSendRecipientName('');
    setSendRecipientEmail('');
    setSendRecipientSource(null);
    setSendSubject(`Báo giá ${quote.quoteNumber}${quote.data?.quoteTitle ? ` · ${quote.data.quoteTitle}` : ''}`);
    setSendIdempotencyKey(newSendIdempotencyKey(quote.id));
    setSendModalOpen(true);
    try {
      const suggestion = await seedingQuoteRepository.getQuoteRecipientSuggestion(quote.id);
      setSendRecipientName(suggestion.name || '');
      setSendRecipientEmail(suggestion.email || '');
      setSendRecipientSource(suggestion.source);
    } catch {
      // Khong chan mo popup neu goi y that bai - nguoi dung tu nhap tay.
    }
  }

  async function submitSendQuote() {
    if (!quote || sendBusy) return;
    if (!sendRecipientEmail.trim()) {
      setSendError('Vui lòng nhập email người nhận.');
      return;
    }
    if (workspaceDirty) await persistQuote({});
    setSendBusy(true);
    setSendError(null);
    try {
      const result = await seedingQuoteRepository.sendQuoteEmail(quote.id, {
        recipientName: sendRecipientName.trim() || null,
        recipientEmail: sendRecipientEmail.trim(),
        recipientSource: sendRecipientSource,
        subject: sendSubject,
        message: sendMessage,
        attachPdf: sendAttachPdf,
        idempotencyKey: sendIdempotencyKey,
      });
      if (result.status === 'sent') {
        setSendSuccess(true);
        await reload();
      } else {
        setSendError(result.errorMessage || 'Gửi email thất bại.');
        setSendIdempotencyKey(newSendIdempotencyKey(quote.id));
      }
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Gửi email thất bại.');
      setSendIdempotencyKey(newSendIdempotencyKey(quote.id));
    } finally {
      setSendBusy(false);
    }
  }

  async function confirmCreateVersion() {
    setBusy(true);
    try {
      const result = await seedingQuoteRepository.createQuoteVersion(quote!.id);
      setVersionModalOpen(false);
      if (result.redirectedFromClickedQuote) {
        window.alert(`Chuỗi báo giá đã có bản duyệt mới hơn (V${result.sourceVersionNumber}) — đã tạo phiên bản mới từ bản đó.`);
      } else if (!result.created) {
        window.alert('Chuỗi này đã có bản nháp sẵn — mở bản nháp đó.');
      } else {
        try {
          await seedingQuoteRepository.logQuoteVersionReason(result.quote.id, versionReason);
        } catch {
          // Khong chan luong neu ghi ly do that bai - version van da tao dung that.
        }
      }
      await onChanged();
      await load(result.quote.id);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Không tạo được phiên bản báo giá mới.');
    } finally {
      setBusy(false);
    }
  }

  // Nut "Tao phien ban moi" LUON hien o header (dong nhat voi HTML tham
  // khao), nhung CHI enable khi bao gia THAT SU dang o status='approved' va
  // chua chot/huy - moi truong hop khac disabled kem tooltip giai thich dung
  // ly do that (khong an nut, khong copy loi HTML "BG-MOI/V1 nhung nut ghi
  // tu V4"). Nhan label CHI doc quote.versionNumber THAT khi bao gia da ton
  // tai - KHONG BAO GIO hien so gia trong che do tao moi.
  const versionButtonState = (() => {
    if (!quote) {
      return { disabled: true, label: 'Tạo phiên bản mới', tooltip: 'Cần lưu và duyệt báo giá trước khi tạo phiên bản mới.' };
    }
    if (status.key === 'lost') {
      return { disabled: true, label: 'Tạo phiên bản mới', tooltip: 'Báo giá đã huỷ, không thể tạo phiên bản mới.' };
    }
    if (status.key === 'won') {
      return { disabled: true, label: 'Tạo phiên bản mới', tooltip: 'Báo giá đã chốt, không thể tạo phiên bản mới.' };
    }
    if (quote.status !== 'approved') {
      return { disabled: true, label: 'Tạo phiên bản mới', tooltip: 'Chỉ báo giá đã duyệt mới có thể tạo phiên bản mới.' };
    }
    if (existingDraftVersion) {
      return { disabled: false, label: `Tiếp tục chỉnh sửa V${existingDraftVersion.versionNumber || ''}`, tooltip: undefined, continueExisting: true as const };
    }
    return { disabled: false, label: `Tạo phiên bản mới từ V${quote.versionNumber || 1}`, tooltip: undefined };
  })();

  const rootItems = quote?.items || [];
  // Muc cha (Section, migration 104) KHONG tinh tien, khong bat nhap SL/gia
  // von/markup - loai hoan toan khoi moi kiem tra nghiep vu (thieu gia von,
  // dem so hang muc...) giong dung cach RPC backend loai no qua `row_type =
  // 'item'`, tranh dem nham 1 dong tieu de la "hang muc thieu du lieu".
  const realItemsDraft = itemsDraft.filter(item => item.rowType !== 'section');
  // Hang muc "thieu gia von" = chua nhap costPrice VA chua tick "khong ap
  // dung" - dung DUNG dieu kien RPC quote_set_processing_stage (migration
  // 090) validate ('quote_item_missing_cost_price') de nut FE disable/thong
  // bao KHOP voi that su backend se chan hay khong (khong doan mo ho).
  const itemsMissingCost = realItemsDraft.filter(item => !item.costNotApplicable && item.costPrice == null);
  // "Co thay doi chua luu" - so sanh dung 9 field thuc su gui len
  // saveQuoteHandoffChecklist(), KHONG so sanh nguyen object (co the lech field
  // metadata nhu updatedAt lam sai lech ket qua so sanh).
  const checklistDirty = Boolean(
    checklistDraft && (
      checklistDraft.scopeConfirmed !== (checklist?.scopeConfirmed ?? false) ||
      (checklistDraft.scopeNote || '') !== (checklist?.scopeNote || '') ||
      checklistDraft.costConfirmed !== (checklist?.costConfirmed ?? false) ||
      (checklistDraft.costNote || '') !== (checklist?.costNote || '') ||
      checklistDraft.timelineConfirmed !== (checklist?.timelineConfirmed ?? false) ||
      (checklistDraft.timelineNote || '') !== (checklist?.timelineNote || '') ||
      checklistDraft.assumptionConfirmed !== (checklist?.assumptionConfirmed ?? false) ||
      (checklistDraft.assumptionNote || '') !== (checklist?.assumptionNote || '') ||
      (checklistDraft.handoffNote || '') !== (checklist?.handoffNote || '')
    )
  );
  const paymentTermsBlock = (quote?.data?.customBlocks || []).find(block => block.kind === 'payment_terms' && block.content.trim());
  const canReadyForApproval = Boolean(quote && rootItems.length > 0 && quote.totalAmount >= 0);

  // "Xem ban khach hang" theo dung nguyen tac: nut LUON hien, chi disable +
  // tooltip khi chua du dieu kien - khong an nut. Dieu kien du: da chon
  // khach hang/co hoi (draftDealId o create-mode, hoac quote.dealId khi da
  // ton tai) VA co it nhat 1 hang muc trong itemsDraft (bao gom ca thay doi
  // CHUA luu, dung yeu cau "preview tu state hien tai").
  // Quote da ton tai (du draft/pricing/approved) chi can co hang muc la du -
  // KHONG bat buoc phai co Deal (bao gia co the dung doc lap, khong gan Deal
  // van la 1 trang thai that). Rieng CREATE-MODE moi bat buoc them dieu
  // kien "da chon khach hang/co hoi" vi luc nay chua co gi ngoai draft.
  // "ở bước 1 vẫn được xem bản xem trước" (feedback 2026-09-24): KHONG con
  // bat buoc co hang muc (bang rong van xem duoc bo cuc/header/thong tin
  // khach) va o create-mode chi can chon Khach hang HOAC Co hoi - luong
  // Khach hang -> Bao gia thuong chua gan Co hoi nao o Buoc 1.
  const canPreview = quote ? true : Boolean(draftDealId || draftCustomerId);
  const previewDisabledReason = !canPreview
    ? 'Chọn khách hàng để xem bản khách hàng'
    : undefined;

  // BUG THAT DA GAP ("bấm Preview khách hàng ở bước 1 ra bảng cũ chứ không
  // hiện bản PDF"): modal xem truoc truoc day CHI dung QuoteDocumentRenderer
  // (giong PDF/public that) khi `quote.formSnapshot` co - tuc CHI sau khi da
  // bam Luu/Ban giao it nhat 1 lan (quote that su ton tai trong DB). Truoc
  // do (che do tao moi, quote con null) roi ve ban rut gon 4 cot cu, du
  // nguoi dung DA CHON mau bao gia qua dropdown "Mẫu báo giá" (draftFormId)
  // roi - schema DA BIET, chi la chua duoc luu thanh quote.formSnapshot. Xay
  // "ban nhap" cua schema + du lieu tu chinh cac state dang go (draftTitle/
  // draftScope/draftCustomerId...) - GIONG HET logic build payload luc bam
  // "Bàn giao" that su (xem createRequest(), dong ~2179-2241) - de Preview
  // dung DUNG renderer/schema tu buoc 1, khong con phan biet "truoc/sau khi
  // luu" nua.
  const draftSelectedForm = useMemo(
    () => quoteForms.find(f => f.id === (draftFormId || defaultFormId)),
    [quoteForms, draftFormId, defaultFormId]
  );
  const draftPreviewData = useMemo(() => {
    const customerId = deal?.customerId || draftCustomerId;
    const customerRecord = customerId ? customers.find(c => c.id === customerId) : undefined;
    const displayName = draftRecipientFields.customerRecipient.trim() || customerRecord?.name || deal?.customerName;
    const legacyBlocks = [
      ...(draftScope.trim()
        ? [{ id: 'preview-scope', kind: 'scope_of_work' as const, title: 'Mô tả scope / yêu cầu cần estimate', content: draftScope.trim() }]
        : []),
      {
        id: 'preview-payment',
        kind: 'payment_terms' as const,
        title: 'Điều khoản thanh toán',
        content: `Thanh toán trong ${draftPaymentTermsDays} ngày kể từ ngày duyệt báo giá.`,
      },
      ...draftExtraTerms.map(t => ({ id: t.id, kind: 'custom_field' as const, title: t.title, content: t.content })),
    ];
    const customBlocks = [...legacyBlocks.filter(block => !draftCustomBlocks.some(b => b.kind !== 'custom_field' && b.kind === block.kind)), ...draftCustomBlocks].filter(b => b.content.trim());
    const previewData: QuoteData = {
      quoteTitle: draftTitle.trim() || 'Yêu cầu hỗ trợ báo giá',
      customBlocks,
      paymentPlan: draftPaymentPlan,
      ...(draftOverallDiscountAmount != null ? { overallDiscountAmount: draftOverallDiscountAmount } : {}),
      ...(draftVisibleColumns ? { visibleColumns: draftVisibleColumns } : {}),
      ...(draftVisibleSummaryFields ? { visibleSummaryFields: draftVisibleSummaryFields } : {}),
      ...(draftVisibleCustomerFields ? { visibleCustomerFields: draftVisibleCustomerFields } : {}),
      ...(draftHiddenDocumentSections ? { hiddenDocumentSections: draftHiddenDocumentSections } : {}),
      ...(deal || customerRecord
        ? {
            customerRecipient: displayName || undefined,
            customerCompanyName: customerRecord?.companyName || deal?.companyName || undefined,
            customerContactName: draftRecipientFields.customerContactName.trim() || displayName || undefined,
            customerAddress: customerRecord?.address || deal?.address || undefined,
            customerPhone: draftRecipientFields.customerPhone.trim() || customerRecord?.phone || deal?.phone || undefined,
            customerEmail: draftRecipientFields.customerEmail.trim() || customerRecord?.email || deal?.email || undefined,
            customerTaxCode: customerRecord?.taxCode || deal?.taxCode || undefined,
          }
        : {}),
    };
    // Xem truoc phai hien DUNG Don vi phat hanh dang chon (logo/thong tin/
    // dieu khoan) - cung snapshot ma createRequest() se luu (feedback
    // 2026-09-23 muc 3), khong phai default cua mau bao gia.
    if (effectiveIssuerCompany) {
      applyIssuerCompanySnapshot(previewData, effectiveIssuerCompany);
      applyIssuerPaymentTermsSnapshot(previewData, effectiveIssuerCompany, issuerCompanies);
    }
    return previewData;
  }, [deal, draftCustomerId, customers, draftTitle, draftScope, draftPaymentTermsDays, draftExtraTerms, draftCustomBlocks, draftPaymentPlan, draftOverallDiscountAmount, draftVisibleColumns, draftVisibleSummaryFields, draftVisibleCustomerFields, draftHiddenDocumentSections, effectiveIssuerCompany, issuerCompanies, draftRecipientFields]);
  const columnVisibilitySchema = quote?.formSnapshot || draftSelectedForm?.schemaJson;
  const hasPricedItems = itemsDraft.some(row => row.rowType !== 'section');
  const isVillaLayout = (quote?.formSnapshot || draftSelectedForm?.schemaJson)?.layoutType === 'villa_solution_package';
  /** Doi tien te chi cho bao gia DRAFT, Sale/Presale co du quyen cho cac cot bi doi (gia von + gia ban). */
  const canSwitchQuoteCurrency =
    !isVillaLayout &&
    isDraft &&
    !isLockedForReview &&
    (!quote || (canEditCostCells && (canEditPricingCells || !itemsDraft.some(row => (row.unitPrice ?? 0) > 0))));
  // "Gia da gom VAT" (migration 204) - gate don gian hon currency vi khong
  // dung cham cost/pricing cells gi ca (khong rescale), chi can quyen sua
  // gia (canEditPricingCells) + dang draft/chua khoa review.
  const canSwitchPriceMode =
    !isVillaLayout &&
    isDraft &&
    !isLockedForReview &&
    (!quote || canEditPricingCells);

  // "Kế hoạch thanh toán" dang chim qua trong 1 accordion phang - badge trang
  // thai + tom tat khi dong de Sale khong bo qua (yeu cau rieng, xem
  // paymentPlanCardOpen ben duoi). KHONG doi logic tinh tien/villa/persistence.
  const paymentPlanRows = quote?.data.paymentPlan || draftPaymentPlan;
  const effectiveOverallDiscountAmount = quote
    ? (typeof quote.data?.overallDiscountAmount === 'number' ? quote.data.overallDiscountAmount : null)
    : (draftOverallDiscountAmount ?? null);
  const paymentPlanFinalPayable = calculateOverallDiscountSummary(
    calculateQuoteTotals(itemsDraft, 0, workspaceCurrency, workspacePriceMode),
    quote ? quote.overallDiscountPercent : draftOverallDiscountPercent,
    workspaceCurrency,
    effectiveOverallDiscountAmount,
    overallDiscountInputMode
  ).grandTotal;
  const paymentPlanPct = paymentPlanPercent(paymentPlanRows);
  const paymentPlanIsEmpty = paymentPlanRows.length === 0;
  const paymentPlanIsComplete = !paymentPlanIsEmpty && paymentPlanPct === 100;
  const paymentPlanBadgeText = paymentPlanIsEmpty ? 'Chưa thiết lập' : paymentPlanIsComplete ? `${paymentPlanRows.length} đợt · 100%` : 'Cần đủ 100%';
  const paymentPlanBadgeClass = paymentPlanIsEmpty ? 'qc-badge-neutral' : paymentPlanIsComplete ? 'qc-badge-success' : 'qc-badge-warning';
  const paymentPlanTotalAmount = paymentPlanAmounts(paymentPlanRows, paymentPlanFinalPayable, workspaceCurrency).reduce((sum, amount) => sum + amount, 0);
  const columnVisibilityDraft: QuoteDraft = {
    data: quote ? quote.data : draftPreviewData,
    items: itemsDraft,
    solutionItems: quote?.data?.solutionItems || [],
  };
  // "bên cột hiển thị tích nào thì bên sửa khách hàng mới hiển thị thêm
  // trường đó" (2026-11-04) - RecipientInfoCard (nut "Sửa thông tin khách
  // hàng") phai dung CHUNG nguon voi QuoteColumnVisibilityPicker ben duoi
  // (cung schema + cung draft.data.visibleCustomerFields), khong tu dinh
  // nghia rieng 1 danh sach field co dinh khac.
  const customerInfoFields: CustomerDisplayField[] = columnVisibilitySchema
    ? getCustomerDisplayFields(columnVisibilitySchema).filter(field =>
        resolveVisibleCustomerFieldKeys(columnVisibilitySchema, columnVisibilityDraft.data.visibleCustomerFields).includes(field.key)
      )
    : [];

  // "Khi tích xong hỏi lại có chắc lưu và hiển thị vậy không" - moi lan bam
  // tick 1 cot deu hoi xac nhan TRUOC khi that su ap dung/luu.
  //
  // BUG THAT DA GAP ("k bấm dc luôn" - lap lai 2 lan): ban dau dung
  // <ConfirmModal> tuy chinh - dialog nay dung <div class="crm-modal-backdrop">
  // rieng, z-index mac dinh THAP HON popup preview dang mo (`elevated` prop
  // da them van khong du tin cay - co the do 1 ancestor tao stacking context
  // moi khien z-index tuyet doi khong con so sanh dung nhu ky vong). Doi
  // sang `window.confirm()` cua CHINH trinh duyet - LUON hien tren CUNG
  // TUYET DOI (browser-native, khong bao gio bi 1 modal/overlay tuy chinh
  // nao khac trong trang de len tren), khong con phu thuoc z-index/stacking
  // context tinh toan sai nua. QuoteColumnVisibilityPicker van giu NGUYEN
  // 100% JSX/logic cua no (component "controlled" tu prop `draft`) - chi doi
  // CACH goi ham xac nhan o tang goi (QuoteWorkspaceModal), khong dung
  // component/state moi nao khac.
  function handleColumnVisibilityChange(next: QuoteDraft) {
    if (!window.confirm('Bạn có chắc muốn lưu và áp dụng đúng cấu hình hiển thị (cột, tổng hợp giá và section cuối báo giá) cho bản xem/khách hàng không?')) {
      return;
    }
    const visibleColumns = next.data.visibleColumns;
    const visibleSummaryFields = next.data.visibleSummaryFields;
    const visibleCustomerFields = next.data.visibleCustomerFields;
    const hiddenDocumentSections = next.data.hiddenDocumentSections;
    if (quote) {
      const nextData = { ...quote.data, visibleColumns, visibleSummaryFields, visibleCustomerFields, hiddenDocumentSections };
      setQuote(current => (current ? { ...current, data: nextData } : current));
      void persistQuote({ data: nextData }, { silent: true });
    } else {
      setDraftVisibleColumns(Array.isArray(visibleColumns) ? visibleColumns : undefined);
      setDraftVisibleSummaryFields(Array.isArray(visibleSummaryFields) ? visibleSummaryFields : undefined);
      setDraftVisibleCustomerFields(Array.isArray(visibleCustomerFields) ? visibleCustomerFields : undefined);
      setDraftHiddenDocumentSections(Array.isArray(hiddenDocumentSections) ? hiddenDocumentSections : undefined);
    }
  }
  // Tinh tam TU itemsDraft (chi de xem truoc, KHONG phai so luu that) - khop
  // dung nguyen tac da dung o cac noi khac trong file nay ("so preview FE...
  // khong dua vao de dam bao tinh dung", so that luon do backend tinh lai
  // bang Decimal sau khi luu that).
  const draftPreviewTotals = useMemo(() => {
    const rows = itemsDraft.filter(i => i.rowType !== 'section');
    const subtotalAmount = rows.reduce((sum, i) => sum + (i.amountAfterDiscount ?? (calculateItemSubtotal(i, workspaceCurrency, workspacePriceMode) - calculateItemDiscount(i, workspaceCurrency, workspacePriceMode))), 0);
    const totalVatAmount = rows.reduce((sum, i) => {
      const base = i.amountAfterDiscount ?? (calculateItemSubtotal(i, workspaceCurrency, workspacePriceMode) - calculateItemDiscount(i, workspaceCurrency, workspacePriceMode));
      return sum + (i.vatAmount ?? (base * (i.vatRate || 0)) / 100);
    }, 0);
    return { subtotalAmount, totalVatAmount, totalAmount: subtotalAmount + totalVatAmount };
  }, [itemsDraft, workspaceCurrency]);

  const liveCommercialSummary = useMemo(() => {
    const rows = itemsDraft.filter(i => i.rowType !== 'section');
    const costValues = rows.map(resolveQuoteItemCostTotal);
    const numericCostValues = costValues.filter((value): value is number => value != null);
    const liveHasCostData = rows.length > 0 && costValues.every(value => value != null);
    const costTotal = numericCostValues.reduce((sum, value) => sum + value, 0);
    const totals = calculateQuoteTotals(rows, 0, workspaceCurrency, workspacePriceMode);
    const discountSummary = calculateOverallDiscountSummary(
      totals,
      quote ? quote.overallDiscountPercent : draftOverallDiscountPercent,
      workspaceCurrency,
      effectiveOverallDiscountAmount,
      overallDiscountInputMode
    );
    const netRevenue = discountSummary.subtotalAfterDiscount;
    const grossProfit = liveHasCostData ? netRevenue - costTotal : null;
    const grossMarginPercent = liveHasCostData && netRevenue > 0 && grossProfit != null ? (grossProfit / netRevenue) * 100 : null;
    const ratePercent = grossMarginPercent;
    return {
      hasRows: rows.length > 0,
      hasCostData: liveHasCostData,
      costTotal,
      netRevenue,
      totalAmount: discountSummary.grandTotal,
      grossProfit,
      grossMarginPercent,
      ratePercent,
      overallDiscountPercent: quote ? quote.overallDiscountPercent : draftOverallDiscountPercent,
      // Card "Tong hop thuong mai" phai tach ro gia goc va TOAN BO chiet
      // khau. discountSummary.subtotalBeforeVat da la gia sau chiet khau
      // tung dong, nen khong the dung no cho nhan "Truoc giam gia".
      subtotalBeforeDiscount: totals.subtotalAmount,
      totalDiscountAmount: totals.discountAmount + discountSummary.overallDiscountAmount,
      // Phoi day du cac field cua discountSummary (yeu cau "Tổng hợp thương
      // mại" ben phai cung tinh LIVE theo bang dang sua, khong doi phai bam
      // Luu moi dong bo - truoc day khoi do doc thang quote.totalAmount/
      // vatAmount, la gia tri da LUU lan gan nhat, lech han so voi bang dang
      // sua neu chua Luu). Dung lai CHINH discountSummary da tinh o tren,
      // khong tinh lai lan 2 cho ton kem/co nguy co lech cong thuc.
      subtotalBeforeVat: discountSummary.subtotalBeforeVat,
      overallDiscountAmount: discountSummary.overallDiscountAmount,
      subtotalAfterDiscount: discountSummary.subtotalAfterDiscount,
      vatAfterDiscount: discountSummary.vatAfterDiscount,
    };
  }, [itemsDraft, quote, draftOverallDiscountPercent, effectiveOverallDiscountAmount, overallDiscountInputMode, workspaceCurrency]);

  const summaryHasCostData = liveCommercialSummary.hasCostData || hasCostData;
  const summaryCostTotal = liveCommercialSummary.hasCostData ? liveCommercialSummary.costTotal : (quote?.costTotal || 0);
  const summaryNetRevenue = liveCommercialSummary.hasRows ? liveCommercialSummary.netRevenue : (quote?.netRevenue || 0);
  const summaryTotalAmount = summaryNetRevenue;
  // "Khach thanh toan (da gom VAT)" - rieng voi summaryTotalAmount ("Gia
  // khach sau CK") la truoc VAT. Them theo yeu cau thuc te: bao gia Import
  // Excel o giai doan Presale (stage!=='pricing'/'review') khong hien khoi
  // "Tong hop thuong mai" nen khong co cho nao thay so da gom VAT, de nguoi
  // dung tuong he thong thieu/sai so voi "TONG THANH TOAN" trong Excel goc.
  const summaryTotalAmountWithVat = liveCommercialSummary.hasRows ? liveCommercialSummary.totalAmount : (quote?.totalAmount || 0);
  const summaryGrossProfit = liveCommercialSummary.hasCostData ? liveCommercialSummary.grossProfit : (quote?.grossProfit ?? null);
  const summaryGrossMarginPercent = liveCommercialSummary.hasCostData ? liveCommercialSummary.grossMarginPercent : (quote?.grossMarginPercent ?? null);
  const summaryRatePercent = liveCommercialSummary.hasCostData ? liveCommercialSummary.ratePercent : (summaryNetRevenue > 0 ? ((summaryNetRevenue - summaryCostTotal) / summaryNetRevenue) * 100 : null);
  const summaryOverallDiscountPercent = liveCommercialSummary.overallDiscountPercent;

  // "Gui khach hang" - LUON hien, ly do disable phai phan biet dung tung
  // tinh huong that (khong gop chung 1 cau chung chung) - dung DUNG thu tu
  // uu tien nhu spec: chua duyet > chua phat hanh > kenh mail chua san sang.
  const sendDisabledReason = !quote
    ? 'Cần lưu và duyệt báo giá trước khi gửi khách'
    : quote.status !== 'approved'
      ? 'Báo giá chưa được duyệt'
      : quote.processingStage !== 'published' || !quote.publicEnabled
        ? 'Cần phát hành báo giá trước khi gửi'
        : !sendAvailability
          ? 'Đang kiểm tra kênh gửi email...'
          : !sendAvailability.available
            ? (sendAvailability.reason || 'Kênh email hiện không hoạt động')
            : undefined;

  // Preview modal phai xem duoc CA o create-mode (chua co quote that) - tinh
  // tong cuc bo tu itemsDraft (dung CHINH XAC cong thuc server: tung dong
  // tinh CK truoc, VAT tren phan sau CK, KHONG lay tong da gom VAT de suy
  // nguoc). Khi da co quote that thi dung so THAT tu quote (khong tinh lai
  // o FE de tranh lech lam tron voi server).
  const marginBelowThreshold = Boolean(summaryHasCostData && summaryGrossMarginPercent != null && summaryGrossMarginPercent < 20);

  const previewTotals = quote
    ? { subtotal: quote.subtotalAmount, vat: quote.vatAmount, total: quote.totalAmount }
    : itemsDraft.reduce(
        (acc, item) => {
          const lineSubtotal = calculateItemSubtotal(item, workspaceCurrency, workspacePriceMode);
          const discountAmount = calculateItemDiscount(item, workspaceCurrency, workspacePriceMode);
          const afterDiscount = Math.max(0, lineSubtotal - discountAmount);
          const vat = afterDiscount * ((item.vatRate ?? 0) / 100);
          return { subtotal: acc.subtotal + lineSubtotal, vat: acc.vat + vat, total: acc.total + afterDiscount + vat };
        },
        { subtotal: 0, vat: 0, total: 0 }
      );

  // BUG THAT DA GAP: early return nay truoc day nam O GIUA cac hook (truoc
  // ca zonePickerItems da chuyen xuong duoi) - vi pham Rules of Hooks that su
  // (React bao "change in the order of Hooks" o runtime, khong chi ly thuyet)
  // vi zonePickerItems chi duoc goi khi `loading===false`, sinh so luong hook
  // khac nhau giua 2 lan render. Chuyen xuong DAY - SAU khi TOAN BO hook/
  // useMemo/useEffect cua component da chay xong, chi con anh huong phan
  // RENDER (JSX) nhu cu, khong con cat ngang chuoi hook nua.
  if (loading) {
    return (
      <div className="qc-modal-backdrop">
        <div className="qc-workspace qc-workspace--loading">Đang tải báo giá...</div>
      </div>
    );
  }

  // "Cơ hội CRM" (data-qc-required="deal") - dung CHUNG 1 JSX cho ca 2 vi tri:
  // hang 1 (chung voi Khach hang/Nguoi lien he) luc con o Buoc 1, roi TRA VE
  // hang 2 (chung voi Du an/Loai bao gia, dung bo cuc 3+3 GOC) tu Buoc 2
  // (beyondStep1) tro di - feedback "check lai xem buoc 2 co ve dung thu tu
  // cu khong" (2026-09-24, sau khi da gop 3 truong Buoc 1 vao 1 hang).
  const dealField = (
    <div data-qc-required="deal">
      {/* Rename "Dự án CRM" -> lai "Cơ hội CRM" (feedback 2026-09-25, PDF
       * mục 8, đảo ngược rename tạm thời của commit 4d5b6927) - VAN chon tu
       * bang Deal/pipeline (customer_leads) nhu cu, KHONG doi sang bang
       * Project rieng - moi bien/state (deal, draftDealId,
       * requiredFieldErrors.deal...) giu nguyen ten cu, chi la label. Truoc
       * day CHI doi chu tu Buoc 2 (beyondStep1), Buoc 1 con hien nham "Dự
       * án" du field nay luon la Cơ hội (feedback kem anh chup, "chưa chỉnh
       * dự án về lại cơ hội crm") - gio hien "Cơ hội CRM" o CA 2 buoc. Buoc 1
       * khong dung field "Dự án" THAT (data-qc-required="project", khac
       * bang Project, bi an hoan toan luc Presale) nen khong con lo lap
       * nhan nua. */}
      <span className="qc-workspace-info-label">
        Cơ hội CRM {beyondStep1 ? <span className="qc-required-mark">*</span> : null}
      </span>
      {!quote ? (
        <SearchableSelect
          value={draftDealId}
          onChange={handleSelectDeal}
          options={[
            { value: CREATE_NEW_DEAL_OPTION, label: '+ Tạo cơ hội mới…' },
            ...effectiveDeals
              .filter(d => !draftCustomerId || d.customerId === draftCustomerId)
              // Toi tu 1 Project card cu the (lockProject) - Co hoi CHI
              // hien dung cua Project do, khong phai moi Co hoi cua Khach hang.
              .filter(d => !lockProject || !draftProjectId || d.projectId === draftProjectId)
              .map(d => ({ value: d.id, label: `${d.customerName}${d.companyName ? ' · ' + d.companyName : ''}` })),
          ]}
          placeholder="Chọn cơ hội..."
          hideClearOption
        />
      ) : null}
      {!quote && draftDealId && deal?.estimatedBudget ? (
        <div className="qc-row-sub">
          Giá trị dự kiến: {formatVndMoney(deal.estimatedBudget)}
        </div>
      ) : null}
      {quote ? (
        <>
          {/* Tuong tu Khach hang o tren - khong con doi Co hoi duoc
           * that su sau khi quote da tao, nhung van hien dang box
           * SearchableSelect disabled cho nhat quan giao dien, khong
           * hien nhu nhan chu bi khoa cung. */}
          <SearchableSelect
            value="current"
            onChange={() => {}}
            options={[{ value: 'current', label: opportunityDisplayName || (deal ? 'Cơ hội đã chọn' : 'Chưa gắn cơ hội') }]}
            disabled
          />
          <div className="qc-row-sub">
            {/* opportunityName muon tu ten goi dich vu, KHONG phai "ten
             * co hoi" that (Deal khong co field nay) - ghi nhan ro
             * nguon that de khong trinh bay nhu du lieu that khac. */}
            {opportunityName ? `Gói dịch vụ: ${opportunityName}` : deal ? 'Chưa có gói dịch vụ' : ''}
            {deal?.estimatedBudget ? ` · Giá trị dự kiến: ${formatVndMoney(deal.estimatedBudget)}` : ''}
          </div>
        </>
      ) : null}
      {requiredFieldErrors.deal ? <p className="qc-field-error">{requiredFieldErrors.deal}</p> : null}
    </div>
  );

  // "Mẫu báo giá" (data-qc-required="quoteForm") - tach thanh bien de dung
  // duoc o 2 vi tri khac nhau tuy step (feedback 2026-09-25 "ở bước 1 nên
  // chia lại làm 3 box ngắn cho đẹp"): o Buoc 1 dat CHUNG hang voi Khach
  // hang/Dự án (cot trai) cho du 3 box ngan gon; tu Buoc 2 tro di van o cot
  // phai (Sale) nhu cu, khong doi logic/quyen chinh sua ben trong.
  const quoteFormField = quote ? (
    <div data-qc-required="quoteForm">
      <span className="qc-workspace-info-label">Mẫu báo giá</span>
      {isDraft && canEdit && pricingStageOk ? (
        <SearchableSelect
          value={quote.quoteFormId || ''}
          onChange={value => { if (value) void updateQuoteFormId(value); }}
          options={quoteForms.map(f => ({ value: f.id, label: f.name }))}
          placeholder="Chọn mẫu báo giá..."
          hideClearOption
        />
      ) : (
        <SearchableSelect
          value="current"
          onChange={() => {}}
          options={[{ value: 'current', label: quoteForms.find(f => f.id === quote.quoteFormId)?.name || 'Không rõ mẫu' }]}
          disabled
        />
      )}
    </div>
  ) : null;

  return (
    <div className="qc-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) requestWorkspaceClose(); }}>
      <div className="qc-workspace">
        <header className="qc-workspace-header">
          {/* Dong rieng CHI hien tren mobile (≤767px, CSS an tren desktop) -
           * trang thai + nut dong o TREN CUNG, dung yeu cau "Dòng 1: trạng
           * thái + nút đóng". Cac nut phu (version/quay lai danh sach) don
           * vao 1 menu "⋯" dung chung ActionMenu (khong viet dropdown rieng)
           * de khong con 4 nut chen nhau xuong dong nhu truoc. */}
          <div className="qc-workspace-header-mobile-row">
            <span className={`qc-badge ${status.className}`}>{status.label}</span>
            <div className="qc-workspace-header-mobile-actions">
              <ActionMenu
                label="Thao tác khác"
                items={[
                  {
                    key: 'version',
                    label: versionButtonState.label,
                    disabled: versionButtonState.disabled || busy,
                    title: versionButtonState.tooltip,
                    onSelect: () => {
                      if (existingDraftVersion) {
                        void load(existingDraftVersion.id);
                      } else {
                        setVersionModalOpen(true);
                      }
                    },
                  },
                  { key: 'back', label: '← Danh sách', disabled: busy, onSelect: requestWorkspaceClose },
                ]}
              />
              <button type="button" className="crm-icon-action" aria-label="Đóng" disabled={busy} onMouseDown={markClosingIntent} onClick={requestWorkspaceClose}>
                <X className="qc-inline-icon" />
              </button>
            </div>
          </div>
          <div className="qc-workspace-header-main">
            {quote ? (
              <>
                {/* Tên báo giá hien to, noi bat o dau form, va gio SUA TRUC
                 * TIEP ngay tai day (feedback 2026-09-26: "bỏ cái tiêu đề báo
                 * giá ở dưới đi, bỏ lên chỗ đó luôn, không cần có box") - bo
                 * han o input rieng trong quickbar Buoc 2 (tung o day, xem
                 * git history), gop lam 1 cho o dung vi tri hien thi. Van gate
                 * dung quyen canEditPricingCells nhu truoc (chi Sale duoc sua,
                 * dung luc Buoc 2 nhap gia). */}
                {canEditPricingCells && isDraft ? (
                  <div className="qc-title-field" data-qc-required="quoteTitle">
                    <label className="qc-title-field-label" htmlFor="qc-quote-title-input">
                      Tên báo giá <span className="qc-required-mark">*</span>
                    </label>
                    <input
                      id="qc-quote-title-input"
                      type="text"
                      className={`qc-workspace-header-quote-title qc-workspace-header-quote-title--input qc-title-input--prominent${requiredFieldErrors.quoteTitle ? ' is-error' : ''}`}
                      placeholder="Nhập tên báo giá (bắt buộc)"
                      value={isQuoteTitleMissing(quote.data?.quoteTitle) ? '' : String(quote.data?.quoteTitle)}
                      onChange={event => {
                        const value = event.target.value;
                        if (value.trim()) clearRequiredError('quoteTitle');
                        setQuote(prev => (prev ? { ...prev, data: { ...prev.data, quoteTitle: value } } : prev));
                      }}
                    />
                    {requiredFieldErrors.quoteTitle ? <p className="qc-field-error">{requiredFieldErrors.quoteTitle}</p> : null}
                  </div>
                ) : (
                  <h2 className="qc-workspace-header-quote-title">
                    {typeof quote.data?.quoteTitle === 'string' && quote.data.quoteTitle ? quote.data.quoteTitle : 'Vui lòng nhập tên báo giá'}
                  </h2>
                )}
                <div className="qc-workspace-header-title">
                  <strong>{quote.quoteNumber}</strong>
                  <span className="qc-workspace-version-badge">V{quote.versionNumber || 1}</span>
                  <span className={`qc-badge ${status.className}`}>{status.label}</span>
                </div>
                <div className="qc-workspace-header-sub">
                  Cập nhật lần cuối {relativeTime(quote.updatedAt || quote.createdAt)}
                </div>
              </>
            ) : (
              // "Presale không làm phần thương mại" (feedback 2026-09-24, kem
              // screenshot) - "Tiêu đề báo giá" (draftTitle -> data.quoteTitle,
              // xem createRequest()) la field THUONG MAI, da co quyet dinh
              // truoc do (xem comment o quickbar "Tiêu đề báo giá" phia duoi)
              // la CHUYEN sang cho Sale dien o Buoc 2 - nhung o day (luc tao
              // yeu cau, !quote) van con sot 1 input cu cho Presale tu go -
              // AN HOAN TOAN input nay (khong phai khoa/disabled), Sale se dat
              // tieu de that o quickbar Buoc 2, draftTitle rong van hop le
              // (createRequest() tu fallback "Yêu cầu hỗ trợ báo giá").
              <div className="qc-workspace-header-title qc-workspace-header-title--create">
                <span className={`qc-badge ${status.className}`}>{status.label}</span>
                <span className="qc-workspace-muted" style={{ fontSize: 13 }}>Yêu cầu hỗ trợ báo giá</span>
              </div>
            )}
          </div>

          {/* Tien trinh 3 buoc GOP CHUNG 1 hang voi tieu de+nut hanh dong tren
           * desktop (yeu cau "Header và tiến trình chung một hàng") - CHINH
           * la .qc-workspace-stages cu, chi doi VI TRI (nam trong header thay
           * vi la 1 hang rieng ben duoi) - CSS mobile @767px van an di y het
           * truoc (display:none), khong doi hanh vi mobile. */}
          <div className="qc-workspace-stages qc-workspace-header-progress">
            {/* Gop Buoc 1 (request) + Buoc 2 (technical) lam MOT bubble hien
             * thi ("Yêu cầu & Kỹ thuật") - dung 1 nguoi dien hang muc+gia von
             * cung luc, khong con hanh dong rieng giua 2 buoc DB nay nua (xem
             * createRequest). STAGE_ORDER/stage van giu nguyen 4 gia tri DB o
             * moi noi khac (permission/SLA...), CHI gop rieng phan hien thi. */}
            {([
              { key: 'request_technical' as const, label: 'Yêu cầu & Kỹ thuật', roleLabel: 'Presale', repr: (stage === 'technical' ? 'technical' : 'request') as QuoteProcessingStage },
              { key: 'pricing' as const, label: stageLabel('pricing'), roleLabel: 'Sale', repr: 'pricing' as QuoteProcessingStage },
              { key: 'review' as const, label: stageLabel('review'), roleLabel: 'Duyệt', repr: 'review' as QuoteProcessingStage },
            ]).map((s, index, arr) => {
              const currentIdx = STAGE_ORDER.indexOf(stage);
              const state: 'done' | 'current' | 'upcoming' | 'halted' = isCancelled
                ? 'halted'
                : !isDraft
                  ? 'done'
                  : s.key === 'request_technical'
                    ? (currentIdx > STAGE_ORDER.indexOf('technical') ? 'done' : 'current')
                    : stageState(s.repr);
              const owner = stageOwnerName(s.repr);
              const time = stageTimeLabel(s.repr);
              const meta = [owner, time].filter(Boolean).join(' · ');
              return (
                <div className={`qc-stagebar-step qc-stagebar-step--${state}`} key={s.key}>
                  <span className="qc-stagebar-circle">{state === 'done' ? '✓' : index + 1}</span>
                  <span className="qc-stagebar-text">
                    <span className="qc-stagebar-label">{s.label} ({s.roleLabel})</span>
                    {meta ? <span className="qc-stagebar-meta">{meta}</span> : null}
                  </span>
                  {index < arr.length - 1 ? <span className="qc-stagebar-connector" aria-hidden="true" /> : null}
                </div>
              );
            })}
          </div>

          <div className="qc-workspace-header-actions">
            {/* BUG THAT DA GAP ("xóa 3 này đi, nút tạo phiên bản chỉ hiện
             * bước đã duyệt thôi"): "Lưu"/"← Danh sách" o day TRUNG LAP 100%
             * voi cac nut cung chuc nang da co san o footer (xem
             * qc-workspace-footer - moi stage deu co "Lưu" rieng, "← Danh
             * sách" da co san khi !isDraft/khi con la ban nhap) - bo han 2
             * nut nay khoi header, chi giu nut Dong (X). "Tạo phiên bản mới"
             * TRUOC DAY luon hien (disabled+tooltip khi chua duyet) - gio
             * CHI RENDER khi that su dang o trang thai duyet
             * (!versionButtonState.disabled, dung DUNG dieu kien co san,
             * khong doan lai). */}
            {!versionButtonState.disabled ? (
              <button
                type="button"
                className="qc-btn qc-workspace-header-btn-desktop-only"
                disabled={busy}
                title={versionButtonState.tooltip}
                onClick={() => {
                  if (existingDraftVersion) {
                    void load(existingDraftVersion.id);
                  } else {
                    setVersionModalOpen(true);
                  }
                }}
              >
                <GitBranchPlus className="qc-icon" /> {versionButtonState.label}
              </button>
            ) : null}
            {/* "Lưu / Chỉnh sửa" DA CHUYEN xuong footer, dat canh nut "Bàn
             * giao" (xem qc-workspace-footer, đổi tên thành "Lưu / Bản
             * nháp") theo yeu cau moi - header gio chi con nut Dong (X).
             * Bam X hieu ngam la Huỷ, khong con nut chu "Huỷ" rieng o
             * footer nua. */}
            <button type="button" className="crm-icon-action qc-workspace-header-btn-desktop-only" aria-label="Đóng" disabled={busy} onMouseDown={markClosingIntent} onClick={requestWorkspaceClose}>
              <X className="qc-inline-icon" />
            </button>
          </div>
        </header>

        {/* Tom tat progress GON cho mobile (≤767px, CSS an tren desktop) -
         * "Bước X/3 — {label}" 1 dong duy nhat thay vi ep ca 3 buoc + connector
         * + meta nguoi phu trach vao 1 hang chat chu nho. Tinh truc tiep bang
         * JSX (khong doan qua CSS an/hien tung buoc) de chac chan dung noi
         * dung buoc hien tai. */}
        <div className="qc-stagebar-mobile-summary">
          {(() => {
            const mobileSteps = [
              { key: 'request_technical' as const, label: 'Yêu cầu & Kỹ thuật', repr: (stage === 'technical' ? 'technical' : 'request') as QuoteProcessingStage },
              { key: 'pricing' as const, label: stageLabel('pricing'), repr: 'pricing' as QuoteProcessingStage },
              { key: 'review' as const, label: stageLabel('review'), repr: 'review' as QuoteProcessingStage },
            ];
            const currentIdx = STAGE_ORDER.indexOf(stage);
            const states = mobileSteps.map(s =>
              isCancelled
                ? 'halted'
                : !isDraft
                  ? 'done'
                  : s.key === 'request_technical'
                    ? (currentIdx > STAGE_ORDER.indexOf('technical') ? 'done' : 'current')
                    : stageState(s.repr)
            );
            let activeIndex = states.findIndex(s => s === 'current');
            if (activeIndex === -1) activeIndex = states.lastIndexOf('done');
            if (activeIndex === -1) activeIndex = 0;
            return `Bước ${activeIndex + 1}/${mobileSteps.length} — ${mobileSteps[activeIndex].label}`;
          })()}
        </div>

        {/* Layout 2 cot Presale (trai) / Sale (phai) + line ngan cach tu Buoc 2
         * tro di (feedback 2026-09-25, PDF muc 6) - chi WRAP lai vi tri hien
         * thi bang CSS Grid (qc-workspace-info-strip--split), KHONG dong
         * logic/dieu kien render tung field (van y het truoc gio) de tranh
         * pha vo cac bug-fix da co san trong khu vuc nay. O Buoc 1
         * (!beyondStep1) cac wrapper nay khong co hieu ung gi (van la 1 hang
         * flex nhu cu, vi khi do cot phai gan nhu rong). */}
        <div className={`qc-workspace-info-strip${beyondStep1 ? ' qc-workspace-info-strip--split' : ''}`}>
        <div className="qc-workspace-info-strip-left">
        <div className="qc-workspace-info-strip-row">
          <div data-qc-required="customer">
            <span className="qc-workspace-info-label">Khách hàng <span className="qc-required-mark">*</span></span>
            {!quote && lockCustomer ? (
              <strong>{customers.find(c => c.id === draftCustomerId)?.label || 'Đang tải…'}</strong>
            ) : !quote ? (
              <SearchableSelect
                value={draftCustomerId}
                onChange={selectDraftCustomer}
                options={customers.map(c => customerPickerOption(c))}
                actions={[
                  { key: 'create-customer', label: '+ Tạo khách hàng mới', onSelect: () => setCustomerDrawerOpen(true), type: 'add' },
                  { key: 'manage-customers', label: 'Quản lý khách hàng', onSelect: () => window.open('/all-platform/crm/customers', '_blank', 'noopener,noreferrer'), type: 'manage' },
                ]}
                placeholder="Chọn khách hàng..."
              />
            ) : (
              // Quote da tao xong: KHONG con doi Khach hang duoc that su
              // (backend chua co API doi deal_id tren quote da ton tai) -
              // nhung van hien dang o box giong Du an/Presale/Sale (khong
              // hien nhu 1 nhan chu thuong bi khoa cung) de giao dien nhat
              // quan - dung SearchableSelect disabled voi 1 option duy nhat
              // la gia tri hien tai.
              // BUG THAT DA GAP (audit thuc te tren du lieu that, quote
              // 202609220703 "Unifarm"): truoc day o day doc thang
              // deal?.customerName - field nay o customer_leads la TEN
              // NGUOI/contact-style (vd "Phương Uyển"), KHONG phai ten cong
              // ty (xem comment o dau file/CLAUDE.md ve domain quirk nay) -
              // hien no o o "Khách hàng" (dung de la CONG TY) lam nguoc voi
              // "Người liên hệ" ben canh khi 2 field nay tinh co khac nhau.
              // Uu tien snapshot cong ty THAT da luu tren chinh quote
              // (data.customerCompanyName, dien tu luc tao - xem createRequest)
              // roi moi fallback deal.companyName/deal.customerName.
              <SearchableSelect
                value="current"
                onChange={() => {}}
                options={[{ value: 'current', label: (quote?.data?.customerCompanyName as string | undefined) || deal?.companyName || deal?.customerName || 'Chưa gắn cơ hội' }]}
                disabled
              />
            )}
            {requiredFieldErrors.customer ? <p className="qc-field-error">{requiredFieldErrors.customer}</p> : null}
          </div>
          {/* Buoc 1 (!beyondStep1): dealField ("Dự án") + quoteFormField
           * ("Mẫu báo giá") dat CHUNG 1 hang grid voi Khach hang -> 3 box
           * ngan gon canh nhau (feedback 2026-09-25 "ở bước 1 nên chia lại
           * làm 3 box ngắn cho đẹp"), thay vi xep chong day tung box nhu
           * truoc. */}
          {!beyondStep1 ? dealField : null}
          {/* Mẫu báo giá là phần thương mại của Sale: CHỈ hiện từ Bước 2 (beyondStep1),
           * KHÔNG hiện ở Bước 1 kể cả sau khi lưu nháp (feedback 2026-10-04). */}
        </div>
        {/* Buoc 2+ (beyondStep1): dealField ("Cơ hội CRM") VAN la field
         * Presale da dien tu Buoc 1 (chi doi CHU hien thi, gia tri/quyen so
         * huu khong doi) - o cot trai (Presale) cung Khach hang nhung XEP
         * CHONG ben duoi (box tren box duoi), KHONG chung 1 hang grid nua vi
         * luc nay cot trai chi con 2 box, khong can ep hang ngang (feedback
         * 2026-09-25: "nho la co 2 box thuoc buoc 1" - Khach hang + Co hoi
         * CRM la 2 box do). */}
        {beyondStep1 ? dealField : null}
        </div>
        <div className="qc-workspace-info-strip-right">
        <div className="qc-workspace-info-strip-row">
          {/* "Người liên hệ" la thong tin hien tren ban khach (PDF) - thuoc
           * phase thuong mai cua Sale, KHONG con la trach nhiem Presale luc
           * tao yeu cau (feedback 2026-09-25 "presale bỏ luôn chỗ người liên
           * hệ, này phase của sale") - AN HOAN TOAN khoi Buoc 1 (khong render,
           * khong con bat buoc), CHI hien tu Buoc 2 (Sale, beyondStep1) tro
           * di, dung chung dieu kien voi Đơn vị phát hành ngay ben duoi. */}
          {beyondStep1 ? (
          <div data-qc-required="contact">
            <span className="qc-workspace-info-label">Người liên hệ <span className="qc-required-mark">*</span></span>
            {!quote ? (
              <SearchableSelect
                value={draftContactId}
                onChange={selectDraftContact}
                disabled={!draftCustomerId || contactsLoading}
                loading={contactsLoading}
                options={contacts.map(c => ({
                  value: c.id,
                  label: `${c.name}${c.is_primary ? ' · Chính' : ''}${c.position || c.position_label_snapshot ? ` (${c.position || c.position_label_snapshot})` : ''}`,
                }))}
                placeholder={!draftCustomerId ? 'Chọn khách hàng trước' : contactsLoadedFor === draftCustomerId && contacts.length === 0 ? 'Khách hàng chưa có người liên hệ' : 'Chọn người liên hệ...'}
                emptyText="Khách hàng này chưa có Người liên hệ nào."
                actions={draftCustomerId ? [
                  { key: 'create-contact', label: '+ Tạo người liên hệ mới', onSelect: openCreateContact, type: 'add' },
                ] : []}
              />
            ) : (
              <SearchableSelect
                value="current"
                onChange={() => {}}
                options={[{ value: 'current', label: draftRecipientFields.customerRecipient || 'Đã lưu' }]}
                disabled
              />
            )}
            {requiredFieldErrors.contact ? <p className="qc-field-error">{requiredFieldErrors.contact}</p> : null}
          </div>
          ) : null}
          {/* dealField/quoteFormField cho Buoc 1 da chuyen sang cot trai (cung
           * hang voi Khach hang, xem qc-workspace-info-strip-left) de duoc "3
           * box ngan" 1 hang thay vi xep chong (feedback 2026-09-25). */}
          {/* "Presale không làm phần thương mại" (feedback 2026-09-24, kem
           * screenshot - "ẩn đi luôn, không xem được, KHÔNG phải khoá"): Đơn
           * vị phát hành CHI hien tu Buoc 2 (Sale, pricingStageOk) tro di -
           * AN HOAN TOAN (khong render, khong phai disabled) luc Presale tao
           * yeu cau hoac con o Buoc 1 (request/technical), dung chung
           * beyondStep1 voi Dự án/Loại báo giá/Kế hoạch thanh toán. TRUOC DAY
           * co hien 1 tom tat disabled cho ca 2 truong hop nay - da bo, vi
           * yeu cau ro rang la AN, khong phai khoa+hien preview. */}
          {beyondStep1 ? (
            <div data-qc-required="issuerCompany">
              <span className="qc-workspace-info-label">Đơn vị phát hành <span className="qc-required-mark">*</span></span>
              {isDraft && canEdit && pricingStageOk ? (
                <SearchableSelect
                  // Mac dinh hien "MARKEE AI" (effectiveIssuerCompany, xem noi
                  // dinh nghia) khi quote chua tung gan issuerCompanyId - CHI
                  // la mac dinh HIEN THI, chua ghi xuong DB cho toi khi Sale
                  // thuc su bam chon (onChange) - tranh am tham gan issuer
                  // ma khong ai bam gi ca.
                  value={quote?.issuerCompanyId || effectiveIssuerCompany?.id || ''}
                  onChange={value => { if (value) void updateQuoteIssuerCompany(value); }}
                  options={issuerCompanies.map(company => ({ value: company.id, label: company.brandName || company.legalName }))}
                  placeholder="Chọn đơn vị phát hành..."
                  hideClearOption
                />
              ) : (
                <SearchableSelect
                  value="current"
                  onChange={() => {}}
                  options={[{ value: 'current', label: effectiveIssuerCompany?.brandName || effectiveIssuerCompany?.legalName || 'Chưa chọn' }]}
                  disabled
                />
              )}
              {requiredFieldErrors.issuerCompany ? <p className="qc-field-error">{requiredFieldErrors.issuerCompany}</p> : null}
            </div>
          ) : null}
        </div>
        {/* Hang 2 (Du an/Mau bao gia loi/Loai bao gia/Hieu luc den) - o Buoc 1
         * (Presale, chua beyondStep1) hang nay thuong RONG hoan toan (moi field
         * deu an) - bo qua render de khong con 1 khoang gap 6px thua giua 2
         * hang (feedback "3 cai de chung 1 hang, dung de duoi vay nua"). */}
        {(!quote && lockProject) || Boolean(quote) || (!quote && quoteForms.length > 0 && !draftFormId && !defaultFormId) || quote?.validUntil ? (
        <div className="qc-workspace-info-strip-row">
          {/* "Presale không làm phần thương mại" (feedback 2026-09-24, kem
           * screenshot - "ẩn đi luôn, không xem được, KHÔNG phải khoá"): Dự
           * án CHI hien tu Buoc 2 (Sale, beyondStep1) tro di - AN HOAN TOAN
           * (khong render) luc Presale tao yeu cau hoac con o Buoc 1. Truong
           * hop lockProject (tao tu Project card) van hien READ-ONLY - do la
           * NGU CANH duoc chon san TRUOC khi Presale bat dau, khong phai
           * Presale tu chon nen khong thuoc dien phai an. Bat buoc (*) +
           * validate truoc khi gui duyet - xem requiredFieldErrors.project va
           * handoffPricingToReview(). */}
          {(!quote && lockProject) || beyondStep1 ? (
            <div data-qc-required="project">
              <span className="qc-workspace-info-label">Dự án <span className="qc-required-mark">*</span></span>
              {!quote && lockProject ? (
                <strong>
                  {(() => {
                    const found = (projects || []).find(p => p.id === draftProjectId);
                    return found ? `${found.projectCode} · ${found.name}` : 'Đang tải…';
                  })()}
                </strong>
              ) : isDraft && canEdit && pricingStageOk ? (
                !effectiveCustomerIdForProjects ? (
                  <span className="qc-workspace-muted" style={{ fontSize: 12 }}>Cơ hội chưa gắn hồ sơ khách hàng</span>
                ) : projects === null ? (
                  <span className="qc-workspace-muted" style={{ fontSize: 12 }}>Đang tải…</span>
                ) : (
                  <SearchableSelect
                    value={quote?.projectId || ''}
                    onChange={value => {
                      if (value === CREATE_NEW_PROJECT_OPTION) {
                        setProjectModalOpen(true);
                        return;
                      }
                      if (value) clearRequiredError('project');
                      void updateQuoteProject(value);
                    }}
                    // BUG THAT DA GAP ("lặp 2 chữ Chưa thuộc dự án"): SearchableSelect
                    // TU render san 1 nut "clear" o dau danh sach dung chinh
                    // `placeholder` lam nhan (xem SearchableSelect.tsx) - truoc day
                    // options con khai bao THEM 1 dong { value: '', label: 'Chưa
                    // thuộc dự án' } giong het, thanh ra hien 2 dong trung nhau.
                    // Chi can placeholder, KHONG khai bao lai value='' trong options.
                    options={[
                      { value: CREATE_NEW_PROJECT_OPTION, label: '+ Tạo dự án mới…' },
                      ...projects.map(p => ({ value: p.id, label: `${p.projectCode} · ${p.name}` })),
                    ]}
                    placeholder="Chưa thuộc dự án"
                    hideClearOption
                  />
                )
              ) : (
                <SearchableSelect
                  value="current"
                  onChange={() => {}}
                  options={[{
                    value: 'current',
                    label: (() => {
                      const found = (projects || []).find(p => p.id === quote?.projectId);
                      return found ? `${found.projectCode} · ${found.name}` : quote?.projectId ? 'Đang tải…' : 'Chưa chọn';
                    })(),
                  }]}
                  disabled
                />
              )}
              {requiredFieldErrors.project ? <p className="qc-field-error">{requiredFieldErrors.project}</p> : null}
            </div>
          ) : null}
          {/* dealField ("Cơ hội CRM") da chuyen sang cot trai (Presale) o tren -
           * xem qc-workspace-info-strip-left, khong con render o day nua. */}
          {/* "Presale không làm phần thương mại" (feedback) - Mẫu báo giá
           * cung la field thuong mai, AN het khoi Presale luc tao yeu cau
           * (!quote) - draftFormId van tu dien ngam qua defaultFormId (xem
           * effect dong ~1070). Van giu 1 khung "form" cho focusFirstRequiredError
           * neu he thong chua cau hinh mau mac dinh nao (loi that, khong phai
           * Presale quen chon). */}
          {!quote && quoteForms.length > 0 && !draftFormId && !defaultFormId ? (
            <div data-qc-required="form">
              <span className="qc-workspace-info-label">Mẫu báo giá</span>
              <p className="qc-field-error">Hệ thống chưa có mẫu báo giá mặc định — liên hệ Admin cấu hình trước khi tạo yêu cầu.</p>
              {requiredFieldErrors.form ? <p className="qc-field-error">{requiredFieldErrors.form}</p> : null}
            </div>
          ) : null}
          {/* "Sale vẫn chọn được mẫu báo giá chứ, ... vẫn có thể đổi được"
           * (feedback 2026-09-24) - quote DA TON TAI (Buoc 2/3) truoc gio
           * KHONG hien ten mau bao gia dang dung o dau ca. Gio hien 1 dropdown
           * THAT SU chon duoc tu do (updateQuoteFormId, doc lap voi auto-fill
           * "an theo" Don vi phat hanh o updateQuoteIssuerCompany) - auto-fill
           * chi la GOI Y mac dinh luc doi issuer, Sale van doi tay lai duoc
           * sang bat ky mau nao khac binh thuong. O Buoc 1 field nay chuyen
           * sang cot trai (xem qc-workspace-info-strip-left) nen o day CHI
           * render tu Buoc 2 (beyondStep1) tro di, tranh hien 2 lan. */}
          {beyondStep1 ? quoteFormField : null}
          {/* "Presale không làm phần thương mại" (feedback 2026-09-24, kem
           * screenshot - "ẩn đi luôn, không xem được, KHÔNG phải khoá"): AN
           * HOAN TOAN khoi Presale (khong render) luc tao yeu cau hoac con o
           * Buoc 1, dung chung beyondStep1 voi Dự án/Đơn vị phát hành/Kế
           * hoạch thanh toán - CHI hien tu Buoc 2 (Sale) tro di. */}
          {beyondStep1 ? (
          <div
            tabIndex={-1}
            onBlur={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setQuoteTypeDropdownOpen(false);
            }}
            style={{ position: 'relative' }}
          >
            <span className="qc-workspace-info-label">Loại báo giá</span>
            <div
              className={`qc-quote-type-control${canEditQuoteType ? ' qc-quote-type-control--editable' : ''}`}
              onClick={() => canEditQuoteType && setQuoteTypeDropdownOpen(v => !v)}
            >
              {currentQuoteTypeCodes.length === 0 ? (
                <span className="qc-workspace-muted" style={{ fontSize: 12 }}>Chọn loại báo giá...</span>
              ) : (
                <div className="qc-quote-type-chips">
                  {currentQuoteTypeCodes.map(code => (
                    <span key={code} className="qc-quote-type-chip">
                      {quoteTypeLabel(code)}
                      {canEditQuoteType ? (
                        <button
                          type="button"
                          aria-label={`Bỏ chọn ${quoteTypeLabel(code)}`}
                          onClick={e => { e.stopPropagation(); toggleQuoteTypeCode(code); }}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {quoteTypeDropdownOpen && canEditQuoteType ? (
              <div className="qc-quote-type-dropdown">
                <input
                  autoFocus
                  className="qc-cell-input"
                  placeholder="Tìm loại báo giá..."
                  value={quoteTypeSearch}
                  onChange={e => setQuoteTypeSearch(e.target.value)}
                />
                <div className="qc-quote-type-dropdown-list">
                  {quoteTypeOptions
                    .filter(o => o.label.toLowerCase().includes(quoteTypeSearch.trim().toLowerCase()))
                    .map(o => (
                      <label key={o.value} className="qc-quote-type-option">
                        <input type="checkbox" checked={currentQuoteTypeCodes.includes(o.value)} onChange={() => toggleQuoteTypeCode(o.value)} />
                        {o.label}
                      </label>
                    ))}
                  {quoteTypeOptions.length === 0 ? (
                    <div className="qc-workspace-muted" style={{ fontSize: 12, padding: 8 }}>
                      Chưa có Loại báo giá nào trong Danh mục CRM.
                    </div>
                  ) : null}
                  <div className="crm-searchable-select-actions">
                    <div className="crm-searchable-select-divider" />
                    <button type="button" className="crm-searchable-select-action" onClick={() => { setQuoteTypeDropdownOpen(false); setQuoteTypeQuickAddOpen(true); }}>
                      + Thêm loại báo giá
                    </button>
                    <button type="button" className="crm-searchable-select-action" onClick={() => { setQuoteTypeDropdownOpen(false); setQuoteTypeManageOpen(true); }}>
                      Quản lý loại báo giá
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
          ) : null}
          {/* Presale/Sale/SLA DA CHUYEN sang sidebar (card "Phân công & SLA",
           * xem <aside className="qc-workspace-side"> ben duoi) theo yeu cau
           * rieng "Phân công & SLA để bên sidebar luôn" - KHONG con nam
           * trong info-strip hang 2 nua, chi con "Loại báo giá"/"Hiệu lực
           * đến" o day. */}
          {quote?.validUntil ? (
            <div>
              <span className="qc-workspace-info-label">Hiệu lực đến</span>
              <strong>{formatDate(quote.validUntil)}</strong>
            </div>
          ) : null}
        </div>
        ) : null}
        </div>
        </div>

        <div className="qc-workspace-body" ref={workspaceBodyRef}>
          <div className="qc-workspace-main">
            {!quote || isDraft ? (
              // Gop Buoc 1+2: quote co the da duoc tu dong tao ngam (xem
              // createRequest()) ngay khi dang go - KHONG duoc chuyen sang
              // dang "xem tom tat + bam Chinh sua" chi vi da co quote, Sale
              // van dang cam nhan "con o Buoc 1" nen phai giu dung 1 kieu
              // giao dien go truc tiep (khong toggle) xuyen suot. Khi quote
              // da ton tai, doi sang doc/ghi tu editSummary/editScope/
              // editExpectedProducts (da co san co che dong bo + luu qua
              // saveScopeSummary() - xem effect [quote?.id] o tren) thay vi
              // draftSummary/draftScope (chi la buffer cuc bo truoc khi tao).
              <details
                className="qc-workspace-card qc-workspace-collapsible-card"
                data-qc-anchor="scope"
                data-testid="qc-scope-card"
                open={scopeCardOpen}
                onToggle={event => setScopeCardOpen((event.target as HTMLDetailsElement).open)}
              >
                <summary className="qc-workspace-card-head qc-workspace-collapsible-summary">
                  <h3 data-testid="qc-scope-card-title">Yêu cầu &amp; phạm vi công việc</h3>
                  <span className="qc-workspace-collapsible-hint">{scopeCardOpen ? '(bấm để thu gọn)' : '(bấm để xem)'}</span>
                  {autofillMessage ? <span className="qc-workspace-autofill-toast">{autofillMessage}</span> : null}
                </summary>
                <div className="qc-workspace-request-form">
                  <div className="qc-workspace-request-form-cols">
                    <label>
                      <span className="qc-workspace-info-label">Tóm tắt nhu cầu của khách</span>
                      <textarea
                        className="qc-workspace-handoff-note"
                        rows={3}
                        disabled={quote ? !canEdit : false}
                        value={quote ? editSummary : draftSummary}
                        onChange={event => (quote ? setEditSummary : setDraftSummary)(event.target.value)}
                        onBlur={quote ? () => void saveScopeSummary() : undefined}
                        placeholder={draftDealId ? 'Cơ hội chưa có mô tả nhu cầu — tự nhập tại đây.' : 'Khách cần gì, bối cảnh yêu cầu...'}
                      />
                    </label>
                    <label>
                      <span className="qc-workspace-info-label">Mô tả scope / yêu cầu cần estimate</span>
                      <textarea
                        className="qc-workspace-handoff-note"
                        rows={3}
                        disabled={quote ? !canEdit : false}
                        value={quote ? editScope : draftScope}
                        onChange={event => (quote ? setEditScope : setDraftScope)(event.target.value)}
                        onBlur={quote ? () => void saveScopeSummary() : undefined}
                        placeholder="Phạm vi công việc cần kỹ thuật estimate..."
                      />
                    </label>
                  </div>
                  <details className="qc-workspace-request-more">
                    <summary>Sản phẩm dự kiến / Ghi chú nội bộ (tuỳ chọn)</summary>
                    <label>
                      <span className="qc-workspace-info-label">Sản phẩm / dịch vụ dự kiến (nếu có)</span>
                      <input
                        type="text"
                        className="crm-input"
                        disabled={quote ? !canEdit : false}
                        value={quote ? editExpectedProducts : draftExpectedProducts}
                        onChange={event => (quote ? setEditExpectedProducts : setDraftExpectedProducts)(event.target.value)}
                        onBlur={quote ? () => void saveScopeSummary() : undefined}
                        placeholder={draftDealId ? 'Chưa có sản phẩm/dịch vụ — tự nhập tại đây.' : 'Ví dụ: Gói VPS Cloud, dịch vụ tư vấn...'}
                      />
                    </label>
                    {!quote ? (
                      <label>
                        <span className="qc-workspace-info-label">Ghi chú nội bộ (không hiện cho khách)</span>
                        <textarea className="qc-workspace-handoff-note" rows={2} value={draftInternalNote} onChange={event => setDraftInternalNote(event.target.value)} placeholder="Ghi chú riêng cho đội xử lý..." />
                      </label>
                    ) : null}
                    <p className="qc-workspace-note">Chưa hỗ trợ tệp đính kèm.</p>
                  </details>
                </div>
              </details>
            ) : !isDraft ? (
              <>
                {(() => {
                  const project = (projects || []).find(p => p.id === quote.projectId);
                  const techName = quote.technicalOwnerId ? nameFor(quote.technicalOwnerId) : null;
                  const saleName = quote.quoteOwnerId ? nameFor(quote.quoteOwnerId) : null;
                  const sla = computeQuoteSla({ slaDueAt: quote.slaDueAt, completedAt: quote.completedAt, sentAt: quote.sentAt });
                  const missingLinks: string[] = [];
                  if (!deal) missingLinks.push('Chưa gắn khách hàng');
                  if (!project) missingLinks.push('Chưa thuộc dự án');
                  if (!deal) missingLinks.push('Chưa gắn cơ hội');
                  if (!quote.slaDueAt) missingLinks.push('Chưa đặt SLA');
                  return (
                    <>
                      <div className="qc-workspace-card">
                        <div className="qc-workspace-card-head">
                          <h3>Bản tóm tắt báo giá</h3>
                          <span className="qc-badge qc-badge-neutral">Version đã khoá</span>
                        </div>
                        <div className="qc-summary-grid">
                          <div><span className="qc-workspace-info-label">Khách hàng</span><strong>{deal?.customerName || 'Chưa gắn khách hàng'}</strong></div>
                          <div><span className="qc-workspace-info-label">Dự án</span><strong>{project ? `${project.projectCode} · ${project.name}` : 'Chưa thuộc dự án'}</strong></div>
                          <div><span className="qc-workspace-info-label">Cơ hội CRM</span><strong>{opportunityDisplayName || (deal ? 'Cơ hội đã chọn' : 'Chưa gắn cơ hội')}</strong></div>
                          <div><span className="qc-workspace-info-label">Presale phụ trách</span><strong>{techName || 'Chưa gán'}</strong></div>
                          <div><span className="qc-workspace-info-label">Sale phụ trách</span><strong>{saleName || 'Chưa gán'}</strong></div>
                          <div><span className="qc-workspace-info-label">SLA</span><strong>{quote.slaDueAt ? formatDate(quote.slaDueAt) : 'Chưa đặt SLA'}</strong></div>
                          <div><span className="qc-workspace-info-label">Người duyệt</span><strong>{quote.approvedById ? nameFor(quote.approvedById) : 'Chưa duyệt'}</strong></div>
                          <div><span className="qc-workspace-info-label">Ngày duyệt</span><strong>{quote.approvedAt ? formatDate(quote.approvedAt) : '—'}</strong></div>
                        </div>
                        {missingLinks.length > 0 ? (
                          <div className="qc-workspace-note-box qc-workspace-note-box--warn">
                            <strong>Thông tin liên kết chưa đầy đủ</strong>
                            <ul>{missingLinks.map(m => <li key={m}>{m}</li>)}</ul>
                            <p>Phiên bản đã duyệt nên không thể sửa trực tiếp. Tạo phiên bản mới để bổ sung thông tin.</p>
                          </div>
                        ) : null}
                        {/* Hợp đồng gắn với báo giá đã duyệt này (feedback
                         * 2026-09-25, PDF mục 7) - chỉ hiện khi có ít nhất 1
                         * hợp đồng chọn "Thuộc báo giá nào" = báo giá này. */}
                        {linkedContracts.length > 0 ? (
                          <div className="qc-workspace-note-box">
                            <strong>Hợp đồng đã gắn với báo giá này</strong>
                            <ul>
                              {linkedContracts.map(c => (
                                <li key={c.id}>
                                  {/* Bam vao xem hop dong trong 1 cua so (modal) -
                                   * rut gon nhan (chi con "Xem hợp đồng" + so
                                   * hop dong/ten, bo trang thai+ngay ky vi da
                                   * xem duoc trong modal), doi sang mau do
                                   * chinh cua app (--color-primary) thay vi
                                   * xanh duong (feedback 2026-09-25). */}
                                  {/* "Xem hợp đồng" = mở LINK/FILE hợp đồng thật đã lưu trên Contract (contracts.file_url) ở tab mới; không có link thì báo rõ,
                                   * không mở popup chi tiết hợp đồng (popup ContractDetailPage vẫn giữ trong code, chưa dùng cho CTA này). */}
                                  {c.fileUrl ? (
                                    <a className="qc-btn qc-inline-link-btn" href={c.fileUrl} target="_blank" rel="noopener noreferrer">
                                      <Eye className="qc-icon" />
                                      Xem hợp đồng {c.contractNumber || c.title}
                                    </a>
                                  ) : (
                                    <span className="qc-btn qc-inline-link-btn" style={{ opacity: 0.7, cursor: 'default' }}>
                                      {c.contractNumber || c.title} — Chưa có link hợp đồng
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </div>

                      {/* Card "Hạng mục & giá khách" (QuoteDocumentRenderer
                       * rut gon) DA BO - yeu cau ro rang "XÓA NÀY Ở BƯỚC 3
                       * ĐI": trung lap 100% voi bang "Hạng mục & cấu trúc
                       * giá" that (interactive, ngay ben duoi) - quote da
                       * khoa van hien dung bang do (chi READ-ONLY qua
                       * canEdit/isDraft), khong can renderer rut gon rieng
                       * cho cung 1 du lieu. */}
                    </>
                  );
                })()}
              </>
            ) : null}
            <div
              className={`qc-workspace-card qc-workspace-items-card${itemsFullscreen ? ' qc-workspace-items-card--fullscreen' : ''}`}
              data-qc-anchor="items"
              data-qc-required="items"
            >
              <div className="qc-workspace-card-head qc-workspace-items-card-head">
                <div className="qc-workspace-items-card-head-title">
                  <h3>Hạng mục &amp; cấu trúc giá <span className="qc-required-mark">*</span></h3>
                  <span className="qc-row-sub">
                    {canEditCostCells && !canEditPricingCells
                      ? 'Bạn sửa được Giá vốn · Giá bán do Sale phụ trách nhập'
                      : canEditPricingCells && !canEditCostCells
                      ? 'Bạn sửa được Giá bán · Giá vốn do Presale phụ trách nhập (khoá)'
                      : canEditCostCells && canEditPricingCells
                      ? 'Bạn sửa được cả Giá vốn và Giá bán'
                      : 'Chỉ xem — không có quyền sửa hạng mục này'}
                  </span>
                  <span className="qc-currency-switch" role="group" aria-label="Tiền tệ báo giá" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <span className="qc-row-sub">Tiền tệ:</span>
                    {canSwitchQuoteCurrency ? (
                      (['VND', 'USD'] as const).map(code => (
                        <button
                          key={code}
                          type="button"
                          className={`qc-mini-btn${workspaceCurrency === code ? ' qc-mini-btn-active' : ''}`}
                          aria-pressed={workspaceCurrency === code}
                          disabled={busy}
                          onClick={() => requestCurrencyChange(code)}
                        >
                          {code}
                        </button>
                      ))
                    ) : (
                      <strong>{workspaceCurrency}</strong>
                    )}
                    {workspaceCurrency === 'USD' && workspaceExchangeRate ? (
                      <span className="qc-row-sub">1 USD = {workspaceExchangeRate.toLocaleString('vi-VN')} VND (tỷ giá đã chốt cho báo giá này)</span>
                    ) : null}
                  </span>
                  <span className="qc-currency-switch" role="group" aria-label="Cách tính VAT" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <span className="qc-row-sub">VAT:</span>
                    {canSwitchPriceMode ? (
                      ([
                        { value: 'exclusive' as const, label: 'Giá chưa gồm VAT' },
                        { value: 'inclusive' as const, label: 'Giá đã gồm VAT' },
                      ]).map(opt => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`qc-mini-btn${workspacePriceMode === opt.value ? ' qc-mini-btn-active' : ''}`}
                          aria-pressed={workspacePriceMode === opt.value}
                          disabled={busy}
                          onClick={() => requestPriceModeChange(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))
                    ) : (
                      <strong>{workspacePriceMode === 'inclusive' ? 'Giá đã gồm VAT' : 'Giá chưa gồm VAT'}</strong>
                    )}
                  </span>
                </div>
                {/* "markup /margin cho 1 dòng với hạng mục di" - yeu cau rieng
                 * dat thanh Markup nhanh/Margin muc tieu CUNG 1 hang voi
                 * tieu de "Hạng mục & cấu trúc giá" (thay vi 1 hang rieng
                 * ben duoi) - chuyen nguyen khoi vao day, .qc-workspace-
                 * card-head da la flex justify-content:space-between nen tu
                 * nam ben phai tieu de; man hep tu xuong dong (flex-wrap:wrap
                 * da co san o .qc-workspace-items-card-head). */}
                {canEditPricingCells && isDraft ? (
                <div className="qc-workspace-quickbar qc-workspace-pricing-bar">
                    <div className="qc-pricing-group">
                      <span className="qc-workspace-info-label qc-qb-row-label">Markup</span>
                      {[30].map(pct => (
                        <button
                          key={pct}
                          type="button"
                          className={`qc-mini-btn${lastAppliedMarkupPct === pct ? ' qc-mini-btn-active' : ''}`}
                          disabled={busy}
                          onClick={() => applyQuickMarkup(pct)}
                        >
                          +{pct}%
                        </button>
                      ))}
                      <label className="qc-workspace-quickbar-field">
                        Tuỳ chỉnh
                        <input
                          type="number"
                          className="qc-workspace-quickbar-input"
                          value={markupCustomInput}
                          onChange={event => setMarkupCustomInput(event.target.value)}
                          placeholder="vd 40"
                        />
                        %
                      </label>
                      <button
                        type="button"
                        className="qc-mini-btn"
                        disabled={busy || markupCustomInput.trim() === '' || !Number.isFinite(Number(markupCustomInput)) || !isValidMarkupPercent(Number(markupCustomInput))}
                        title="Áp Markup tuỳ chỉnh cho toàn bộ hạng mục có giá vốn hợp lệ"
                        onClick={() => applyCustomMarkup(Number(markupCustomInput))}
                      >
                        Áp dụng
                      </button>
                    </div>
                    <span className="qc-workspace-quickbar-sep" aria-hidden="true" />
                    <div className="qc-pricing-group">
                      <span className="qc-workspace-info-label qc-qb-row-label">Margin mục tiêu</span>
                      {[30].map(pct => (
                        <button
                          key={pct}
                          type="button"
                          className={`qc-mini-btn${lastAppliedMarginPct === pct ? ' qc-mini-btn-active' : ''}`}
                          disabled={busy}
                          title="Áp ngay cho toàn bộ hạng mục có giá vốn hợp lệ"
                          onClick={() => applyTargetMargin(pct)}
                        >
                          {pct}%
                        </button>
                      ))}
                      <label className="qc-workspace-quickbar-field">
                        Tuỳ chỉnh
                        <input
                          type="number"
                          className="qc-workspace-quickbar-input"
                          value={marginCustomInput}
                          onChange={event => setMarginCustomInput(event.target.value)}
                          placeholder="vd 22"
                        />
                        %
                      </label>
                      <button
                        type="button"
                        className="qc-mini-btn"
                        disabled={busy || marginCustomInput.trim() === '' || !Number.isFinite(Number(marginCustomInput)) || Number(marginCustomInput) < 0 || Number(marginCustomInput) >= 100}
                        title="Áp Margin tuỳ chỉnh cho toàn bộ hạng mục có giá vốn hợp lệ"
                        onClick={() => applyTargetMargin(Number(marginCustomInput))}
                      >
                        Áp dụng
                      </button>
                    </div>
                    <span className="qc-qb-margin-hint" title="Ngưỡng tham chiếu, không tự động chặn">Ngưỡng margin tham chiếu: 20%</span>
                </div>
                ) : null}
                <button
                  type="button"
                  className="qc-mini-btn qc-workspace-items-fullscreen-btn"
                  onClick={() => setItemsFullscreen(value => !value)}
                  title={itemsFullscreen ? 'Thu nhỏ bảng hạng mục' : 'Phóng to bảng hạng mục'}
                  aria-label={itemsFullscreen ? 'Thu nhỏ bảng hạng mục' : 'Phóng to bảng hạng mục'}
                >
                  {itemsFullscreen ? <Minimize2 className="qc-inline-icon" /> : <Maximize2 className="qc-inline-icon" />}
                  <span>{itemsFullscreen ? 'Thu nhỏ' : 'Phóng to'}</span>
                </button>
                {canEdit && isDraft && !isLockedForReview && selectedDiscountCount > 0 ? (
                  <button
                    type="button"
                    className="qc-mini-btn qc-mini-btn-danger"
                    onClick={removeSelectedItemRows}
                    title={`Xóa ${selectedDiscountCount} hạng mục đã chọn`}
                  >
                    <Trash2 className="qc-inline-icon" />
                    <span>Xóa {selectedDiscountCount} hạng mục</span>
                  </button>
                ) : null}
              </div>
              {requiredFieldErrors.items ? <p className="qc-field-error qc-field-error--card">{requiredFieldErrors.items}</p> : null}

              {/* (Redesign Buoc 1) Preview gon "Thông tin hiển thị trên báo
               * giá" - thay 3 o input tho truoc day (D2). Che do TAO MOI
               * (!quote): sua qua popover chi ghi local state (draftRecipientFields),
               * chua co quote that de goi persistRecipientField.
               * Feedback 2026-11-04 "dù duyệt hay chưa duyệt vẫn cho sửa" -
               * BO dieu kien isDraft/!isLockedForReview (truoc day chi cho
               * sua luc con draft, da duyet/khoa thi an han) - day la field
               * SNAPSHOT HIEN THI thuan tuy (Kinh gui/Nguoi lien he/SDT/
               * Email), KHONG dung chung/anh huong gia/hang muc/trang thai
               * duyet nen khong can khoa theo isLockedForReview nhu cac
               * truong gia. Chi con giu `canEdit` (quyen ghi deal/duyet).
               * Feedback 2026-09-25 "chuyển qua bước 2 mới làm được, ẩn cái
               * ở bước 1 đi" - AN HOAN TOAN o Buoc 1 (!beyondStep1, ke ca
               * !quote luc tao moi), dung chung dieu kien voi Nguoi lien
               * he/Don vi phat hanh (phase thuong mai cua Sale). */}
              {beyondStep1 && canEdit ? (
                <RecipientInfoCard
                  recipient={draftRecipientFields}
                  fields={[...customerInfoFields, ...SELLER_CONTACT_FIELDS]}
                  editable
                  onSave={next => {
                    setDraftRecipientFields(next);
                    if (quote) {
                      Object.keys(next).forEach(key => {
                        if (next[key] !== draftRecipientFields[key]) persistRecipientField(key, next[key]);
                      });
                    }
                  }}
                />
              ) : null}

              {canEditCostCells && isDraft && itemsDraft.length > 0 && itemsMissingCost.length > 0 ? (
                <div className="qc-workspace-warning-banner">
                  Còn {itemsMissingCost.length}/{itemsDraft.length} hạng mục chưa nhập giá vốn hoặc chưa đánh dấu &quot;Không áp dụng giá vốn&quot; — cần bổ sung trước khi bàn giao.
                </div>
              ) : null}
              {/* Bang THONG NHAT: Cost (Presale) + Pricing (Sale) tren CUNG 1
                  dong, khong con tab rieng - dung yeu cau "Sale phai doi chieu
                  duoc cost va markup cung dong". overflow-x rieng cho bang
                  (khong lam vo trang) - xem .qc-table-wrap trong quote-center.css. */}
              <div className="qc-table-wrap qc-workspace-items-scroll">
                <table className={`qc-linked-table qc-workspace-items-table qc-workspace-items-table--unified${itemsDraft.length > 0 ? ' qc-workspace-items-table--has-rows' : ''}`}>
                  {/* BUG THAT DA GAP ("Margin bi cat '23....', cot Thao tac
                   * troi ra ngoai bang"): width % qua nth-child KHONG dang
                   * tin cay duoi table-layout:fixed khi noi dung 1 cell (vd
                   * 2 nut icon +/⋮ trong Thao tac) co kich thuoc PIXEL toi
                   * thieu lon hon % da phan, khien ca hang vuot qua container
                   * - .qc-workspace-items-scroll dang overflow-x:hidden nen
                   * PHAN VUOT bi cat mat thay vi cuon, dung ngay cot cuoi
                   * (Margin/Thao tac). Dung <colgroup> voi PX CO DINH cho moi
                   * cot hep/co dinh (DVT/SL/Gia von/Cost tong/Markup/Gia
                   * khach/Thanh tien/Margin/Thao tac) + de rieng "Hạng mục"
                   * KHONG khai bao width - day la cach table-layout:fixed
                   * tin cay nhat (dung chuan CSS: cot khong khai bao width se
                   * tu chia het phan con lai), khong con phu thuoc content
                   * "vua khit" % duoc gan tren th/td nua.
                   * (A1, phien sau) "Hạng mục"/"Mô tả" van qua hep de doc noi
                   * dung dai that (yeu cau rieng) - chuyen 2 cot nay SANG PX
                   * CO DINH luon (thay vi de trong/tu chia deu nhu truoc),
                   * dung nguyen tac PX co dinh CHUNG voi cac cot con lai o
                   * tren, tranh 2 cot bi chia deu 50/50 khong theo y muon.
                   * qc-workspace-items-table--unified.min-width (quote-center.css)
                   * da tang tuong ung theo tong 12 cot moi (bao gom TỶ TRỌNG).
                   * (Fix lech cot Hạng mục, phien sau A1): 210px la TONG ca
                   * cot 1 bao gom ca vung drag-handle/checkbox/STT (grid
                   * "60px 1fr" trong .qc-workspace-item-name-cell) - vung
                   * CHU THAT SU con lai chi ~146px, qua hep so voi yeu cau
                   * rieng "220px la vung noi dung ten, khong tinh drag/
                   * checkbox/STT/action". Tang tong cot len 330px (60px
                   * control + ~266px cho ten, du > 220px yeu cau) - chi doi
                   * o day, KHONG doi grid-template-columns cua
                   * .qc-workspace-item-name-cell (van "60px 1fr", 1fr tu
                   * dong nhan them do rong moi). */}
                  <colgroup>
                    <col style={{ width: '390px' }} />
                    <col style={{ width: '260px' }} />
                    <col style={{ width: '84px' }} />
                    <col style={{ width: '64px' }} />
                    <col style={{ width: '104px' }} />
                    <col style={{ width: '104px' }} />
                    <col style={{ width: '96px' }} />
                    {hasAnyBillingCycleItem ? <col style={{ width: '112px' }} /> : null}
                    <col style={{ width: '104px' }} />
                    {/* Fix (2026-11-20, "ô chữ đ bị khuất"): 76px vua du cho
                     * input %+nut doi che do khi hien "%", nhung khi item o
                     * che do 'amount' nut doi che do hien chu "đ" (shortCurrencyLabel)
                     * bi cat mat phan duoi do khong con du cho - tang len 110px
                     * (96px van bi cat - min-width tong cua table (xem
                     * .qc-workspace-items-table--unified) dang STALE, nho hon
                     * tong thuc te cac <col>, khien table-layout:fixed chia ty
                     * le NHO HON px khai bao - da dong bo lai min-width o CSS). */}
                    <col style={{ width: '110px' }} />
                    {/* Fix (2026-11-20, "2 chấm đen phía sau %" o cot VAT):
                     * nut spin len/xuong mac dinh cua input[type=number] bi ep
                     * sat o cot 70px qua hep - thu an bang CSS
                     * (-webkit-appearance:none) khong an dinh (van hien tren
                     * Chromium thuc te du rule co trong bundle), nen doi sang
                     * cach chac an da kiem chung o cot Giảm giá: tang do rong
                     * cot len 92px. */}
                    <col style={{ width: '92px' }} />
                    <col style={{ width: '104px' }} />
                    <col style={{ width: '82px' }} />
                    <col style={{ width: '84px' }} />
                    {canEdit && isDraft && !isLockedForReview ? <col style={{ width: '36px' }} /> : null}
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="qc-th-name">
                        <span className="qc-workspace-th-name-content">
                          {canEdit && isDraft && !isLockedForReview && selectableDiscountRowKeys.length > 0 ? (
                            <input
                              type="checkbox"
                              className="qc-workspace-item-select"
                              checked={selectedDiscountCount === selectableDiscountRowKeys.length}
                              ref={node => {
                                if (node) node.indeterminate = selectedDiscountCount > 0 && selectedDiscountCount < selectableDiscountRowKeys.length;
                              }}
                              title="Chọn tất cả hạng mục"
                              aria-label="Chọn tất cả hạng mục"
                              onChange={event => toggleAllItemSelection(event.target.checked)}
                            />
                          ) : null}
                          <span>Hạng mục</span>
                        </span>
                      </th>
                      <th className="qc-th-desc">Mô tả</th>
                      <th className="qc-th-unit">ĐVT</th>
                      <th className="qc-th-money qc-th-qty">SL</th>
                      <th className="qc-th-money qc-th-cost">Giá vốn/ĐV</th>
                      <th className="qc-th-money qc-th-cost">Cost tổng</th>
                      <th className="qc-th-money qc-th-markup">Markup</th>
                      {hasAnyBillingCycleItem ? (
                        <th className="qc-th-money qc-th-billing-cycle" title="Trả theo tháng hay cam kết trả theo năm (ưu đãi) — chỉ áp dụng cho hạng mục có cấu hình cả 2 mức giá trong danh mục">Chu kỳ</th>
                      ) : null}
                      <th className="qc-th-money qc-th-markup" title="Mặc định là Giá khách/ĐV (nhân với SL). Bấm nút /ĐV ↔ Tổng ở từng dòng để đổi sang nhập Giá khách TỔNG cho cả dòng (vd trọn gói N tháng, không nhân SL) khi SL là số kỳ/tháng chứ không phải số lượng hàng hoá.">Giá khách</th>
                      <th className="qc-th-money qc-th-discount" title="Giảm giá riêng cho dòng này (% hoặc số tiền), tính trước VAT - khác với 'Giảm giá toàn báo giá' áp sau cùng trên tổng.">Giảm giá</th>
                      <th className="qc-th-money qc-th-vat" title="Thuế GTGT (%) của hạng mục — lấy theo sản phẩm khi thêm từ danh mục, để 0 nếu không có">VAT (%)</th>
                      <th className="qc-th-money qc-th-total">Thành tiền</th>
                      <th className="qc-th-money qc-th-margin-col">Margin</th>
                      {profitabilityViewAllowed ? (
                        <th className="qc-th-money qc-th-weight" title="Tỷ trọng hạng mục trên tổng giá trị báo giá">TỶ TRỌNG</th>
                      ) : (
                        <th className="qc-th-money qc-th-weight" title="Tỷ trọng hạng mục trên tổng giá trị báo giá" />
                      )}
                      {canEdit && isDraft && !isLockedForReview ? <th className="qc-th-actions qc-cell-actions--menu" aria-label="Thao tác" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {itemsDraft.length === 0 ? (
                      <tr>
                        <td colSpan={13} className="qc-empty qc-workspace-items-empty-cell">
                          {/* CHOT LAI (yeu cau moi nhat "Trả các nút thêm hạng
                           * mục xuống dưới bảng"): 3 nut Chọn từ danh mục/
                           * Thêm hạng mục/+ Mục cha da chuyen XUONG DUOI bang
                           * (xem .qc-workspace-add-row ngay sau </table>),
                           * KHONG con nam tren header khoi nua - o day CHI
                           * giu rieng "Nạp từ báo giá gần nhất" (dac thu cho
                           * trang thai rong, khong nam trong bo 3 nut chuan). */}
                          <div className="qc-workspace-items-empty">
                            <span>Chưa có hạng mục nào.</span>
                            {canEdit && isDraft && !isLockedForReview && recentDealQuote ? (
                              <div className="qc-workspace-items-empty-actions">
                                <button type="button" className="qc-mini-btn" onClick={loadFromRecentQuote}>
                                  Nạp từ báo giá gần nhất ({recentDealQuote.quoteNumber})
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      (() => {
                        // Muc cha (Section)/hang muc con - migration 104. So
                        // La Ma dem RIENG cho section (theo thu tu xuat hien),
                        // so 01/02/03 dem LIEN TUC cho hang muc that xuyen
                        // suot ca bang (KHONG reset lai moi nhom - dung khop
                        // cach danh so 01-21 lien tuc qua ca 3 "GIAI DOAN"
                        // trong file Excel mau).
                        let sectionCounter = 0;
                        let itemCounter = 0;
                        const canDragRows = canEdit && isDraft && !isLockedForReview;
                        // (B)/(C) mau so chung cho ca Tong tien section VA Ty
                        // trong - dung calculateQuoteTotals (cong tren
                        // calculateItemTotal) de luon cung 1 co so voi tu so
                        // (calculateItemTotal/calculateSectionTotal), khong
                        // lech nhau du hang muc nao thay doi.
                        const workspaceQuoteTotal = calculateQuoteTotals(itemsDraft, 0, workspaceCurrency, workspacePriceMode).totalAmount;
                        return itemsDraft.map((item, index) => {
                          if (item.rowType === 'section') {
                            sectionCounter += 1;
                            const roman = toRomanNumeral(sectionCounter);
                            // (B) Tong tien truc tiep cac hang muc con cua
                            // section nay (parentItemId === item.id) - KHONG
                            // de quy sau hon, dung chung 1 ham voi
                            // QuoteDocumentRenderer (xem calculateSectionTotal).
                            const sectionChildren = itemsDraft.filter(row => row.parentItemId === item.id);
                            const sectionTotal = calculateSectionTotal(sectionChildren, workspaceCurrency, workspacePriceMode);
                            return (
                              <tr
                                key={item.id || index}
                                className="qc-workspace-section-row"
                                draggable={canDragRows}
                                onDragStart={() => handleRowDragStart(index)}
                                onDragOver={canDragRows ? event => event.preventDefault() : undefined}
                                onDrop={canDragRows ? () => handleRowDrop(index, true) : undefined}
                              >
                                {/* Ten data columns (them "Mô tả" + "Chu kỳ" khi co), plus the separate action cell when editable. */}
                                <td colSpan={hasAnyBillingCycleItem ? 11 : 10}>
                                  {canDragRows ? <span className="qc-workspace-drag-handle" title="Kéo để sắp xếp">⠿</span> : null}
                                  {/* Roman numeral (I/II/III...) dat TRUOC ten muc (ben trai) thay vi
                                   * sau nhu cu - o kich thuoc nho, badge "I" dat SAU chu de bi doc
                                   * nham thanh dau "!" (theo dung phan anh "I la mã nằm khúc bên
                                   * trái đầu trc chữ hạ á"). */}
                                  <span className="qc-workspace-section-roman">{roman}</span>
                                  {canEdit && isDraft && !isLockedForReview ? (
                                    <input
                                      className="qc-cell-input qc-workspace-section-input"
                                      value={stripLeadingRomanPrefix(item.description || '', roman)}
                                      onChange={e => updateRow(index, { description: e.target.value })}
                                      placeholder="Tên mục cha"
                                    />
                                  ) : (
                                    <strong>{stripLeadingRomanPrefix(item.description || '', roman) || 'Mục mới'}</strong>
                                  )}
                                  {/* Yeu cau moi nhat: Muc cha KHONG con nut them nao
                                   * ca - 2 icon "+"/"danh mục" chuyen het xuong
                                   * TUNG dong hang muc con (cot Thao tac) thay vi
                                   * dat rieng tren hang Muc cha. */}
                                </td>
                                <td className="qc-cell-money" data-label="Thành tiền"><strong>{formatMoney(sectionTotal)}</strong></td>
                                <td className="qc-cell-money qc-th-margin-col" data-label="Margin" />
                                <td className="qc-cell-money qc-th-weight" data-label="Tỷ trọng">
                                  {!profitabilityViewAllowed ? (
                                    <span className="qc-row-sub">—</span>
                                  ) : (
                                    <strong>{formatWeightPercent(sectionTotal, workspaceQuoteTotal)}</strong>
                                  )}
                                </td>
                                {canEdit && isDraft && !isLockedForReview ? (
                                  <td className="qc-cell-actions qc-cell-actions--menu">
                                    <ActionMenu
                                      label="Thao tác mục cha"
                                      items={[
                                        { key: 'up', label: 'Di chuyển lên', icon: ChevronUp, onSelect: () => moveRowUpDown(index, -1), group: 1 },
                                        { key: 'down', label: 'Di chuyển xuống', icon: ChevronDown, onSelect: () => moveRowUpDown(index, 1), group: 1 },
                                        { key: 'delete', label: 'Xoá mục cha (và toàn bộ hạng mục con)', icon: Trash2, danger: true, onSelect: () => removeItemRow(index), group: 2 },
                                      ]}
                                    />
                                  </td>
                                ) : null}
                              </tr>
                            );
                          }
                        itemCounter += 1;
                        const displayNo = String(itemCounter).padStart(2, '0');
                        const costTotal = resolveQuoteItemCostTotal(item);
                        const itemNetRevenue = calculateItemAfterDiscount(item, workspaceCurrency, workspacePriceMode);
                        const margin = costTotal != null && itemNetRevenue > 0 ? ((itemNetRevenue - costTotal) / itemNetRevenue) * 100 : null;
                        const editableTechnicalCells = canEditCostCells;
                        const editableCells = canEditPricingCells;
                        const bundleChildRows = bundleComponentsToWorkspaceRows(item, catalogFlatItems, workspaceFx);
                        const isBundleRow = bundleChildRows.length > 0;
                        const bundleMode = bundleSnapshotPricingMode(item);
                        const bundleTargetGm = bundleSnapshotTargetGm(item);
                        const bundleCostSourceIsTarget = isBundleRow && bundleSnapshotCostSource(item) === 'target';
                        const bundleShowComponentPrices = bundleSnapshotShowComponentsOnQuote(item);
                        const discountKey = discountRowKey(item, index);
                        const discountSelected = selectedDiscountRowKeys.has(discountKey);
                        const mainRow = (
                          <tr
                            key={item.id || index}
                            className={[
                              item.parentItemId ? 'qc-workspace-item-row--nested' : '',
                              item.id && costBatchIds.includes(item.id) ? 'qc-workspace-item-row--batch' : '',
                            ].filter(Boolean).join(' ') || undefined}
                            draggable={canDragRows}
                            onDragStart={() => handleRowDragStart(index)}
                            onDragOver={canDragRows ? event => event.preventDefault() : undefined}
                            onDrop={canDragRows ? () => handleRowDrop(index, false) : undefined}
                          >
                            <td data-label="Hạng mục">
                              <span className="qc-workspace-item-name-cell">
                                <span className="qc-workspace-item-no-col">
                                  {canDragRows ? <span className="qc-workspace-drag-handle" title="Kéo để sắp xếp">⠿</span> : null}
                                  {canEditPricingCells && isDraft && !isLockedForReview ? (
                                    <input
                                      type="checkbox"
                                      className="qc-workspace-item-select"
                                      checked={discountSelected}
                                      title="Chọn hạng mục"
                                      aria-label="Chọn hạng mục"
                                      onChange={event => toggleDiscountRowSelection(discountKey, event.target.checked)}
                                    />
                                  ) : null}
                                  <span className="qc-workspace-item-no">{displayNo}</span>
                                </span>
                                <span className="qc-workspace-item-name-col">
                                <span className="qc-workspace-item-name-row">
                                  {(editableTechnicalCells || editableCells) ? (
                                    <textarea
                                      className="qc-cell-input qc-cell-textarea"
                                      rows={2}
                                      value={item.serviceDescription || ''}
                                      onChange={e => updateRow(index, { serviceDescription: e.target.value })}
                                      placeholder="Tên hạng mục"
                                      title={[item.serviceDescription, item.description].filter(Boolean).join(' — ') || ''}
                                    />
                                  ) : (
                                    <span
                                      className="qc-workspace-item-name-clamp qc-workspace-item-name-clickable"
                                      title={[item.serviceDescription, item.description].filter(Boolean).join(' — ') || ''}
                                      role="button"
                                      tabIndex={0}
                                      onClick={() => { setItemDetailDrawerIndex(index); setItemDetailDrawerSnapshot(deepClone(item)); }}
                                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { setItemDetailDrawerIndex(index); setItemDetailDrawerSnapshot(deepClone(item)); } }}
                                    >
                                      {item.serviceDescription || '—'}
                                    </span>
                                  )}
                                  {/* "Nhận biết hạng mục đã có trong Sản phẩm
                                   * & dịch vụ" - xac dinh bang catalogItemId/
                                   * priceBookItemId THAT (ID lien ket that,
                                   * KHONG so sanh theo ten). */}
                                  {/* BUG THAT DA GAP ("Bước 3 chưa hiển thị
                                   * trạng thái liên kết"): nhanh "chua lien
                                   * ket" TRUOC DAY chi render khi
                                   * canEdit && isDraft && !isLockedForReview -
                                   * an HAN icon (khong phai disable) o Buoc 3/
                                   * quote da khoa, sai yeu cau "Không được ẩn
                                   * icon chỉ vì bảng đang read-only". Dung 1
                                   * nhanh render CHUNG cho MOI buoc: co the
                                   * SUA (dau + bam duoc, mo QuickAddProductModal)
                                   * hay CHI XEM/da khoa (dau + mau xam, bam
                                   * vao chi hien thong bao huong dan tao
                                   * phien ban moi, KHONG mo form sua/KHONG
                                   * ghi de catalogItemId len version da khoa). */}
                                  <span className="qc-workspace-item-inline-actions">
                                  {item.catalogItemId || item.priceBookItemId ? (
                                    <span
                                      className="qc-workspace-item-link-badge qc-workspace-item-link-badge--linked"
                                      title="Đã có trong Sản phẩm & dịch vụ"
                                      aria-label="Đã có trong Sản phẩm & dịch vụ"
                                    >
                                      <CheckCircle2 className="qc-inline-icon" />
                                    </span>
                                  ) : canEdit && isDraft && !isLockedForReview ? (
                                    <button
                                      type="button"
                                      className="qc-workspace-item-link-badge qc-workspace-item-link-badge--unlinked"
                                      title="Thêm vào Sản phẩm & dịch vụ"
                                      aria-label="Thêm vào Sản phẩm & dịch vụ"
                                      onClick={() => openQuickAddForRow(index)}
                                    >
                                      <Plus className="qc-inline-icon" />
                                    </button>
                                  ) : (
                                    // "k cần tạo phiên bản mới bro" - bao giá
                                    // da khoa VAN cho tao san pham vao "Sản
                                    // phẩm & dịch vụ" binh thuong (mo thang
                                    // QuickAddProductModal, khong con bat qua
                                    // luong "Tạo phiên bản mới" nua) - CHI
                                    // khac 1 diem duy nhat: KHONG ghi
                                    // catalogItemId nguoc lai dong hang muc
                                    // cua version da khoa (xem
                                    // handleQuickAddProductCreated, nhanh
                                    // `locked`), giu bat bien du lieu quote
                                    // da duyet.
                                    <button
                                      type="button"
                                      className="qc-workspace-item-link-badge qc-workspace-item-link-badge--unlinked qc-workspace-item-link-badge--locked"
                                      title="Thêm vào Sản phẩm & dịch vụ (báo giá đã khoá nên sẽ không liên kết vào hạng mục này)"
                                      aria-label="Thêm vào Sản phẩm & dịch vụ"
                                      onClick={() => openQuickAddForRow(index, true)}
                                    >
                                      <Plus className="qc-inline-icon" />
                                    </button>
                                  )}
                                  {/* "Chỉnh Phạm vi bảo hành & Ghi chú/Khuyến mãi" -
                                   * icon RIENG, KHONG them cot vao bang. "Nội dung
                                   * công việc" da chuyen ra textarea sua truc tiep
                                   * ngay duoi ten (xem ben tren), popover nay gio
                                   * giu "Phạm vi bảo hành" + "Ghi chú/Khuyến mãi"
                                   * (dung cho "Mẫu ưu đãi combo (Markee)"). Trang
                                   * thai icon khac han khi DA CO gia tri (dam, to
                                   * mau) vs CHUA CO (nhat) de de nhan biet - bam mo
                                   * popover ca 2 truong hop, CHI khac o quyen sua
                                   * (readOnly khi khoa/Buoc 3). */}
                                  <button
                                    type="button"
                                    className={`qc-workspace-item-desc-btn${item.warrantyScope || item.note ? ' qc-workspace-item-desc-btn--filled' : ''}`}
                                    title="Chỉnh sửa phạm vi bảo hành & ghi chú/khuyến mãi"
                                    aria-label="Chỉnh sửa phạm vi bảo hành & ghi chú/khuyến mãi"
                                    onClick={() => openDescriptionPopover(index)}
                                  >
                                    <FileText className="qc-inline-icon" />
                                  </button>
                                  {canEdit && isDraft && !isLockedForReview ? (
                                    <span className="qc-workspace-item-quick-add">
                                      <button
                                        type="button"
                                        className="qc-mini-btn-icon qc-workspace-item-quick-add-btn"
                                        title="Thêm hạng mục trống ngay sau dòng này"
                                        aria-label="Thêm hạng mục trống ngay sau dòng này"
                                        onClick={() => addBlankItemAfterIndex(index)}
                                      >
                                        <Plus className="qc-inline-icon" />
                                      </button>
                                      <button
                                        type="button"
                                        className="qc-mini-btn-icon qc-workspace-item-quick-add-btn"
                                        title="Chọn từ danh mục, chèn ngay sau dòng này"
                                        aria-label="Chọn từ danh mục, chèn ngay sau dòng này"
                                        onClick={() => void openCatalogPicker({ afterIndex: index })}
                                      >
                                        <LayoutGrid className="qc-inline-icon" />
                                      </button>
                                    </span>
                                  ) : null}
                                  </span>
                                </span>
                                  {isBundleRow ? (
                                    <span className="qc-bundle-pricing-mode">
                                      <span className={`qc-bundle-pricing-chip qc-bundle-pricing-chip--${bundleMode}`}>
                                        {bundleMode === 'auto' ? `Tự tính theo GM ${formatPercentTrim(bundleTargetGm)}` : 'Giữ giá gói cố định'}
                                      </span>
                                      {canEdit && isDraft && !isLockedForReview && editableCells ? (
                                        <button
                                          type="button"
                                          className="qc-bundle-pricing-toggle"
                                          onClick={() => toggleBundleAutoPricing(index, bundleMode !== 'auto')}
                                          title={bundleMode === 'auto' ? 'Tắt tự tính giá gói, giữ giá Combo hiện tại' : 'Bật tự tính giá gói theo cost và Markup'}
                                        >
                                          {bundleMode === 'auto' ? 'Tắt tự tính' : 'Tự tính giá gói'}
                                        </button>
                                      ) : null}
                                      {/* Nhan tinh (khong bam duoc) cho biet nguon gia von -
                                       * khong co toggle nao o day, Sale khong doi duoc, hoan
                                       * toan tu dong theo du lieu catalog (defaultCostPriceVnd
                                       * cua chinh Combo). */}
                                      {bundleCostSourceIsTarget ? (
                                        <span className="qc-bundle-pricing-chip" title="Giá vốn Combo lấy theo giá vốn mục tiêu khai báo trong danh mục, không tính từ thành phần con">
                                          Giá vốn: Combo
                                        </span>
                                      ) : null}
                                      {/* Yeu cau 2026-10-14: toggle la de bat/tat GIA tung
                                       * thanh phan, KHONG phai an/hien ban than thanh phan
                                       * (ten thanh phan LUON hien voi khach). Mac dinh an
                                       * gia ("khong giá" dung roi), co nut bam de Sale chu
                                       * dong bat gia neu can cho Combo cu the. */}
                                      <span className="qc-bundle-pricing-chip" title="Tên thành phần con luôn hiện với khách. Bật: hiện thêm giá riêng từng thành phần. Tắt (mặc định): chỉ hiện giá ở dòng gói.">
                                        {bundleShowComponentPrices ? 'Khách thấy giá từng thành phần' : 'Khách thấy tên thành phần (không giá)'}
                                      </span>
                                      {canEdit && isDraft && !isLockedForReview && (editableTechnicalCells || editableCells) ? (
                                        <button
                                          type="button"
                                          className="qc-bundle-pricing-toggle"
                                          onClick={() => toggleBundleShowComponentsOnQuote(index, !bundleShowComponentPrices)}
                                          title={bundleShowComponentPrices ? 'Ẩn giá riêng từng thành phần con (chỉ hiện giá ở dòng gói)' : 'Hiện giá riêng từng thành phần con trên báo giá khách'}
                                        >
                                          {bundleShowComponentPrices ? 'Ẩn giá thành phần' : 'Hiện giá thành phần'}
                                        </button>
                                      ) : null}
                                    </span>
                                  ) : null}
                                  {(() => {
                                    const mode = resolveItemDiscountMode(item, workspaceCurrency);
                                    if (mode === 'amount' && (item.discountAmount ?? 0) > 0) {
                                      return <span className="qc-line-discount-chip">Giảm {formatQuoteMoney(item.discountAmount ?? 0, workspaceCurrency)}</span>;
                                    }
                                    if ((item.discountPercent ?? 0) > 0) {
                                      return <span className="qc-line-discount-chip">Giảm {formatPercentTrim(item.discountPercent)}</span>;
                                    }
                                    if ((item.discountAmount ?? 0) > 0) {
                                      return <span className="qc-line-discount-chip">Giảm {formatQuoteMoney(item.discountAmount ?? 0, workspaceCurrency)}</span>;
                                    }
                                    return null;
                                  })()}
                              </span>
                              </span>
                            </td>
                            <td className="qc-cell-desc" data-label="Mô tả">
                              {/* Yeu cau rieng "tách cột Mô tả riêng" (giong bang
                               * Sản phẩm & dịch vụ, xem sc-cell-desc) - truoc day mo
                               * ta nam LONG duoi ten hang muc trong CUNG 1 cot, gio
                               * tach thanh cot doc lap. Van dung chung field
                               * quote_item.description, van la textarea sua TRUC
                               * TIEP (yeu cau cu "chỉnh được ở đây luôn" - KHONG quay
                               * lai popover, popover chi con giu Phạm vi bảo hành). */}
                              <textarea
                                className="qc-cell-input qc-workspace-item-desc-inline"
                                rows={2}
                                value={item.description || ''}
                                disabled={!(editableTechnicalCells || editableCells)}
                                onChange={e => updateRow(index, { description: e.target.value })}
                                placeholder={(editableTechnicalCells || editableCells) ? 'Mô tả / nội dung công việc...' : 'Chưa có mô tả.'}
                              />
                            </td>
                            <td className="qc-cell-unit" data-label="ĐVT">
                              {editableTechnicalCells ? (
                                <input
                                  className="qc-cell-input"
                                  value={item.unit || ''}
                                  onChange={e => updateRow(index, { unit: e.target.value })}
                                  placeholder="Gói, Tháng..."
                                />
                              ) : (
                                item.unit || '—'
                              )}
                            </td>
                            <td className="qc-cell-money qc-cell-qty" data-label="SL">
                              {editableTechnicalCells ? (
                                <input type="number" className="qc-cell-input qc-cell-input-money" value={item.quantity} onChange={e => updateRow(index, { quantity: Math.max(0, Number(e.target.value) || 0), discountAmount: undefined, costTotal: undefined, totalAmount: undefined, excelLocked: false, vatAmount: undefined })} />
                              ) : item.quantity}
                            </td>
                            <td className={`qc-cell-money qc-cell-cost ${!item.costNotApplicable && item.costPrice == null ? 'qc-cell-cost-missing' : ''}`} data-label="Giá vốn/ĐV" title={!editableTechnicalCells && costViewAllowed ? 'Presale đã chốt — chỉ đọc' : undefined}>
                              {/* BUG THAT DA GAP ("mũi tên xuống dòng riêng
                               * bên dưới số tiền"): gia tri + icon "Điền
                               * xuống" truoc day la 2 phan tu ANH XA rieng le
                               * (input width:100% chiem het dong, hoac chu
                               * dai vua khit) nen KHONG con cho cho icon tren
                               * CUNG 1 dong, buoc phai xuong dong rieng. Boc
                               * chung 1 flex row - LUON giu icon nam ngang
                               * ben phai gia tri, khong con xuong dong. */}
                              <span className="qc-cell-value-row">
                                <span className="qc-cell-value-row-main">
                                  {!costViewAllowed ? (
                                    <span className="qc-row-sub">Không có quyền xem</span>
                                  ) : editableTechnicalCells ? (
                                    <CurrencyInput
                                      {...moneyInput}
                                      className="qc-cell-input qc-cell-input-money"
                                      value={item.costPrice ?? null}
                                      placeholder={item.costNotApplicable ? 'Không áp dụng' : 'Bắt buộc nhập'}
                                      disabled={item.costNotApplicable}
                                      onChange={value => handleCostPriceChange(index, value)}

                                    />
                                  ) : (
                                    (item.costNotApplicable ? 'Không áp dụng' : item.costPrice != null ? formatMoney(item.costPrice) : 'Còn thiếu')
                                  )}
                                </span>
                                {renderFillDownIcon(index, 'costPrice')}
                              </span>
                              {editableTechnicalCells && !item.costNotApplicable && item.costPrice == null && excelInSheetRows.length > 0 ? (
                                <select
                                  className="qc-cell-input"
                                  style={{ marginTop: 4, fontSize: 11 }}
                                  value=""
                                  title="Chọn lại dòng giá vốn tương ứng từ sheet IN của file Excel đã import"
                                  onChange={e => handlePickCostFromInSheet(index, Number(e.target.value))}
                                >
                                  <option value="-1">— Chọn giá vốn từ sheet IN —</option>
                                  {excelInSheetRows.map((row, i) => (
                                    <option key={i} value={i}>
                                      {row.stt ? `${row.stt} · ` : ''}{(row.description || '').slice(0, 40)} ({row.unitPrice != null ? formatMoney(row.unitPrice) : '—'})
                                    </option>
                                  ))}
                                </select>
                              ) : null}
                            </td>
                            <td className="qc-cell-money qc-cell-cost" data-label="Cost tổng">
                              {!costViewAllowed ? <span className="qc-row-sub">Không có quyền xem</span> : item.costNotApplicable ? '—' : costTotal != null ? formatMoney(costTotal) : '—'}
                            </td>
                            <td className="qc-cell-money qc-cell-markup" data-label="Markup">
                              <span className="qc-cell-value-row">
                                <span className="qc-cell-value-row-main">
                                  {!pricingViewAllowed ? (
                                    <span className="qc-row-sub">Không có quyền xem</span>
                                  ) : editableCells ? (
                                    <input type="number" step="0.01" className="qc-cell-input qc-cell-input-money" value={item.markupPercent != null ? Number(item.markupPercent.toFixed(2)) : ''} placeholder="—" disabled={item.costPrice == null} onChange={e => handleMarkupChange(index, e.target.value)} onBlur={handlePricingBlur} />
                                  ) : formatPercentFixed2(item.markupPercent)}
                                </span>
                                {renderFillDownIcon(index, 'markupPercent')}
                              </span>
                            </td>
                            {hasAnyBillingCycleItem ? (
                              <td className="qc-cell-money qc-cell-billing-cycle" data-label="Chu kỳ">
                                {item.catalogMonthlyPriceVnd != null && item.catalogAnnualCommitMonthlyPriceVnd != null ? (
                                  // Combo dang "Tự tính theo GM%" (pricingMode='auto') thi KHONG
                                  // cho doi Chu ky o day - 2 co che xung dot nhau (gia tu tinh lai
                                  // theo cost/margin vs gia co dinh da snapshot theo Chu ky), xem
                                  // giai thich o catalogItemToQuoteItem()/hasDualCatalogPrice.
                                  (editableTechnicalCells || editableCells) && (!isBundleRow || bundleMode !== 'auto') ? (
                                    <select
                                      className="qc-cell-input"
                                      value={item.billingCycle === 'annual' ? 'annual' : 'monthly'}
                                      onChange={e => handleBillingCycleChange(index, e.target.value === 'annual' ? 'annual' : 'monthly')}
                                    >
                                      <option value="monthly">Trả tháng</option>
                                      <option value="annual">Trả năm</option>
                                    </select>
                                  ) : (
                                    <span title={isBundleRow && bundleMode === 'auto' ? 'Tắt "Tự tính theo GM%" để đổi Chu kỳ' : undefined}>
                                      {item.billingCycle === 'annual' ? 'Trả năm' : 'Trả tháng'}
                                    </span>
                                  )
                                ) : '—'}
                              </td>
                            ) : null}
                            <td className="qc-cell-money qc-cell-markup" data-label="Giá khách/ĐV">
                              {editableCells ? (
                                <CurrencyInput
                                  {...moneyInput}
                                  className="qc-cell-input qc-cell-input-money"
                                  value={item.unitPrice ?? null}
                                  onChange={value => handleUnitPriceChange(index, value)}
                                />
                              ) : formatMoney(item.unitPrice ?? 0)}
                            </td>
                            {/* "cột Giảm giá phải hiện... để Sale chỉnh tiếp" (2026-10-13)
                             * - truoc day discountPercent CHI co the sua qua cong cu bulk
                             * "Giảm giá hạng mục" (ap roi quen, khong xem/sua lai TUNG dong
                             * duoc) + 1 badge nho CHI-DOC duoi ten dong - them han 1 cot
                             * rieng, sua truc tiep duoc tung dong, giong het pattern o
                             * VAT (%) ben canh. */}
                            <td className="qc-cell-money qc-cell-discount" data-label="Giảm giá">
                              {canEditDiscountCell ? (
                                <div className="qc-cell-discount-wrapper" style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                  {resolveItemDiscountMode(item, workspaceCurrency) === 'amount' ? (
                                    <CurrencyInput
                                      {...moneyInput}
                                      className="qc-cell-input qc-cell-input-money"
                                      style={{ width: '82px', minWidth: '70px', padding: '2px 4px' }}
                                      aria-label={`Giảm giá hạng mục ${index + 1}`}
                                      value={item.discountAmount ?? 0}
                                      placeholder="0"
                                      onChange={rawAmount => {
                                        const rowSubtotal = calculateItemSubtotal(item, workspaceCurrency, workspacePriceMode);
                                        const clamped = rawAmount == null || !Number.isFinite(rawAmount) || rawAmount <= 0 ? 0 : roundQuoteMoney(Math.min(rawAmount, rowSubtotal), workspaceCurrency);
                                        const pct = rowSubtotal > 0 ? clampDiscountPercent((clamped / rowSubtotal) * 100) : 0;
                                        updateRow(index, { discountType: 'amount', discountAmount: clamped, discountPercent: pct });
                                      }}
                                      onBlur={() => {
                                        if (item.discountAmount != null) commitRowDiscountAmount(index, item.discountAmount);
                                      }}
                                    />
                                  ) : (
                                    <span className="qc-percent-input">
                                      <DiscountPercentInput
                                        ariaLabel={`Giảm giá hạng mục ${index + 1}`}
                                        value={item.discountPercent}
                                        onLiveChange={discountPercent => {
                                          const rowSubtotal = calculateItemSubtotal(item, workspaceCurrency, workspacePriceMode);
                                          const amt = roundQuoteMoney((rowSubtotal * clampDiscountPercent(discountPercent)) / 100, workspaceCurrency);
                                          updateRow(index, { discountType: 'percent', discountPercent, discountAmount: amt });
                                        }}
                                        onCommit={discountPercent => commitRowDiscount(index, discountPercent)}
                                      />
                                      <span className="qc-percent-input-suffix">%</span>
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    className="qc-price-mode-toggle"
                                    style={{ fontSize: '10px', padding: '1px 3px', minWidth: '30px', height: '22px', lineHeight: '20px', whiteSpace: 'nowrap' }}
                                    onClick={() => {
                                      const currentMode = resolveItemDiscountMode(item, workspaceCurrency);
                                      const nextMode = currentMode === 'amount' ? 'percent' : 'amount';
                                      const rowSubtotal = calculateItemSubtotal(item, workspaceCurrency, workspacePriceMode);
                                      if (nextMode === 'amount') {
                                        const amt = item.discountAmount ?? roundQuoteMoney((rowSubtotal * (item.discountPercent ?? 0)) / 100, workspaceCurrency);
                                        const pct = rowSubtotal > 0 ? clampDiscountPercent((amt / rowSubtotal) * 100) : 0;
                                        updateRow(index, { discountType: 'amount', discountAmount: amt, discountPercent: pct });
                                        commitRowDiscountAmount(index, amt);
                                      } else {
                                        const pct = item.discountPercent ?? (rowSubtotal > 0 ? clampDiscountPercent(((item.discountAmount ?? 0) / rowSubtotal) * 100) : 0);
                                        const amt = roundQuoteMoney((rowSubtotal * pct) / 100, workspaceCurrency);
                                        updateRow(index, { discountType: 'percent', discountPercent: pct, discountAmount: amt });
                                        commitRowDiscount(index, pct);
                                      }
                                    }}
                                    title={resolveItemDiscountMode(item, workspaceCurrency) === 'amount' ? 'Đang giảm theo TIỀN — bấm để đổi sang %' : 'Đang giảm theo % — bấm để đổi sang TIỀN'}
                                  >
                                    {resolveItemDiscountMode(item, workspaceCurrency) === 'amount' ? '%' : shortCurrencyLabel(workspaceCurrency)}
                                  </button>
                                </div>
                              ) : resolveItemDiscountMode(item, workspaceCurrency) === 'amount' ? (
                                formatQuoteMoney(item.discountAmount ?? 0, workspaceCurrency)
                              ) : (
                                formatPercentFixed2(item.discountPercent ?? 0)
                              )}
                            </td>
                            <td className="qc-cell-money qc-cell-vat" data-label="VAT (%)">
                              {editableCells ? (
                                <span className="qc-percent-input">
                                  <input
                                    type="number"
                                    min={0}
                                    max={100}
                                    step={0.5}
                                    className="qc-cell-input qc-cell-input-money"
                                    aria-label={`VAT hạng mục ${index + 1}`}
                                    value={item.vatRate ?? 0}
                                    onChange={e => updateRow(index, { vatRate: Math.min(100, Math.max(0, Number(e.target.value) || 0)), vatAmount: undefined, excelLocked: false })}
                                  />
                                  <span className="qc-percent-input-suffix">%</span>
                                </span>
                              ) : (item.vatRate ? `${item.vatRate}%` : '–')}
                            </td>
                            {/* Dung calculateItemTotal(item) (tinh TUOI moi
                             * lan render tu quantity/unitPrice/discountPercent/
                             * vatRate hien co trong itemsDraft) thay vi doc
                             * item.totalAmount (chi duoc BE tra ve SAU khi luu
                             * qua persistQuote khong-silent) - dam bao o nay
                             * cap nhat NGAY khi go Gia khach/SL/..., cung 1 co
                             * so voi cot Tỷ trọng cua chinh dong nay va voi
                             * Tổng tiền cua Mục cha (qc-workspace-section-row,
                             * xem calculateSectionTotal ben tren) thay vi 2 noi
                             * lech cong thuc nhau (fallback cu KHONG co VAT/
                             * chiet khau, item.totalAmount tri hoan toi luc
                             * luu that su). */}
                            <td className="qc-cell-money" data-label="Thành tiền">
                              {formatMoney(calculateItemTotal(item, workspaceCurrency, workspacePriceMode))}
                              {item.billingCycle === 'annual' && item.billingTermMonths && item.billingTermMonths > 1 ? (
                                <span className="qc-row-sub" style={{ display: 'block' }}>{item.billingTermMonths} tháng</span>
                              ) : null}
                            </td>
                            <td className={`qc-cell-money qc-th-margin-col ${margin != null && margin >= 20 ? 'qc-cell-margin-good' : margin != null ? 'qc-cell-margin-warn' : ''}`} style={{ position: 'relative' }} data-label="Margin">
                              {!profitabilityViewAllowed ? <span className="qc-row-sub">Không có quyền xem</span> : formatPercentFixed2(margin)}
                            </td>
                            <td className="qc-cell-money qc-th-weight" data-label="Tỷ trọng">
                              {!profitabilityViewAllowed ? (
                                <span className="qc-row-sub">Không có quyền xem</span>
                              ) : (
                                formatWeightPercent(calculateItemTotal(item, workspaceCurrency, workspacePriceMode), workspaceQuoteTotal)
                              )}
                            </td>
                            {canEdit && isDraft && !isLockedForReview ? (
                              <td className="qc-cell-actions qc-cell-actions--menu" data-label="Thao tác">
                                {/* BUG THAT DA GAP: 2 icon nhanh rieng (Plus/LayoutGrid)
                                 * dat canh nut "⋮" trong 1 cot rat hep gay CHONG
                                 * LAN/vo layout that su tren man hinh (ket hop voi
                                 * ActionMenu tu quan ly vi tri trigger cua no) -
                                 * BO HAN 2 icon rieng, CHI con dung 1 nut "⋮" duy
                                 * nhat, on dinh - 2 hanh dong "Thêm hạng mục trống"/
                                 * "Chọn từ danh mục" van du dung qua menu chu (2
                                 * muc dau tien ben duoi), dung cho ca desktop lan
                                 * mobile (mobile von di khong co hover that su nen
                                 * cung se can menu chu, khong mat chuc nang gi). */}
                                <ActionMenu
                                  label="Thao tác hạng mục"
                                  items={[
                                    { key: 'add-blank', label: 'Thêm hạng mục trống', icon: Plus, onSelect: () => addBlankItemAfterIndex(index), group: 1 },
                                    { key: 'add-catalog', label: 'Chọn từ danh mục', icon: LayoutGrid, onSelect: () => void openCatalogPicker({ afterIndex: index }), group: 1 },
                                    { key: 'detail', label: 'Xem chi tiết hạng mục', onSelect: () => { setItemDetailDrawerIndex(index); setItemDetailDrawerSnapshot(deepClone(item)); } },
                                    ...(item.priceBookItemId
                                      ? [{ key: 'price-detail', label: 'Chi tiết giá vốn/EU/VAT', onSelect: () => setPriceBookDrawerIndex(index) }]
                                      : []),
                                    // Mobile/man hinh hep an het icon "Điền xuống" ngay tai o
                                    // (xem @media 767px o quote-center.css) - giu du 2 pham vi
                                    // (empty/all) qua menu chu o day, dong bo voi popover desktop.
                                    ...(item.costPrice != null && fillDownTargets(index).length > 0
                                      ? [
                                          { key: 'fill-down-cost-empty', label: `Điền Giá vốn xuống dòng trống (${fillDownEmptyTargets(index, 'costPrice').length})`, onSelect: () => fillDownWithMode(index, 'costPrice', 'empty') },
                                          { key: 'fill-down-cost-all', label: `Điền Giá vốn xuống toàn bộ (${fillDownTargets(index).length})`, onSelect: () => fillDownWithMode(index, 'costPrice', 'all') },
                                        ]
                                      : []),
                                    ...(item.markupPercent != null && fillDownTargets(index).length > 0
                                      ? [
                                          { key: 'fill-down-markup-empty', label: `Điền Markup xuống dòng trống (${fillDownEmptyTargets(index, 'markupPercent').length})`, onSelect: () => fillDownWithMode(index, 'markupPercent', 'empty') },
                                          { key: 'fill-down-markup-all', label: `Điền Markup xuống toàn bộ (${fillDownTargets(index).length})`, onSelect: () => fillDownWithMode(index, 'markupPercent', 'all') },
                                        ]
                                      : []),
                                    { key: 'up', label: 'Di chuyển lên', icon: ChevronUp, onSelect: () => moveRowUpDown(index, -1), group: 2 },
                                    { key: 'down', label: 'Di chuyển xuống', icon: ChevronDown, onSelect: () => moveRowUpDown(index, 1), group: 2 },
                                    { key: 'duplicate', label: 'Nhân bản hạng mục', onSelect: () => duplicateItemRow(index), group: 2 },
                                    { key: 'delete', label: 'Xoá hạng mục', icon: Trash2, danger: true, onSelect: () => removeItemRow(index), group: 3 },
                                  ]}
                                />
                              </td>
                            ) : null}
                          </tr>
                        );
                        const canSelectBundleChildren = canEdit && isDraft && !isLockedForReview;
                        const selectedBundleChildCountHere = canSelectBundleChildren
                          ? bundleChildRows.filter(child => selectedBundleChildKeys.has(bundleChildKey(index, child))).length
                          : 0;
                        return (
                          <Fragment key={`item-with-bundle-${item.id || index}`}>
                            {mainRow}
                            {selectedBundleChildCountHere > 0 ? (
                              <tr className="qc-workspace-item-row--bundle-child qc-bundle-child-bulk-actions-row">
                                <td colSpan={14}>
                                  <div className="qc-bundle-child-bulk-actions">
                                    <span>{selectedBundleChildCountHere} thành phần đã chọn</span>
                                    <button
                                      type="button"
                                      className="qc-mini-btn qc-mini-btn-danger"
                                      onClick={() => {
                                        const ids = bundleChildRows
                                          .filter(child => selectedBundleChildKeys.has(bundleChildKey(index, child)))
                                          .flatMap(child => child.__bundleComponentIds || []);
                                        removeSelectedBundleComponents(index, ids);
                                      }}
                                    >
                                      Xoá đã chọn
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                            {bundleChildRows.map(child => (
                              (() => {
                                const childCostTotal = child.costPrice != null ? child.costPrice * (child.quantity || 1) : null;
                                const childUnitPrice = child.unitPrice ?? 0;
                                const childTotal = childUnitPrice * (child.quantity || 1);
                                const childMargin = child.costPrice != null && childUnitPrice > 0 ? ((childUnitPrice - child.costPrice) / childUnitPrice) * 100 : null;
                                const childSelectKey = bundleChildKey(index, child);
                                return (
                                  <tr key={child.id} className="qc-workspace-item-row--bundle-child">
                                    <td data-label="Hạng mục">
                                      <span className="qc-workspace-item-name-cell">
                                        <span className="qc-workspace-item-no-col">
                                          {canSelectBundleChildren ? (
                                            <input
                                              type="checkbox"
                                              className="qc-workspace-item-select"
                                              checked={selectedBundleChildKeys.has(childSelectKey)}
                                              title="Chọn thành phần"
                                              aria-label="Chọn thành phần"
                                              onChange={event => toggleBundleChildSelection(childSelectKey, event.target.checked)}
                                            />
                                          ) : null}
                                        </span>
                                        <span className="qc-workspace-item-name-col">
                                          <span className="qc-workspace-item-name-clamp" title={[child.serviceDescription, child.description].filter(Boolean).join(' — ') || ''}>
                                            {child.serviceDescription || '—'}
                                          </span>
                                        </span>
                                      </span>
                                    </td>
                                    <td className="qc-cell-desc" data-label="Mô tả" title={child.description || undefined}>{child.description || '—'}</td>
                                    <td className="qc-cell-unit" data-label="ĐVT">{child.unit || '—'}</td>
                                    <td className="qc-cell-money qc-cell-qty" data-label="SL">{child.quantity || '—'}</td>
                                    <td className="qc-cell-money qc-cell-cost" data-label="Giá vốn/ĐV">
                                      {!costViewAllowed ? (
                                        <span className="qc-row-sub">Không có quyền xem</span>
                                      ) : editableTechnicalCells ? (
                                        <span className="qc-bundle-child-edit">
                                          <CurrencyInput
                                            {...moneyInput}
                                            className="qc-cell-input qc-cell-input-money"
                                            value={child.costPrice ?? null}
                                            placeholder="Chưa có giá"
                                            onChange={value => setBundleComponentCost(index, child.__bundleComponentIds || [], value)}
                                          />
                                          {child.costPrice == null && child.__bundleCanDeriveCost ? (
                                            <button type="button" className="qc-bundle-child-inline-action" onClick={() => deriveBundleComponentCost(index, child.__bundleComponentIds || [])}>
                                              Tự tính
                                            </button>
                                          ) : null}
                                        </span>
                                      ) : child.costPrice != null ? formatMoney(child.costPrice) : 'Chưa có giá'}
                                    </td>
                                    <td className="qc-cell-money qc-cell-cost" data-label="Cost tổng">
                                      {!costViewAllowed ? <span className="qc-row-sub">Không có quyền xem</span> : childCostTotal != null ? formatMoney(childCostTotal) : '—'}
                                    </td>
                                    <td className="qc-cell-money qc-cell-markup" data-label="Markup">{formatPercentFixed2(child.markupPercent)}</td>
                                    {hasAnyBillingCycleItem ? <td className="qc-cell-money qc-cell-billing-cycle" data-label="Chu kỳ">—</td> : null}
                                    <td className="qc-cell-money qc-cell-markup" data-label="Giá khách/ĐV">
                                      {!pricingViewAllowed ? (
                                        <span className="qc-row-sub">Không có quyền xem</span>
                                      ) : editableCells ? (
                                        <CurrencyInput
                                          {...moneyInput}
                                          className="qc-cell-input qc-cell-input-money"
                                          value={child.unitPrice ?? null}
                                          onChange={value => setBundleComponentPrice(index, child.__bundleComponentIds || [], value)}
                                        />
                                      ) : child.unitPrice ? formatMoney(child.unitPrice) : '—'}
                                    </td>
                                    {/* BUG THAT DA GAP ("lệch dô ô vat trong khi k có"): hang
                                     * header co cot VAT (%)/Giảm giá (%) (dung chung voi dong
                                     * hang muc thuong) nhung dong con Combo truoc day KHONG
                                     * render o nay - thieu <td> lam MOI cot phia sau (Thanh
                                     * tien/Margin/Tỷ trọng) bi day lech sang trai. Thanh phan
                                     * con Combo khong co Giảm giá/VAT rieng (tinh o dong cha)
                                     * nen chi hien "—" giu cho dung vi tri cot. */}
                                    <td className="qc-cell-money qc-cell-discount" data-label="Giảm giá (%)">—</td>
                                    <td className="qc-cell-money qc-cell-vat" data-label="VAT (%)">—</td>
                                    <td className="qc-cell-money" data-label="Thành tiền">{childTotal ? formatMoney(childTotal) : '—'}</td>
                                    <td className={`qc-cell-money qc-th-margin-col ${childMargin != null && childMargin >= 20 ? 'qc-cell-margin-good' : childMargin != null ? 'qc-cell-margin-warn' : ''}`} data-label="Margin">
                                      {formatPercentFixed2(childMargin)}
                                    </td>
                                    <td className="qc-cell-money qc-th-weight" data-label="Tỷ trọng">
                                      {!profitabilityViewAllowed ? (
                                        <span className="qc-row-sub">Không có quyền xem</span>
                                      ) : (
                                        formatWeightPercent(childTotal, workspaceQuoteTotal)
                                      )}
                                    </td>
                                    {canEdit && isDraft && !isLockedForReview ? (
                                      <td className="qc-cell-actions qc-cell-actions--menu" data-label="Thao tác">
                                        <button
                                          type="button"
                                          className="qc-mini-btn-icon qc-bundle-child-remove-btn"
                                          title="Xoá khỏi gói Combo này"
                                          aria-label="Xoá khỏi gói Combo"
                                          onClick={() => removeBundleComponent(index, child)}
                                        >
                                          <Trash2 className="qc-inline-icon" />
                                        </button>
                                      </td>
                                    ) : null}
                                  </tr>
                                );
                              })()
                            ))}
                          </Fragment>
                        );
                        });
                      })()
                    )}
                  </tbody>
                </table>
              </div>
              {canEdit && isDraft && !isLockedForReview ? (
                <div className="qc-workspace-add-row">
                  <button type="button" className="qc-mini-btn" onClick={() => void openCatalogPicker()}>Chọn từ danh mục</button>
                  <button type="button" className="qc-mini-btn" onClick={addItemRow}>Thêm hạng mục</button>
                  <button type="button" className="qc-mini-btn" onClick={addSectionRow}>+ Mục cha</button>
                </div>
              ) : null}
              {fillDownUndo ? (
                <div className="qc-workspace-note-box qc-workspace-autofill-undo-box">
                  <span>{fillDownUndo.message}</span>
                  <button type="button" className="qc-mini-btn" onClick={undoFillDown}>Hoàn tác</button>
                </div>
              ) : null}
              <div className="qc-workspace-totals">
                <div>
                  <span className="qc-workspace-info-label">Tổng giá vốn</span>
                  <strong>{!costViewAllowed ? 'Không có quyền xem' : summaryHasCostData ? formatMoney(summaryCostTotal) : 'Chưa có dữ liệu giá vốn'}</strong>
                </div>
                <div>
                  <span className="qc-workspace-info-label">Giá khách sau CK</span>
                  <strong>{formatMoney(summaryTotalAmount)}</strong>
                </div>
                <div>
                  <span className="qc-workspace-info-label">Khách thanh toán (đã gồm VAT)</span>
                  <strong>{formatMoney(summaryTotalAmountWithVat)}</strong>
                </div>
                <div>
                  <span className="qc-workspace-info-label">Lợi nhuận gộp</span>
                  <strong className={summaryHasCostData ? 'qc-cell-margin-good' : 'qc-workspace-muted'}>
                    {!profitabilityViewAllowed ? 'Không có quyền xem' : summaryHasCostData && summaryGrossProfit != null ? formatMoney(summaryGrossProfit) : 'Chưa có dữ liệu'}
                  </strong>
                </div>
                <div>
                  <span className="qc-workspace-info-label">Gross margin</span>
                  <strong className={summaryHasCostData ? 'qc-cell-margin-good' : 'qc-workspace-muted'}>
                    {!profitabilityViewAllowed ? 'Không có quyền xem' : summaryHasCostData && summaryGrossMarginPercent != null ? formatPercentTrim(summaryGrossMarginPercent) : 'Chưa có dữ liệu'}
                  </strong>
                </div>
                {profitabilityViewAllowed && summaryHasCostData && summaryCostTotal > 0 && summaryRatePercent != null ? (
                  <div>
                    <span className="qc-workspace-info-label">Rate tổng</span>
                    <strong>{formatPercentTrim(summaryRatePercent)}</strong>
                  </div>
                ) : null}
                <div>
                  {/* Sua o "Chiết khấu tổng" tren quickbar (canh Markup nhanh) -
                   * day chi con la HIEN THI (khong sua thang o day nua), tranh
                   * 2 o edit cung 1 field gay hieu nham co 2 co che rieng. */}
                  <span className="qc-workspace-info-label">
                    {overallDiscountInputMode === 'amount' ? 'Giảm giá toàn báo giá' : 'Giảm giá toàn báo giá (%)'}
                  </span>
                  <strong>
                    {overallDiscountInputMode === 'amount'
                      ? (effectiveOverallDiscountAmount != null && effectiveOverallDiscountAmount > 0
                          ? formatMoney(effectiveOverallDiscountAmount)
                          : 'Không giảm')
                      : (summaryOverallDiscountPercent != null && summaryOverallDiscountPercent > 0
                          ? `${summaryOverallDiscountPercent}%`
                          : 'Không giảm')}
                  </strong>
                </div>
                {profitabilityViewAllowed && (summaryOverallDiscountPercent != null || (effectiveOverallDiscountAmount != null && effectiveOverallDiscountAmount > 0)) ? (() => {
                  const amountAfterDiscount = summaryTotalAmount;
                  const marginAfterDiscount = summaryGrossMarginPercent;
                  return (
                    <>
                      <div>
                        <span className="qc-workspace-info-label">Giá sau giảm</span>
                        <strong>{formatMoney(amountAfterDiscount)}</strong>
                      </div>
                      <div>
                        <span className="qc-workspace-info-label">Margin sau giảm</span>
                        <strong className={marginAfterDiscount != null && marginAfterDiscount >= 0 ? 'qc-cell-margin-good' : 'qc-workspace-muted'}>
                          {marginAfterDiscount != null ? `${marginAfterDiscount.toFixed(2)}%` : 'Chưa có dữ liệu'}
                        </strong>
                      </div>
                    </>
                  );
                })() : null}
              </div>

              {/* Chiết khấu tổng/Thanh toán/+ Điều khoản - CHUYEN xuong NGAY
               * SAU tong tien (yeu cau rieng "cho ck tổng thanh toán với dk
               * nằm trên chỗ Chuẩn bị hoàn tất giá bán, sau tổng á") - thay
               * vi nam TRUOC bang/tong nhu truoc do. Giu nguyen 100% state/
               * handler cu (overallDiscountPercent, paymentTermsDays,
               * termNotePopoverOpen...), chi doi vi tri render. */}
              {canEditPricingCells && isDraft ? (
                <div className="qc-workspace-commercial-row">
                  <div className="qc-item-discount-tools" title="Áp chiết khấu cho từng hạng mục thật; thành phần con của Combo chỉ để hiển thị nên không bị tính lần 2.">
                    <span className="qc-workspace-quickbar-field">
                      Giảm giá hạng mục
                      {itemDiscountInputMode === 'amount' ? (
                        <CurrencyInput
                          {...moneyInput}
                          className="qc-workspace-quickbar-input qc-qb-discount-input"
                          value={itemDiscountInput.trim() === '' ? null : Number(itemDiscountInput.replace(',', '.')) || 0}
                          placeholder="0"
                          onChange={value => setItemDiscountInput(value == null ? '' : String(value))}
                        />
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={100}
                          className="qc-workspace-quickbar-input qc-qb-discount-input"
                          value={itemDiscountInput}
                          placeholder="0"
                          onChange={event => setItemDiscountInput(event.target.value)}
                        />
                      )}
                      {itemDiscountInputMode === 'amount' ? shortCurrencyLabel(workspaceCurrency) : '%'}
                      {/* "cho fill giá tiền nữa k chỉ fill riêng %" (2026-10-13) -
                       * nut doi che do nhap: % (mac dinh, hanh vi cu) hoac SO
                       * TIEN muon giam (tu quy doi ra % dua tren Thanh tien hien
                       * tai cua cac dong trong pham vi, xem applyItemDiscount). */}
                      <button
                        type="button"
                        className="qc-price-mode-toggle"
                        onClick={() => { setItemDiscountInputMode(prev => (prev === 'amount' ? 'percent' : 'amount')); setItemDiscountInput(''); }}
                        title={itemDiscountInputMode === 'amount' ? 'Đang nhập theo SỐ TIỀN muốn giảm — bấm để đổi sang nhập %' : 'Đang nhập theo % — bấm để đổi sang nhập SỐ TIỀN muốn giảm'}
                      >
                        {itemDiscountInputMode === 'amount' ? '%' : shortCurrencyLabel(workspaceCurrency)}
                      </button>
                    </span>
                    <button type="button" className="qc-mini-btn" onClick={() => applyItemDiscount('selected')}>
                      Áp hạng mục được chọn ({selectedDiscountCount})
                    </button>
                    <button type="button" className="qc-mini-btn" onClick={() => applyItemDiscount('all')}>
                      Áp tất cả hạng mục
                    </button>
                  </div>
                  <span className="qc-workspace-quickbar-sep" aria-hidden="true" />
                  <span className="qc-workspace-quickbar-field" title="Áp dụng cho tổng báo giá sau khi đã tính các hạng mục; không tự ghi đè chiết khấu riêng từng dòng.">
                    Giảm giá toàn báo giá
                    {overallDiscountInputMode === 'amount' ? (
                      <CurrencyInput
                        {...moneyInput}
                        className="qc-workspace-quickbar-input qc-qb-discount-input"
                        value={effectiveOverallDiscountAmount}
                        placeholder="0"
                        onChange={rawAmount => {
                          const baseSubtotal = liveCommercialSummary.subtotalBeforeVat;
                          const clampedAmount =
                            rawAmount == null || !Number.isFinite(rawAmount) || rawAmount <= 0
                              ? null
                              : roundQuoteMoney(Math.max(0, baseSubtotal > 0 ? Math.min(rawAmount, baseSubtotal) : rawAmount), workspaceCurrency);
                          const displayPct =
                            clampedAmount != null && clampedAmount > 0 && baseSubtotal > 0
                              ? clampDiscountPercent((clampedAmount / baseSubtotal) * 100)
                              : null;
                          if (quote) {
                            setQuote(prev =>
                              prev
                                ? {
                                    ...prev,
                                    overallDiscountPercent: displayPct,
                                    data: {
                                      ...prev.data,
                                      overallDiscountAmount: clampedAmount,
                                      overallDiscountType: 'amount',
                                    },
                                  }
                                : prev
                            );
                          } else {
                            setDraftOverallDiscountAmount(clampedAmount);
                            setDraftOverallDiscountPercent(displayPct);
                          }
                        }}
                      />
                    ) : (
                      <input
                        type="number"
                        min={0}
                        max={100}
                        className="qc-workspace-quickbar-input qc-qb-discount-input"
                        value={(quote ? quote.overallDiscountPercent : draftOverallDiscountPercent) ?? ''}
                        placeholder="0"
                        onChange={event => {
                          const raw = event.target.value;
                          const value = raw.trim() === '' ? null : Number(raw);
                          if (quote) {
                            setQuote(prev =>
                              prev
                                ? {
                                    ...prev,
                                    overallDiscountPercent: value,
                                    data: {
                                      ...prev.data,
                                      overallDiscountAmount: null,
                                      overallDiscountType: 'percent',
                                    },
                                  }
                                : prev
                            );
                          } else {
                            setDraftOverallDiscountPercent(value);
                            setDraftOverallDiscountAmount(null);
                          }
                        }}
                      />
                    )}
                    {overallDiscountInputMode === 'amount' ? shortCurrencyLabel(workspaceCurrency) : '%'}
                    <button
                      type="button"
                      className="qc-price-mode-toggle"
                      onClick={() => {
                        const nextMode = overallDiscountInputMode === 'amount' ? 'percent' : 'amount';
                        setOverallDiscountInputMode(nextMode);
                        if (quote) {
                          setQuote(prev =>
                            prev
                              ? {
                                  ...prev,
                                  data: { ...prev.data, overallDiscountType: nextMode },
                                }
                              : prev
                          );
                        }
                      }}
                      title={overallDiscountInputMode === 'amount' ? 'Đang nhập theo SỐ TIỀN muốn giảm — bấm để đổi sang nhập %' : 'Đang nhập theo % — bấm để đổi sang nhập SỐ TIỀN muốn giảm'}
                    >
                      {overallDiscountInputMode === 'amount' ? '%' : shortCurrencyLabel(workspaceCurrency)}
                    </button>
                  </span>
                  {/* "Tiêu đề báo giá" KHONG con o quickbar nay (feedback
                   * 2026-09-26: "bỏ cái tiêu đề báo giá ở dưới đi, bỏ lên chỗ
                   * đó luôn") - da chuyen thanh input sua truc tiep tren
                   * header (qc-workspace-header-quote-title--input phia
                   * tren), gate quyen giong het (canEditPricingCells). */}
                  <label className="qc-workspace-quickbar-field">
                    Thanh toán
                    <select
                      className="qc-workspace-quickbar-input qc-workspace-quickbar-select"
                      value={quote ? paymentTermsDays : draftPaymentTermsDays}
                      onChange={event => {
                        if (quote) setPaymentTermsDays(event.target.value);
                        applyPaymentTerms(event.target.value);
                      }}
                    >
                      {['15', '30', '45', '60'].map(d => <option key={d} value={d}>{d} ngày</option>)}
                    </select>
                  </label>
                  <span className="qc-term-note-anchor">
                    <button type="button" className="qc-mini-btn" onClick={() => setTermNotePopoverOpen(v => !v)}>+ Điều khoản</button>
                    {termNotePopoverOpen ? (
                      <div className="qc-row-margin-popover qc-term-note-popover" onClick={e => e.stopPropagation()}>
                        <textarea autoFocus className="qc-cell-input" rows={3} placeholder="Nhập nội dung điều khoản..." value={termNoteInput} onChange={e => setTermNoteInput(e.target.value)} />
                        <div className="qc-row-margin-popover-actions">
                          <button type="button" className="qc-mini-btn" onClick={() => { setTermNotePopoverOpen(false); setTermNoteInput(''); }}>Huỷ</button>
                          <button type="button" className="qc-mini-btn qc-mini-btn-brand" disabled={!termNoteInput.trim()} onClick={submitTermNote}>Thêm</button>
                        </div>
                      </div>
                    ) : null}
                  </span>
                  {!quote ? <span className="qc-workspace-quickbar-hint">Lưu tạm, sẽ ghi khi tạo yêu cầu</span> : null}
                </div>
              ) : null}
              {extraTermsList.length > 0 ? (
                <ul className="qc-workspace-draft-terms">
                  {extraTermsList.map(t => (
                    <li key={t.id}>
                      <span>{t.title}: {t.content}</span>
                      <span className="qc-workspace-draft-terms-actions">
                        <button type="button" className="qc-mini-btn" onClick={() => editTermNote(t.id)}>Sửa</button>
                        <button type="button" className="qc-mini-btn" onClick={() => removeTermNote(t.id)}>Xóa</button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {/* "Tổng hợp giá" - CHUYEN xuong ngay duoi "Hạng mục & cấu trúc
             * giá" o Buoc 3 (quote da khoa/duyet) theo yeu cau ro rang "cho
             * nằm dưới đít Hạng mục & cấu trúc giá ở bước 3", thay vi nam
             * ben sidebar phai nhu truoc (xem <aside> - da bo card nay khoi
             * do). Giu nguyen 100% du lieu/logic, chi doi vi tri render. */}
            {!isDraft && quote ? (
              <div className="qc-workspace-card">
                <h3>Tổng hợp giá</h3>
                <div className="qc-summary-grid">
                  <div className="qc-summary-field--clamp"><span className="qc-workspace-info-label">Điều khoản thanh toán</span><strong title={paymentTermsBlock?.content || undefined}>{paymentTermsBlock?.content || 'Chưa có điều khoản'}</strong></div>
                  <div><span className="qc-workspace-info-label">Hiệu lực báo giá</span><strong>{quote.validUntil ? formatDate(quote.validUntil) : 'Chưa đặt'}</strong></div>
                  <div className="qc-summary-field--clamp"><span className="qc-workspace-info-label">Phạm vi công việc</span><strong title={scopeBlock?.content || undefined}>{scopeBlock?.content || 'Chưa mô tả'}</strong></div>
                  <div><span className="qc-workspace-info-label">Trước giảm giá</span><strong>{formatMoney(quote.subtotalAmount)}</strong></div>
                  <div><span className="qc-workspace-info-label">VAT</span><strong>{formatMoney(quote.vatAmount)}</strong></div>
                  {/* "khách thanh toán là 30tr sao hiển thị 34tr" (2026-11-04) -
                   * quote.totalAmount la tong TRUOC "Giam gia toan bao gia"
                   * (overall discount, migration 106, xem comment tai
                   * calculateOverallDiscountSummary trong quoteCalculations.ts) -
                   * "Khach thanh toan" phai la so THAT SU khach tra (sau giam
                   * gia), dung CUNG cong thuc voi QuoteDocumentRenderer/PDF
                   * thay vi hien thang totalAmount truoc giam. */}
                  <div><span className="qc-workspace-info-label">Khách thanh toán</span><strong>{formatMoney(calculateOverallDiscountSummary(
                    { totalAmount: quote.totalAmount, totalVatAmount: quote.vatAmount },
                    quote.overallDiscountPercent,
                    quote.currency,
                    quote.data?.overallDiscountAmount ?? null,
                    /* Dung `overallDiscountInputMode` (state local, LUON dong bo
                     * ngay khi go - xem onChange cac o nhap ben duoi) thay vi
                     * `quote.overallDiscountType` (field top-level CHI dong bo
                     * lai sau khi luu+tai lai quote tu server). Doc nham field
                     * top-level bi "lech" tam thoi trong luc dang go lam
                     * isAmountMode tinh sai, roi tinh lai TU % da lam tron thay
                     * vi dung dung so tien da nhap (bug "nhap so chan ra so le"). */
                    overallDiscountInputMode
                  ).grandTotal)}</strong></div>
                </div>
              </div>
            ) : null}

            {beyondStep1 && columnVisibilitySchema?.enableDynamicPaymentPlan && columnVisibilitySchema.layoutType !== 'villa_solution_package' ? (
              <details className={`qc-workspace-card qc-workspace-collapsible-card qc-payment-plan-card${paymentPlanIsComplete ? ' qc-payment-plan-card--complete' : paymentPlanIsEmpty ? '' : ' qc-payment-plan-card--warning'}`} data-testid="qc-payment-plan-card"
                open={paymentPlanCardOpen} onToggle={event => setPaymentPlanCardOpen((event.target as HTMLDetailsElement).open)}>
                <summary className="qc-workspace-card-head qc-workspace-collapsible-summary">
                  <h3>Kế hoạch thanh toán</h3>
                  <span className="qc-workspace-collapsible-hint">{paymentPlanCardOpen ? '(bấm để thu gọn)' : '(bấm để xem)'}</span>
                  <div className="qc-workspace-card-head-badges">
                    <span className={`qc-badge ${paymentPlanBadgeClass}`}>{paymentPlanBadgeText}</span>
                    {!paymentPlanCardOpen && !paymentPlanIsEmpty ? (
                      <span className="qc-workspace-collapsible-hint">Khách thanh toán: {formatMoney(paymentPlanTotalAmount)}</span>
                    ) : null}
                  </div>
                </summary>
              <PaymentPlanEditor rows={paymentPlanRows}
                currency={workspaceCurrency}
                finalPayable={paymentPlanFinalPayable}
                disabled={!canEdit || !isDraft || isLockedForReview}
                onChange={paymentPlan => {
                  quoteContentRevisionRef.current += 1;
                  if (quote) setQuote(current => current ? { ...current, data: { ...current.data, paymentPlan } } : current);
                  else setDraftPaymentPlan(paymentPlan);
                }} />
              </details>
            ) : null}
            <details className="qc-workspace-card qc-workspace-collapsible-card" data-testid="qc-custom-blocks-card">
              <summary className="qc-workspace-card-head qc-workspace-collapsible-summary">
                <h3>Nội dung bổ sung</h3>
                <span className="qc-workspace-collapsible-hint">(cấp báo giá · bấm để xem)</span>
              </summary>
            <fieldset disabled={!canEdit || !isDraft || isLockedForReview} style={{ border: 0, padding: 0, margin: 0 }}>
              <CustomBlocksEditor blocks={quote?.data.customBlocks || draftCustomBlocks} onChange={customBlocks => {
                quoteContentRevisionRef.current += 1;
                if (quote) setQuote(current => current ? { ...current, data: { ...current.data, customBlocks } } : current);
                else setDraftCustomBlocks(customBlocks);
              }} />
            </fieldset>
            </details>

            {stage === 'technical' || stage === 'request' ? (
              // Gop Buoc 1+2: hien san khoi ban giao ngay tu luc con o
              // 'request' (truoc khi Sale kip them hang muc/quote tu tao
              // xong) - dung tinh than "man hinh gop" thay vi doi dung
              // stage==='technical' (chi co that sau khi auto-create xong).
              <details className="qc-workspace-card qc-workspace-collapsible-card" open={handoffCardOpen} onToggle={event => setHandoffCardOpen((event.target as HTMLDetailsElement).open)}>
                <summary className="qc-workspace-card-head qc-workspace-collapsible-summary">
                  <h3>Bàn giao kỹ thuật → người phụ trách báo giá</h3>
                  <span className="qc-workspace-collapsible-hint">{handoffCardOpen ? '(bấm để thu gọn)' : '(bấm để xem)'}</span>
                  <div className="qc-workspace-card-head-badges">
                    {checklistDirty ? <span className="qc-badge qc-badge-amber">Có thay đổi chưa lưu</span> : null}
                  </div>
                </summary>
                <div className="qc-workspace-checklist">
                  {([
                    ['scopeConfirmed', 'scopeNote', 'Phạm vi (Scope)'],
                    ['costConfirmed', 'costNote', 'Giá vốn (Cost)'],
                    ['timelineConfirmed', 'timelineNote', 'Tiến độ (Timeline)'],
                    ['assumptionConfirmed', 'assumptionNote', 'Giả định/Ngoại lệ'],
                  ] as const).map(([confirmedKey, noteKey, label]) => (
                    <label className="qc-workspace-checklist-item" key={confirmedKey}>
                      <input
                        type="checkbox"
                        checked={Boolean(checklistDraft?.[confirmedKey])}
                        disabled={!canEdit || !isDraft}
                        onChange={event =>
                          setChecklistDraft(prev => (prev ? { ...prev, [confirmedKey]: event.target.checked } : prev))
                        }
                      />
                      <div>
                        <strong>{label}</strong>
                        <input
                          type="text"
                          className="qc-workspace-note-input"
                          placeholder="Ghi chú..."
                          value={checklistDraft?.[noteKey] || ''}
                          disabled={!canEdit || !isDraft}
                          onChange={event =>
                            setChecklistDraft(prev => (prev ? { ...prev, [noteKey]: event.target.value } : prev))
                          }
                        />
                      </div>
                    </label>
                  ))}
                  <textarea
                    className="qc-workspace-handoff-note"
                    placeholder="Ghi chú bàn giao..."
                    value={checklistDraft?.handoffNote || ''}
                    disabled={!canEdit || !isDraft}
                    onChange={event => setChecklistDraft(prev => (prev ? { ...prev, handoffNote: event.target.value } : prev))}
                  />
                </div>
              </details>
            ) : null}

            {/* Card "Phân công & SLA" READ-ONLY o cot chinh (chi hien stage
             * 'request') DA BO - yeu cau ro rang "chỗ Phân công & SLA này để
             * sidebar bên phải chứ k phải cái kia" - CHI CON DUNG 1 noi DUY
             * NHAT hien thi/sua Presale/Sale/SLA la card cung ten trong
             * <aside className="qc-workspace-side"> (luon hien moi stage,
             * sua truc tiep tai do - xem phia tren), tranh trung lap 2 noi
             * gay nham lan "sua o dau moi dung". */}

            {stage === 'pricing' ? (
              <div className="qc-workspace-card">
                <div className="qc-workspace-card-head">
                  <h3>Chuẩn bị hoàn tất giá bán</h3>
                </div>
                <ul className="qc-readiness-list">
                  {([
                    // BUG THAT DA GAP ("chỗ anh dũng có full r mà sao chỗ ni
                    // báo chưa"): itemsDraft.every() truoc day chay tren CA
                    // dong Section (row_type='section', luon co unitPrice=0
                    // theo dung thiet ke - khong tinh tien) - CHI CAN co 1
                    // Muc cha la check nay luon bao "Chưa" du MOI hang muc
                    // that (row_type='item') da co gia ban day du. Loc chi
                    // con hang muc THAT truoc khi check, dung y het bug
                    // hasCostData da sua o backend (_quote_cost_summary).
                    (() => {
                      const realItems = itemsDraft.filter(i => i.rowType !== 'section');
                      return ['Tất cả hạng mục đã có giá bán', realItems.length > 0 && realItems.every(i => (i.unitPrice || 0) > 0)] as const;
                    })(),
                    // "Đã có điều khoản thanh toán" da BO KHOI danh sach nay
                    // - khong con la dieu kien bat buoc de chuyen pricing->
                    // review (migration 109_quote_payment_terms_not_required.sql,
                    // DA APPLY THAT), giu no o day se hien "Chưa" gay hieu
                    // nham sai la van con chan buoc chuyen tiep.
                    ['Đã có dữ liệu margin', hasCostData],
                    ['Đã xác nhận chiết khấu (có thể 0%)', quote ? quote.subtotalAmount != null : true],
                    ['SLA đã nhập', Boolean(quote?.slaDueAt || draftSlaDueAt)],
                  ] as const).map(([label, done]) => (
                    <li key={label} className={`qc-readiness-item ${done ? 'is-done' : 'is-missing'}`}>
                      <span className="qc-readiness-status">{done ? 'Có' : 'Chưa'}</span>
                      <span className="qc-readiness-label">{label}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {stage === 'technical' ? (
              <div className="qc-workspace-card">
                <h3>Tóm tắt dữ liệu bàn giao</h3>
                <div className="qc-workspace-summary-row">
                  <span>Số hạng mục</span>
                  <strong>{rootItems.length}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Tổng giá vốn</span>
                  <strong>{hasCostData ? formatMoney(rootItems.reduce((sum, i) => sum + (i.costTotal || 0), 0)) : 'Chưa có dữ liệu'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Hạng mục thiếu giá vốn</span>
                  <strong className={itemsMissingCost.length ? 'qc-cell-margin-bad' : undefined}>{itemsMissingCost.length}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Presale</span>
                  <strong>{ownerNameFor(quote?.technicalOwnerId)}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Sale nhận bàn giao</span>
                  <strong>{ownerNameFor(quote?.quoteOwnerId)}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>SLA còn lại</span>
                  <strong>{quote?.slaDueAt ? formatDate(quote.slaDueAt) : 'Chưa đặt SLA'}</strong>
                </div>
                {checklistDirty ? (
                  <div className="qc-workspace-note-box qc-workspace-note-box--warn">Có thay đổi checklist chưa lưu.</div>
                ) : null}
              </div>
            ) : null}

            {stage === 'request' || stage === 'technical' || stage === 'pricing' ? (
              <div className="qc-workspace-card">
                <h3>{stage === 'request' ? 'Lịch sử yêu cầu' : stage === 'technical' ? 'Lịch sử xử lý' : 'Activity'}</h3>
                {(() => {
                  const grouped = groupActivityEntries(activity);
                  const visible = activityExpanded ? grouped : grouped.slice(0, ACTIVITY_COLLAPSED_LIMIT);
                  return (
                    <>
                      <ul className={`qc-workspace-activity${activityExpanded ? ' qc-workspace-activity--scroll' : ''}`}>
                        {activity.length === 0 ? (
                          <li className="qc-workspace-muted">{quote ? 'Chưa có hoạt động nào.' : 'Yêu cầu chưa được lưu.'}</li>
                        ) : null}
                        {visible.map(({ entry, count }) => (
                          <li key={entry.id}>
                            <strong>{nameFor(entry.actorId)}</strong> {activityLogTail(entry)}{count > 1 ? ` (x${count})` : ''}
                            <div className="qc-row-sub">{relativeTime(entry.createdAt)}</div>
                          </li>
                        ))}
                      </ul>
                      {grouped.length > ACTIVITY_COLLAPSED_LIMIT ? (
                        <button type="button" className="qc-mini-btn" onClick={() => setActivityExpanded(v => !v)}>
                          {activityExpanded ? 'Thu gọn' : `Xem tất cả (${grouped.length})`}
                        </button>
                      ) : null}
                    </>
                  );
                })()}
              </div>
            ) : null}
          </div>

          <aside className="qc-workspace-side">
            {/* "Phân công & SLA để bên sidebar luôn" - LUON hien (khong gate
             * theo stage/draft) o dau sidebar, tach khoi info-strip chinh
             * (Khach hang/Du an/Co hoi/Mau bao gia/Loai bao gia). Giu NGUYEN
             * y het logic/component cu (SearchableSelect + assignOwner +
             * computeQuoteSla...), chi doi VI TRI render. */}
            <div className="qc-workspace-card qc-workspace-assignment-card">
              <h3>Phân công &amp; SLA</h3>
              <div className="qc-workspace-assignment-grid">
                <div data-qc-required="presale">
                  <span className="qc-workspace-info-label">Presale <span className="qc-required-mark">*</span></span>
                  {!quote || (isDraft && canEdit) ? (
                    presaleUsers === null || saleUsers === null ? (
                      <span className="qc-workspace-muted" style={{ fontSize: 12 }}>Đang tải danh sách Presale…</span>
                    ) : businessRoleUsers.length === 0 ? (
                      <NoStaffConfigured isAdminOrLeader={isAdminOrLeader} />
                    ) : (
                      <SearchableSelect
                        value={quote ? quote.technicalOwnerId || '' : draftTechnicalOwnerId}
                        onChange={value => { if (value) clearRequiredError('presale'); quote ? void assignOwner('technicalOwnerId', value) : setDraftTechnicalOwnerId(value); }}
                        options={businessRoleUsers.map(a => ({ value: a.id, label: ownerOptionLabel(a) }))}
                        placeholder="Chưa gán"
                      />
                    )
                  ) : (
                    <strong>{ownerNameFor(quote.technicalOwnerId)}</strong>
                  )}
                  {requiredFieldErrors.presale ? <p className="qc-field-error">{requiredFieldErrors.presale}</p> : null}
                </div>
                <div data-qc-required="sale">
                   <span className="qc-workspace-info-label">Sale <span className="qc-required-mark">*</span></span>
                  {!quote || (isDraft && canEdit) ? (
                    presaleUsers === null || saleUsers === null ? (
                      <span className="qc-workspace-muted" style={{ fontSize: 12 }}>Đang tải danh sách Sale…</span>
                    ) : businessRoleUsers.length === 0 ? (
                      <NoStaffConfigured isAdminOrLeader={isAdminOrLeader} />
                    ) : (
                      <SearchableSelect
                        value={quote ? quote.quoteOwnerId || '' : draftQuoteOwnerId}
                        onChange={value => { if (value) clearRequiredError('sale'); quote ? void assignOwner('quoteOwnerId', value) : setDraftQuoteOwnerId(value); }}
                        options={businessRoleUsers.map(a => ({ value: a.id, label: ownerOptionLabel(a) }))}
                        placeholder="Chưa gán"
                      />
                    )
                  ) : (
                    <strong>{ownerNameFor(quote.quoteOwnerId)}</strong>
                  )}
                  {requiredFieldErrors.sale ? <p className="qc-field-error">{requiredFieldErrors.sale}</p> : null}
                </div>
                <div data-qc-required="sla">
                  <span className="qc-workspace-info-label" title="Hạn xử lý NỘI BỘ - khác hoàn toàn 'Hiệu lực đến' (hiệu lực báo giá với khách hàng)">
                    SLA / Hạn hoàn tất nội bộ <span className="qc-required-mark">*</span>
                  </span>
                  {!quote ? (
                    <input
                      key="sla-draft"
                      type="datetime-local"
                      className="qc-cell-input"
                      value={draftSlaDueAt}
                      onChange={e => { setDraftSlaDueAt(e.target.value); if (e.target.value) clearRequiredError('sla'); }}
                    />
                  ) : (stage === 'request' || stage === 'technical') && canEdit ? (
                    // SLA sua duoc o CA 'request' va 'technical' (bubble 1 gop 2 stage nay): truoc day chi 'request' nen sau khi gui yeu cau
                    // xu ly SLA thanh chu, bao gia QUA HAN khong co cho nao tren giao dien de doi han (admin cung khong).
                    // key rieng voi input tren - tranh React tuong "cung 1
                    // input" roi bao "controlled -> uncontrolled" khi quote
                    // tu dong duoc tao xong (tu !quote sang co quote NGAY
                    // TRONG 1 phien, khong qua remount) vi input tren dung
                    // value (controlled) con input nay dung defaultValue
                    // (uncontrolled) - key khac buoc React unmount/mount lai
                    // thay vi doi props tren cung 1 DOM node.
                    <input
                      key="sla-existing"
                      type="datetime-local"
                      className="qc-cell-input"
                      defaultValue={isoToDatetimeLocalValue(quote.slaDueAt)}
                      onBlur={e => void updateQuoteSlaDueAt(e.target.value)}
                    />
                  ) : (
                    <strong>{quote.slaDueAt ? formatDate(quote.slaDueAt) : 'Chưa đặt SLA'}</strong>
                  )}
                  {(() => {
                    const sla = computeQuoteSla({
                      slaDueAt: quote ? quote.slaDueAt : (draftSlaDueAt ? new Date(draftSlaDueAt).toISOString() : null),
                      completedAt: quote?.completedAt,
                      sentAt: quote?.sentAt,
                    });
                    if (sla.status === 'not_set') return null;
                    return (
                      <div
                        className="qc-row-sub"
                        style={{
                          color: sla.tone === 'danger' ? '#b3261e' : sla.tone === 'warning' ? '#8a6416' : sla.tone === 'success' ? '#148e61' : undefined,
                        }}
                      >
                        {sla.label}{sla.relativeText ? ` · ${sla.relativeText}` : ''}
                      </div>
                    );
                  })()}
                  {requiredFieldErrors.sla ? <p className="qc-field-error">{requiredFieldErrors.sla}</p> : null}
                </div>
              </div>
            </div>

            <button
              type="button"
              className="qc-btn qc-workspace-preview-sidebar-btn qc-workspace-preview-sidebar-btn--accent"
              disabled={!canPreview}
              title={previewDisabledReason}
              onClick={() => setPreviewModalOpen(true)}
            >
              <Eye className="qc-icon" /> Xem bản khách hàng
            </button>

            {/* "Cột hiển thị" DA GOP vao trong popup preview (yeu cau rieng
             * "Gộp lại chức năng Cột hiển thị vào bên trong Xem bản khách
             * hàng") - sidebar CHI CON DUNG 1 nut "Xem bản khách hàng", KHONG
             * con <QuoteColumnVisibilityPicker> rieng o day nua. Xem
             * previewModalOpen ben duoi - dung LAI y het component/state/
             * handler nay (columnVisibilityDraft/handleColumnVisibilityChange/
             * columnVisibilitySchema), chi doi VI TRI render sang header cua
             * popup preview. */}

            {/* "khi tích xong hỏi lại có chắc lưu và hiển thị vậy không" -
             * gio dung window.confirm() ngay trong handleColumnVisibilityChange
             * (xem khai bao ham o tren) - KHONG con ConfirmModal rieng o day
             * nua (bug "k bấm dc luôn" do z-index/stacking context tuy
             * chinh khong dang tin cay khi long trong popup preview). */}

            {/* Yeu cau rieng "mấy card này đẻ bên sidebar phải đi, đang trống
             * kế bên kìa" - o quote da khoa/duyet (khong phai draft), sidebar
             * truoc day RONG (cac card duoi day chi gate theo stage request/
             * technical/pricing/review, khong co nhanh nao cho 'published'/
             * 'ready_to_publish') trong khi cot chinh qua tai 3 card tong
             * hop. Chuyen "Phê duyệt & version"/"Thông tin phát hành" sang
             * day, cung dieu kien !isDraft nhu cot chinh. "Tổng hợp giá" DA
             * CHUYEN xuong ngay duoi khoi "Hạng mục & cấu trúc giá" o cot
             * chinh (yeu cau rieng "cho nằm dưới đít Hạng mục & cấu trúc giá
             * ở bước 3") - xem ngay sau </div> dong khoi items card. */}
            {!isDraft && quote ? (
              <>
                <div className="qc-workspace-card">
                  <h3>Phê duyệt &amp; version</h3>
                  <div className="qc-workspace-summary-row"><span>Version hiện tại</span><strong>V{quote.versionNumber || 1}</strong></div>
                  <div className="qc-workspace-summary-row"><span>Kết quả Rule Engine</span><strong>{ruleEvaluation ? (ruleEvaluation.result === 'pass' ? 'Đạt' : ruleEvaluation.result === 'fail' ? 'Không đạt' : 'Chưa đủ dữ liệu') : 'Chưa đánh giá'}</strong></div>
                  <div className="qc-workspace-summary-row"><span>Phê duyệt</span><strong>{ruleEvaluation?.autoApproveEnabled ? 'Tự động duyệt' : 'Duyệt thủ công'}</strong></div>
                  <div className="qc-workspace-summary-row"><span>Trạng thái public link</span><strong>{quote.publicEnabled ? 'Đang bật' : 'Chưa bật'}</strong></div>
                </div>

                {/* Kết quả báo giá (OUT) - KẾT QUẢ CỦA KHÁCH sau phát hành; đặt ngay dưới "Phê duyệt & version" ở sidebar phải. */}
                <QuoteOutcomeSection quote={quote} onUpdated={updated => { setQuote(updated); void onChanged(); }} />

                {quote.processingStage === 'published' ? (
                  <div className="qc-workspace-card">
                    <h3>{quote.sentAt ? 'Thông tin gửi khách' : 'Thông tin phát hành'}</h3>
                    <div className="qc-workspace-summary-row"><span>Public URL</span><strong>{quote.publicUrl || '—'}</strong></div>
                    <div className="qc-workspace-summary-row"><span>Người phát hành</span><strong>{quote.publishedById ? nameFor(quote.publishedById) : '—'}</strong></div>
                    <div className="qc-workspace-summary-row"><span>Ngày phát hành</span><strong>{quote.publishedAt ? formatDate(quote.publishedAt) : '—'}</strong></div>
                    {/* "Giới hạn xem link báo giá bằng Email hoặc Số điện
                     * thoại" (migration 118) - mac dinh "Không giới hạn"
                     * (khong doi hanh vi cu, ai co link cung xem duoc). CHI 1
                     * trong 3 che do co hieu luc tai 1 thoi diem (radio, khong
                     * phai checkbox+danh sach nhu ban cu) - tranh dut khoat
                     * bug "tắt giới hạn nhưng vẫn yêu cầu Email" da gap truoc
                     * do (khi do dung 1 boolean rieng + danh sach song song,
                     * de "quen" cap nhat 1 trong 2 khi tat). */}
                    <div className="qc-workspace-email-gate">
                      <div className="qc-workspace-access-mode-toggle">
                        <label>
                          <input type="radio" name="quote-public-access-mode" checked={accessMode === 'none'} onChange={() => setAccessModeAndSuggest('none')} />
                          Không giới hạn
                        </label>
                        <label>
                          <input type="radio" name="quote-public-access-mode" checked={accessMode === 'email'} onChange={() => setAccessModeAndSuggest('email')} />
                          Giới hạn theo Email
                        </label>
                        <label>
                          <input type="radio" name="quote-public-access-mode" checked={accessMode === 'phone'} onChange={() => setAccessModeAndSuggest('phone')} />
                          Giới hạn theo Số điện thoại
                        </label>
                      </div>
                      {accessMode === 'email' ? (
                        <AccessAllowListPicker kind="email" value={accessEmailsText} onChange={setAccessEmailsText} suggestions={accessSuggestions} />
                      ) : null}
                      {accessMode === 'phone' ? (
                        <AccessAllowListPicker kind="phone" value={accessPhonesText} onChange={setAccessPhonesText} suggestions={accessSuggestions} />
                      ) : null}
                      <button type="button" className="qc-mini-btn" disabled={accessSaving} onClick={() => void saveAccessRestriction()}>
                        {accessSaving ? 'Đang lưu...' : 'Lưu giới hạn xem link'}
                      </button>
                    </div>
                    {quote.sentAt ? (
                      <>
                        <div className="qc-workspace-summary-row"><span>Người gửi</span><strong>{quote.sentById ? nameFor(quote.sentById) : '—'}</strong></div>
                        <div className="qc-workspace-summary-row"><span>Ngày gửi</span><strong>{formatDate(quote.sentAt)}</strong></div>
                        {(() => {
                          const sla = computeQuoteSla({ slaDueAt: quote.slaDueAt, completedAt: quote.completedAt, sentAt: quote.sentAt });
                          return (
                            <div className="qc-workspace-summary-row">
                              <span>SLA</span>
                              <strong style={{ color: sla.tone === 'danger' ? '#b3261e' : sla.tone === 'success' ? '#148e61' : undefined }}>{sla.label}</strong>
                            </div>
                          );
                        })()}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
            {stage === 'request' ? (
              <div className="qc-workspace-card">
                <h3>Tóm tắt yêu cầu</h3>
                <div className="qc-workspace-summary-row">
                  <span>Khách hàng</span>
                  <strong>{deal?.customerName || (draftCustomerId ? customers.find(c => c.id === draftCustomerId)?.label : null) || 'Chưa chọn'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Dự án</span>
                  <strong>{(projects || []).find(p => p.id === (quote ? quote.projectId : draftProjectId))?.name || 'Bổ sung ở bước 2'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Cơ hội</span>
                  <strong>{opportunityDisplayName || 'Bổ sung ở bước 2'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>SLA</span>
                  <strong>{(quote ? quote.slaDueAt : draftSlaDueAt) ? formatDate(quote ? quote.slaDueAt! : new Date(draftSlaDueAt).toISOString()) : 'Chưa đặt SLA'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Loại báo giá</span>
                  <strong>{currentQuoteTypeCodes.length > 0 ? currentQuoteTypeCodes.map(quoteTypeLabel).join(', ') : 'Bổ sung ở bước 2'}</strong>
                </div>
              </div>
            ) : null}

            {stage === 'technical' ? (
              <div className="qc-workspace-card">
                <h3>Tổng giá vốn</h3>
                <div className="qc-workspace-summary-row">
                  <span>Tổng giá vốn</span>
                  <strong>{hasCostData ? formatMoney(rootItems.reduce((sum, i) => sum + (i.costTotal || 0), 0)) : 'Chưa có dữ liệu'}</strong>
                </div>
                <div className="qc-workspace-summary-row">
                  <span>Hạng mục thiếu giá vốn</span>
                  <strong className={itemsMissingCost.length ? 'qc-cell-margin-bad' : undefined}>{itemsMissingCost.length}</strong>
                </div>
              </div>
            ) : null}
            {stage === 'technical' ? (
              <div className="qc-workspace-card">
                <h3>SLA</h3>
                <div className="qc-workspace-summary-row">
                  <span>Hạn hoàn tất nội bộ</span>
                  <strong>{quote?.slaDueAt ? formatDate(quote.slaDueAt) : 'Chưa đặt SLA'}</strong>
                </div>
              </div>
            ) : null}

            {stage === 'pricing' || stage === 'review' ? (
            <div className="qc-workspace-card">
              <h3>Tổng hợp thương mại</h3>
              {(() => {
                // Tinh LIVE theo bang dang sua (liveCommercialSummary, dung
                // chung cong thuc voi khoi "Giá khách sau CK" ben duoi bang) -
                // TRUOC DAY doc thang quote.totalAmount/vatAmount (gia tri da
                // LUU lan gan nhat), khien khoi nay hien SO CU neu dang sua
                // dang do chua bam Luu, lech han so voi so that trong bang
                // (bug thuc te: "Giá khách sau CK" 114tr nhung "Khách thanh
                // toán" o day van 7.5tr vi chua Luu).
                const s = liveCommercialSummary;
                return (
                  <>
                    <div className="qc-workspace-summary-row">
                      <span>Trước giảm giá</span>
                      <strong>{formatMoney(s.subtotalBeforeDiscount)}</strong>
                    </div>
                    <div className="qc-workspace-summary-row">
                      <span>Giảm giá</span>
                      <strong>{formatMoney(s.totalDiscountAmount)}</strong>
                    </div>
                    <div className="qc-workspace-summary-row">
                      <span>Sau giảm giá</span>
                      <strong>{formatMoney(s.subtotalAfterDiscount)}</strong>
                    </div>
                    <div className="qc-workspace-summary-row">
                      <span>VAT</span>
                      <strong>{formatMoney(s.vatAfterDiscount)}</strong>
                    </div>
                    <div className="qc-workspace-summary-row qc-workspace-summary-row--total">
                      <span>Khách thanh toán</span>
                      <strong>{formatMoney(s.totalAmount)}</strong>
                    </div>
                  </>
                );
              })()}
              <div className="qc-workspace-summary-row">
                <span>Lợi nhuận dự kiến</span>
                <strong className={summaryHasCostData ? 'qc-cell-margin-good' : 'qc-workspace-muted'}>
                  {summaryHasCostData ? formatMoney(liveCommercialSummary.grossProfit ?? 0) : 'Chưa có dữ liệu giá vốn'}
                </strong>
              </div>
              {summaryHasCostData && liveCommercialSummary.grossMarginPercent != null ? (
                <div className="qc-workspace-margin-bar">
                  <div className="qc-workspace-margin-bar-track">
                    <div className="qc-workspace-margin-bar-fill" style={{ width: `${Math.max(0, Math.min(100, liveCommercialSummary.grossMarginPercent))}%` }} />
                  </div>
                  <span>Margin {formatPercentTrim(liveCommercialSummary.grossMarginPercent)}</span>
                </div>
              ) : null}
            </div>
            ) : null}

            {stage === 'pricing' || stage === 'review' ? (
            <div className="qc-workspace-card qc-rule-card">
              <div className="qc-workspace-card-head">
                <div>
                  <h3>Quy tắc phê duyệt</h3>
                  <p className="qc-rule-card-subtitle">
                    {ruleSet ? `${ruleSet.name} · V${ruleSet.version}` : ruleSetLoaded ? 'Chưa cấu hình quy tắc' : 'Đang tải…'}
                  </p>
                </div>
              </div>

              {ruleSet ? (
                <>
                  <ul className="qc-rule-list">
                    {ruleSet.rules.map(rule => {
                      const detail = ruleEvaluation?.details.find(d => d.ruleType === rule.ruleType);
                      const label = RULE_LABELS[rule.ruleType]?.label || rule.ruleType;
                      const statusIcon = !detail ? '•' : detail.status === 'pass' ? '✓' : detail.status === 'fail' ? '✗' : '•';
                      const statusClass = !detail ? 'qc-rule-row--pending' : detail.status === 'pass' ? 'qc-rule-row--pass' : detail.status === 'fail' ? 'qc-rule-row--fail' : 'qc-rule-row--pending';
                      return (
                        <li key={rule.ruleType} className={`qc-rule-row ${statusClass}`}>
                          <span className="qc-rule-row-icon">{statusIcon}</span>
                          <span className="qc-rule-row-label">{label}</span>
                          <span className="qc-rule-row-value">{detail ? detail.actualDisplay : 'Chưa có dữ liệu'}</span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="qc-rule-summary">
                    {!ruleEvaluation
                      ? 'Chưa đủ dữ liệu để đánh giá'
                      : ruleEvaluation.result === 'pass'
                        ? `✓ Đạt ${ruleEvaluation.details.length}/${ruleEvaluation.details.length} quy tắc${ruleEvaluation.autoApproveEnabled ? ' · tự động duyệt' : ''}`
                        : ruleEvaluation.result === 'insufficient_data'
                          ? 'Chưa đủ dữ liệu để đánh giá'
                          : `Không đạt ${ruleEvaluation.details.filter(d => d.status === 'fail').length}/${ruleEvaluation.details.length} quy tắc`}
                  </div>
                </>
              ) : (
                <p className="qc-workspace-muted" style={{ fontSize: 13 }}>
                  {canManageApprovalRules
                    ? 'Chưa có quy tắc phê duyệt nào được cấu hình — vào "Cài đặt báo giá" (menu Quản lý CRM) để thiết lập.'
                    : 'Chưa có quy tắc phê duyệt nào được cấu hình.'}
                </p>
              )}
            </div>
            ) : null}

            {/* Card qc-workspace-actions (Xem bản khách hàng/Gửi khách hàng/
             * link) o stage==='review' DA BO HET - yeu cau rieng "Xem bản
             * khách hàng" trùng header (đã gỡ), roi "gửi khách hàng đang
             * chờ duyệt dỡ luôn đi": "Gửi khách hàng" o day LUON disabled
             * (sendDisabledReason luon = "Báo giá chưa được duyệt" khi
             * stage==='review', vi quote.status CHI thanh 'approved' SAU KHI
             * roi khoi stage nay - xem approveNow()/RPC quote_approve) - nut
             * khong bao gio bam duoc o day, chi la UI chet. 3 khoi con lai
             * trong card (copy/khoá/mở link) deu dieu kien
             * quote?.status==='approved' nen CUNG khong bao gio hien khi con
             * o 'review' (status chi approved SAU stage nay) - ca card rong
             * khong con gi de hien, bo han thay vi de trong. */}

            {stage === 'request' || stage === 'pricing' || stage === 'review' ? (
            <div className="qc-workspace-card">
              <h3>Kiểm tra dữ liệu</h3>
              <ul className="qc-workspace-checks">
                <li className={deal ? 'ok' : 'pending'}>Đã có thông tin khách hàng</li>
                {/* BUG THAT DA GAP: rootItems = quote?.items (chi co gia tri
                 * SAU KHI quote da tao that) - o che do tao moi (!quote),
                 * rootItems LUON RONG du go bao nhieu hang muc di nua, khien
                 * o nay khong bao gio hien "da xong" cho toi khi bam Bàn
                 * giao xong. Doc tu itemsDraft (ban nhap dang go) khi chua
                 * co quote that thay vi rootItems. */}
                <li className={(quote ? rootItems.length > 0 : itemsDraft.length > 0) ? 'ok' : 'pending'}>Đã có hạng mục và chi phí</li>
                <li className={(quote ? hasCostData : itemsDraft.some(item => item.markupPercent != null || item.unitPrice != null)) ? 'ok' : 'pending'}>Đã nhập giá bán/Markup</li>
                {/* "Đã có điều khoản thanh toán"/"Đã mô tả phạm vi công việc"
                 * da BO KHOI checklist nay theo yeu cau - ca 2 deu KHONG bat
                 * buoc (dieu khoan thanh toan van con bat buoc rieng o buoc
                 * pricing->review qua "Chuẩn bị hoàn tất giá bán" ben tren,
                 * scope thi khong con bat buoc dau nao ca - xem migration
                 * 108_quote_scope_not_required.sql). */}
              </ul>
              {marginBelowThreshold ? (
                <div className="qc-workspace-note-box qc-workspace-note-box--warn">
                  Cảnh báo: margin {quote?.grossMarginPercent?.toFixed(2)}% dưới ngưỡng tham chiếu 20%.
                </div>
              ) : null}
            </div>
            ) : null}

            {/* Card "Preview khách hàng" lon (o sidebar) DA BO - "Xem bản
             * khách hàng" gio la 1 nut full-width rieng ngay dau sidebar
             * (xem .qc-workspace-preview-sidebar-btn ngay ben tren, sau card
             * "Phân công & SLA") theo yeu cau moi nhat "Chuyển Xem bản khách
             * hàng sang sidebar phải" - dung LAI DUNG canPreview/
             * previewDisabledReason/setPreviewModalOpen, khong tao luong
             * preview moi nao. */}

            {stage === 'request' || stage === 'technical' || stage === 'review' ? (
            <div className="qc-workspace-card">
              <h3>{stage === 'request' ? 'Activity ngắn' : 'Activity & handoff'}</h3>
              {(() => {
                const grouped = groupActivityEntries(activity);
                const visible = activityExpanded ? grouped : grouped.slice(0, ACTIVITY_COLLAPSED_LIMIT);
                return (
                  <>
                    <ul className={`qc-workspace-activity${activityExpanded ? ' qc-workspace-activity--scroll' : ''}`}>
                      {activity.length === 0 ? (
                        <li className="qc-workspace-muted">{quote ? 'Chưa có hoạt động nào.' : 'Yêu cầu chưa được lưu.'}</li>
                      ) : null}
                      {visible.map(({ entry, count }) => (
                        <li key={entry.id}>
                          <strong>{nameFor(entry.actorId)}</strong> {ACTIVITY_LABELS[entry.action] || entry.action}{count > 1 ? ` (x${count})` : ''}
                          <div className="qc-row-sub">{relativeTime(entry.createdAt)}</div>
                        </li>
                      ))}
                    </ul>
                    {grouped.length > ACTIVITY_COLLAPSED_LIMIT ? (
                      <button type="button" className="qc-mini-btn" onClick={() => setActivityExpanded(v => !v)}>
                        {activityExpanded ? 'Thu gọn' : `Xem tất cả (${grouped.length})`}
                      </button>
                    ) : null}
                  </>
                );
              })()}
            </div>
            ) : null}
            {quote?.data?.excelImport ? <ExcelImportSnapshotCard snapshot={quote.data.excelImport as QuoteExcelImportSnapshot} /> : null}
          </aside>
        </div>

        <div className="qc-workspace-footer">
          {!quote ? (
            <>
              {/* "Lưu / Chỉnh sửa" chuyen tu header xuong day, dat KE nut
               * "Bàn giao" - đổi ten thanh "Lưu / Bản nháp" + o mau TRANG
               * (qc-btn thuong, khong phai qc-btn-primary) de khong canh
               * tranh voi nut hanh dong chinh "Bàn giao". Nut "Huỷ" rieng
               * DA BO - bam X o header da hieu ngam la Huỷ, khong can lap
               * lai 1 nut chu rieng nua. */}
              <button type="button" className="qc-btn" disabled={busy} aria-busy={busy && activeAction === 'draftSave'} onClick={() => void createRequest(false)}>
                {actionButtonContent('draftSave', 'Lưu / Bản nháp')}
              </button>
              <button
                type="button"
                className="qc-btn qc-btn-primary"
                disabled={busy}
                aria-busy={busy && activeAction === 'handoff'}
                onClick={() => void createRequest(true)}
              >
                {actionButtonContent('handoff', 'Bàn giao')}
              </button>
            </>
          ) : !isDraft ? (
            <>
              <button type="button" className="qc-btn" disabled={busy} onMouseDown={markClosingIntent} onClick={requestWorkspaceClose}>← Danh sách</button>
              {quote.status === 'approved' ? (
                <>
                  <button type="button" className="qc-btn" disabled={!canPreview} title={previewDisabledReason} onClick={() => setPreviewModalOpen(true)}>
                    <Eye className="qc-icon" /> Xem bản khách hàng
                  </button>
                  {quote.processingStage === 'published' ? (
                    <>
                      {quote.publicEnabled ? (
                        <>
                          <button type="button" className="qc-btn" onClick={() => void copyPublicLink()}>
                            <Link2 className="qc-icon" /> Sao chép link báo giá
                          </button>
                          <button type="button" className="qc-btn" onClick={printPublicQuotePdf}>
                            <Printer className="qc-icon" /> In PDF
                          </button>
                          {/* "cho nút xuất excel khi hoàn thành tới bước duyệt
                           * trước chữ khóa link" (CloudGate qua Zalo, 2026-11-20) */}
                          <button type="button" className="qc-btn" disabled={exportingExcel} onClick={() => void handleExportQuoteExcel()}>
                            <FileSpreadsheet className="qc-icon" /> {exportingExcel ? 'Đang xuất...' : 'Xuất Excel'}
                          </button>
                          <button type="button" className="qc-btn" disabled={busy} onClick={() => void revokePublicLinkFromWorkspace()}>
                            Khoá link
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="qc-workspace-footer-note">Link báo giá đã bị khoá</span>
                          <button type="button" className="qc-btn" disabled={busy} onClick={() => void enablePublicLinkFromWorkspace()}>
                            Mở lại link
                          </button>
                        </>
                      )}
                      {quote.sentAt ? (
                        <>
                          <button type="button" className="qc-btn" onClick={() => void viewDeliveryLog()}>
                            <History className="qc-icon" /> Xem lịch sử gửi
                          </button>
                          <button
                            type="button"
                            className="qc-btn qc-btn-primary"
                            disabled={Boolean(sendDisabledReason)}
                            title={sendDisabledReason}
                            onClick={() => void openSendModal()}
                          >
                            <Send className="qc-icon" /> Gửi lại
                          </button>
                          <span className="qc-workspace-footer-note">
                            Đã gửi{quote.sentAt ? ` · ${relativeTime(quote.sentAt)}` : ''}
                          </span>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="qc-btn qc-btn-primary"
                          disabled={Boolean(sendDisabledReason)}
                          title={sendDisabledReason}
                          onClick={() => void openSendModal()}
                        >
                          <Send className="qc-icon" /> Gửi khách hàng
                        </button>
                      )}
                    </>
                  ) : (
                    <button type="button" className="qc-btn qc-btn-primary" onClick={() => setPublishModalOpen(true)}>
                      Phát hành
                    </button>
                  )}
                </>
              ) : null}
              <span className="qc-workspace-footer-note">
                Version đã khoá{versionButtonState.disabled ? '' : ' · Tạo revision để sửa'}
              </span>
            </>
          ) : (
            <>
              <button type="button" className="qc-btn" disabled={busy} onMouseDown={markClosingIntent} onClick={requestWorkspaceClose}>← Danh sách</button>
              {(stage === 'request' || stage === 'technical') && canEdit ? (
                // MOT nut duy nhat cho ca Buoc 1 gop (request VA technical la
                // CUNG 1 buoc UI "Yêu cầu & Kỹ thuật") - khong con tach thanh
                // "Gửi yêu cầu xử lý" roi "Bàn giao xử lý giá" nhu 2 luot bam
                // lien tiep (bug that da gap: nhin nhu Buoc 1 chay 2 lan).
                // handoffStep1ToPricing() tu xu ly ca 2 hop (request-
                // >technical NEU can, roi ->pricing) trong CUNG 1 lan bam.
                <>
                  <button type="button" className="qc-btn" disabled={busy} aria-busy={busy && activeAction === 'draftSave'} title="Lưu bản nháp báo giá" onClick={() => void persistQuote({}).then(() => showToast(true, 'Đã lưu bản nháp.'))}>Lưu</button>
                  <button
                    type="button"
                    className="qc-btn qc-btn-primary"
                    disabled={busy || itemsMissingCost.length > 0 || (stage === 'request' && !quote?.slaDueAt)}
                    aria-busy={busy && activeAction === 'handoff'}
                    title={
                      stage === 'request' && !quote?.slaDueAt
                        ? 'Cần đặt SLA / hạn hoàn tất nội bộ trước khi Bàn giao'
                        : itemsMissingCost.length > 0
                        ? `Còn ${itemsMissingCost.length} hạng mục chưa nhập giá vốn hoặc chưa đánh dấu "Không áp dụng"`
                        : undefined
                    }
                    onClick={() => void handoffStep1ToPricing()}
                  >
                    {actionButtonContent('handoff', 'Bàn giao')}
                  </button>
                </>
              ) : null}
              {stage === 'pricing' && canEdit ? (
                <>
                  <button type="button" className="qc-btn" disabled={busy} aria-busy={busy && activeAction === 'draftSave'} onClick={() => void persistQuote({}).then(() => showToast(true, 'Đã lưu báo giá.'))}>{actionButtonContent('draftSave', 'Lưu')}</button>
                  <button
                    type="button"
                    className="qc-btn qc-btn-primary"
                    disabled={busy || !canReadyForApproval}
                    aria-busy={busy && activeAction === 'reviewPricing'}
                    title={!canReadyForApproval ? 'Cần ít nhất 1 hạng mục và tổng tiền > 0 trước khi gửi duyệt' : !quote?.projectId ? 'Cần chọn Dự án trước khi gửi duyệt' : undefined}
                    onClick={() => handoffPricingToReview()}
                  >
                    {actionButtonContent('reviewPricing', 'Hoàn tất phần giá bán')}
                  </button>
                </>
              ) : null}
              {stage === 'review' ? (
                <>
                  <button type="button" className="qc-btn" disabled={!canPreview} title={previewDisabledReason} onClick={() => setPreviewModalOpen(true)}>
                    <Eye className="qc-icon" /> Xem bản khách hàng
                  </button>
                  {canEdit ? (
                    <button type="button" className="qc-btn" disabled={busy} onClick={() => setRequestChangesModalOpen(true)}>
                      Yêu cầu chỉnh sửa
                    </button>
                  ) : null}
                  {canApprove ? (
                    <button type="button" className="qc-btn qc-btn-primary" disabled={busy} onClick={() => setApproveModalOpen(true)}>
                      <CheckCircle2 className="qc-icon" /> Duyệt báo giá
                    </button>
                  ) : (
                    <span className="qc-workspace-footer-note">Chờ người có quyền duyệt (Admin hoặc được cấp quyền) xử lý.</span>
                  )}
                </>
              ) : null}
            </>
          )}
        </div>
      </div>

      {quote && versionModalOpen ? (
        <div className="qc-modal-backdrop">
          <div className="qc-deal-picker">
            <h3>Tạo phiên bản V{(quote.versionNumber || 1) + 1}</h3>
            <p className="qc-workspace-note">Báo giá {quote.quoteNumber} · giữ nguyên version cũ để đối chiếu</p>
            <label className="qc-workspace-info-label">Lý do tạo revision</label>
            <select className="crm-input" value={versionReason} onChange={event => setVersionReason(event.target.value)}>
              {VERSION_REASONS.map(reason => (
                <option key={reason.value} value={reason.value}>{reason.label}</option>
              ))}
            </select>
            <div className="qc-workspace-note-box">
              Version {quote.versionNumber || 1} sẽ được giữ nguyên, không sửa được nữa. Toàn bộ dữ liệu sẽ copy sang bản nháp mới.
            </div>
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" onClick={() => setVersionModalOpen(false)}>Huỷ</button>
              <button type="button" className="qc-btn qc-btn-primary" disabled={busy} onClick={() => void confirmCreateVersion()}>
                Tạo version mới
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <CustomerAddDrawer
        open={customerDrawerOpen}
        currentUser={user ?? null}
        onClose={() => setCustomerDrawerOpen(false)}
        onCreated={customerId => void handleCustomerCreated(customerId)}
      />

      {/* "+ Tạo người liên hệ mới" tại chỗ tu dropdown "Người liên hệ" - form
       * nho gon (chi Ho ten, SDT, Email, du de tao nhanh 1 Contact roi tu
       * chon lai ngay), KHONG phai ban sao trang quan ly Contact day du
       * (CrmContactsPanel.tsx) - dung LAI dung endpoint API cua trang do. */}
      {createContactOpen ? (
        <div className="crm-modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !createContactBusy) setCreateContactOpen(false); }}>
          <div className="crm-modal" onClick={event => event.stopPropagation()}>
            <header className="crm-modal-header">
              <h2 className="crm-modal-title">Tạo người liên hệ mới</h2>
              <button type="button" className="crm-modal-close" onClick={() => setCreateContactOpen(false)} aria-label="Đóng">×</button>
            </header>
            <form
              id="qcCreateContactForm"
              className="crm-modal-body"
              onSubmit={event => { event.preventDefault(); void submitCreateContact(); }}
            >
              {createContactError ? <p className="crm-error">{createContactError}</p> : null}
              <div className="crm-form-grid">
                <label className="crm-field">
                  <span>Họ tên <b>*</b></span>
                  <input autoFocus value={createContactName} onChange={e => setCreateContactName(e.target.value)} />
                </label>
                <label className="crm-field">
                  <span>Số điện thoại</span>
                  <input value={createContactPhone} onChange={e => setCreateContactPhone(e.target.value)} type="tel" />
                </label>
                <label className="crm-field">
                  <span>Email</span>
                  <input value={createContactEmail} onChange={e => setCreateContactEmail(e.target.value)} type="email" />
                </label>
              </div>
            </form>
            <footer className="crm-modal-footer">
              <button type="button" className="crm-cancel-button" onClick={() => setCreateContactOpen(false)} disabled={createContactBusy}>Hủy</button>
              <button type="submit" form="qcCreateContactForm" className="crm-save-button" disabled={createContactBusy}>
                {createContactBusy ? 'Đang lưu...' : 'Lưu'}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {quoteTypeQuickAddOpen ? (
        <CrmCategoryQuickModal
          categoryType="crm_quote_type"
          onClose={() => setQuoteTypeQuickAddOpen(false)}
          onSaved={category => {
            setQuoteTypeQuickAddOpen(false);
            invalidateCrmCategoryCache('crm_quote_type');
            void reloadQuoteTypeOptions(true).then(() => {
              if (category.code) toggleQuoteTypeCode(category.code);
            });
          }}
        />
      ) : null}

      {quoteTypeManageOpen ? (
        <CrmCategoryManageDrawer
          categoryType="crm_quote_type"
          onClose={() => setQuoteTypeManageOpen(false)}
          onChanged={() => {
            invalidateCrmCategoryCache('crm_quote_type');
            void reloadQuoteTypeOptions(true);
          }}
        />
      ) : null}

      <ProjectFormModal
        open={projectModalOpen}
        customerId={effectiveCustomerIdForProjects || ''}
        customerName={quote ? deal?.customerName || 'Khách hàng hiện tại' : customers.find(c => c.id === draftCustomerId)?.label || 'Khách hàng hiện tại'}
        currentUserId={user?.id ?? null}
        onClose={() => setProjectModalOpen(false)}
        onSaved={created => {
          setProjectModalOpen(false);
          if (!created) return;
          setProjects(prev => [...(prev || []), created]);
          if (quote) void updateQuoteProject(created.id);
          else setDraftProjectId(created.id);
        }}
      />

      <CreateOpportunityDrawer
        open={dealModalOpen}
        customer={dealModalCustomer}
        currentUser={user ?? null}
        suppressNavigation
        onClose={() => setDealModalOpen(false)}
        onCreated={created => {
          if (created) {
            setLocallyCreatedDeals(prev => [...prev, created]);
            setDraftDealId(created.id);
            if (created.projectId) setDraftProjectId(created.projectId);
          }
          setDealModalOpen(false);
        }}
      />

      {previewModalOpen ? (() => {
        // BUG THAT DA GAP ("bấm Preview khách hàng ở bước 1 ra bảng cũ chứ
        // không hiện bản PDF"): xem giai thich day du o khai bao
        // draftSelectedForm/draftPreviewData/draftPreviewTotals o tren -
        // resolve schema tu quote THAT (da luu) HOAC tu mau bao gia da chon
        // trong dropdown (che do tao moi, chua luu) - CHI khi ca 2 deu
        // khong co (chua chon mau nao ca) moi roi ve ban rut gon cu.
        const previewSchema = quote?.formSnapshot || draftSelectedForm?.schemaJson;
        return (
      <>
      <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setPreviewModalOpen(false); }}>
          <div className={`qc-workspace-preview-modal${previewSchema ? ' qc-workspace-preview-modal--doc' : ''}`}>
            <div className="qc-workspace-modal-head">
              <h3>{quote ? 'Bản xem trước cho khách hàng' : 'Bản xem trước'}</h3>
              <div className="qc-workspace-card-head-badges">
                {/* Đã chuyển nút sửa thành icon bút chì ngay cạnh tiêu đề "THÔNG TIN KHÁCH HÀNG" và "Người liên hệ" trong tờ báo giá */} 
                {/* "Cột hiển thị" gop vao NGAY TRONG popup preview (yeu cau
                 * rieng "Gộp lại chức năng Cột hiển thị vào bên trong Xem
                 * bản khách hàng... tại góc trên bên phải") - dung LAI DUNG
                 * component/state/handler cu (columnVisibilityDraft/
                 * handleColumnVisibilityChange/columnVisibilitySchema), CHI
                 * doi vi tri render tu sidebar sang day. Bat/tat cot cap
                 * nhat NGAY quoteData.visibleColumns ma QuoteDocumentRenderer
                 * ben duoi dang doc, nen ban preview dang mo phan anh ket
                 * qua ngay lap tuc, khong can dong/mo lai popup. */}
                {previewSchema && columnVisibilitySchema ? (
                  <QuoteColumnVisibilityPicker
                    schema={columnVisibilitySchema}
                    draft={columnVisibilityDraft}
                    onChange={handleColumnVisibilityChange}
                    quoteFormId={quote?.quoteFormId || draftFormId || defaultFormId}
                    readOnly={false /* cho doi cot hien thi ca khi cho duyet/da duyet */}
                  />
                ) : null}
                {/* "chỉnh xoay ngang, xoay dọc, căn chỉnh cột ở đây luôn" -
                 * toolbar Dọc/Ngang + Đặt lại độ rộng cột + In/Tải PDF nam
                 * TRUC TIEP trong header popup nay (khong con nut "Xem trước
                 * khi in" mo THEM 1 lop modal rieng nhu truoc - bug tung gap
                 * "In/Tải trực tiếp tại đây" (phân trang "11 trang, lặp
                 * letterhead") da duoc fix rieng qua cac rule position:static
                 * !important cho .qc-modal-backdrop/.qc-workspace-preview-
                 * modal, xem quotes.css, nen gio in thang tu day an toan). */}
                {previewSchema ? (
                  <div className="quote-print-preview-orientation-group" role="group" aria-label="Hướng giấy">
                    <button
                      type="button"
                      className={`quote-print-preview-btn${printOrientation === 'portrait' ? ' is-active' : ''}`}
                      onClick={() => setPrintOrientation('portrait')}
                    >
                      <RectangleVertical className="quote-print-preview-icon" /> Dọc
                    </button>
                    <button
                      type="button"
                      className={`quote-print-preview-btn${printOrientation === 'landscape' ? ' is-active' : ''}`}
                      onClick={() => setPrintOrientation('landscape')}
                    >
                      <RectangleHorizontal className="quote-print-preview-icon" /> Ngang
                    </button>
                  </div>
                ) : null}
                {previewSchema ? (
                  <button
                    type="button"
                    className="qc-mini-btn"
                    title="Kéo viền phải mỗi cột trong bảng để chỉnh độ rộng, sau đó bấm In"
                    onClick={() => {
                      setPrintColumnWidths(null);
                      setPrintResetKey(key => key + 1);
                    }}
                  >
                    <RotateCcw className="qc-icon" /> Đặt lại độ rộng cột
                  </button>
                ) : null}
                {/* In tai cho qua iframe chi chua quote-print-root: giu nguyen
                 * popup/DOM dang xem nhung loai CRM shell/backdrop khoi ban in. */}
                {previewSchema ? (
                  <button
                    type="button"
                    className="qc-mini-btn"
                    onClick={printCustomerPreviewPdf}
                  >
                    <Printer className="qc-icon" /> Xem trước / In PDF
                  </button>
                ) : null}
                {/* "Xuất Excel" (.xlsx that, co format/merge/mau - yeu cau CloudGate
                 * qua Zalo "anh muốn convert từ form hiện tại sang excel luôn
                 * được hong", 2026-11-20) - dung CHUNG 1 nguon du lieu voi khoi
                 * QuoteDocumentRenderer ngay duoi day (buildItemTree(itemsDraft),
                 * quote.data, calculateQuoteTotals), khong tu tinh rieng. */}
                {previewSchema ? (
                  <button
                    type="button"
                    className="qc-mini-btn"
                    disabled={exportingExcel}
                    onClick={() => void handleExportQuoteExcel()}
                  >
                    <FileSpreadsheet className="qc-icon" /> {exportingExcel ? 'Đang xuất...' : 'Xuất Excel'}
                  </button>
                ) : null}
                {/* Nut "Lưu" giong het toolbar ban PDF chinh thuc
                 * (QuoteDetailPage) - luu huong giay + do rong cot de lan
                 * in/tai PDF sau dung dung ban da chinh. */}
                {previewSchema ? (
                  <QuotePrintLayoutSaveButton
                    quoteId={quote?.id ?? null}
                    printOrientation={printOrientation}
                    columnWidthsDraft={printColumnWidths}
                    // CHI cap nhat dung khoa printLayoutPrefs - khong ghi de
                    // ca `quote` (tranh dung cham state dang sua do).
                    onSaved={updated => setQuote(prev => (prev ? { ...prev, data: { ...prev.data, printLayoutPrefs: updated.data?.printLayoutPrefs } } : prev))}
                    onSaveLocal={prefs => {
                      setDraftPrintLayoutPrefs(prefs);
                      showToast(true, 'Đã lưu hướng giấy + độ rộng cột, sẽ áp dụng khi tạo báo giá.');
                    }}
                  />
                ) : null}
                <button type="button" className="crm-icon-action" aria-label="Đóng" onClick={() => setPreviewModalOpen(false)}>
                  <X className="qc-inline-icon" />
                </button>
              </div>
            </div>
            {/* CHOT LAI (yeu cau ro rang "Preview phải dùng chung renderer và
             * cùng dữ liệu với public quote/PDF/bản in, không duy trì renderer
             * rút gọn riêng"): khi quote da co formSnapshot that (da tao xong,
             * da chon Mau bao gia), dung THANG QuoteDocumentRenderer mode=
             * 'public' - CHINH XAC cung component/du lieu voi trang cong khai
             * (xem PublicQuotePage.tsx) nen tu dong an het Gia von/Markup/
             * Margin/ghi chu noi bo (schema cong khai von di khong co field
             * nay), khong phai tu allowlist rieng nhu ban rut gon cu. Bao boc
             * trong .quote-print-root de tai dung dung co che "in bulletproof"
             * da co san (quotes.css) - visibility:hidden ca trang, chi hien
             * dung khoi nay, hoat dong DU dang nam trong modal long nhieu lop. */}
            {previewSchema ? (
              // CHOT LAI (yeu cau ro rang "popup quá nhỏ, không cuộn xuống
              // được"): BO HAN co che transform:scale() + do dac JS truoc do
              // (fragile, tinh chieu cao sai la mat noi dung/khong cuon
              // duoc) - .quote-sheet/.quote-sheet--print-landscape BAN THAN
              // DA CO `width: min(210mm|297mm, 100%)` (xem quotes.css), tu
              // nhien co lai vua khit container KHONG CAN JS - don gian hon,
              // it loi hon han. Container o day CHI can la vung cuon DOC
              // that (overflow-y:auto, overflow-x:hidden), qua .qc-workspace-
              // preview-modal-body--doc (CSS da doi lai thanh flex:1 min-
              // height:0 - xem quote-center.css).
              <div ref={previewPrintRootRef} className="quote-print-root qc-workspace-preview-modal-body qc-workspace-preview-modal-body--doc">
                <QuoteDocumentRenderer
                  key={printResetKey}
                  schemaSnapshot={previewSchema}
                  quoteData={quote ? quote.data : draftPreviewData}
                  // BUG THAT DA GAP ("Mục cha hiện Thành tiền = 0 dù các hàng
                  // muc con ben duoi co gia tri dung"): itemsDraft LUON o dang
                  // PHANG (xem comment flattenItemTree/buildItemTree o tren -
                  // khong dung `children` long nhau de de sua/keo-tha), trong
                  // khi QuoteDocumentRenderer tinh Tong tien section bang
                  // calculateSectionTotal(item.children || []) - doc thang
                  // `item.children`. Truyen thang itemsDraft (moi item.children
                  // deu undefined) khien tong section LUON ra 0, dung 1 ham
                  // buildItemTree() da co san (dung de gui du lieu len BE truoc
                  // luc luu, xem buildItemsPayload) de gop lai thanh cay CHI o
                  // tang hien thi cho renderer nay - khong doi itemsDraft/state
                  // edit, khong anh huong luu/gui BE.
                  quoteItems={buildItemTree(itemsDraft)}
                  solutionItems={quote ? quote.data?.solutionItems : undefined}
                  totals={previewSchema.layoutType === 'villa_solution_package' && quote ? {
                    subtotalAmount: quote.subtotalAmount ?? 0,
                    totalVatAmount: quote.vatAmount ?? 0,
                    totalAmount: quote.totalAmount ?? 0,
                  } : calculateQuoteTotals(itemsDraft, 0, workspaceCurrency, workspacePriceMode)}
                  currency={workspaceCurrency}
                  mode="public"
                  isPublished={quote ? quote.processingStage === 'published' : false}
                  quoteNumber={quote?.quoteNumber}
                  overallDiscountPercent={quote ? quote.overallDiscountPercent ?? null : draftOverallDiscountPercent ?? null}
                  printPreviewMode
                  printOrientation={printOrientation}
                  initialColumnWidths={printColumnWidths}
                  onColumnWidthsChange={setPrintColumnWidths}
                  contactPersonName={plainNameFor(quote ? quote.quoteOwnerId : draftQuoteOwnerId)}
                  editableRecipient={canEdit}
                  onSaveRecipientFields={patch => {
                    setDraftRecipientFields(prev => ({ ...prev, ...patch }));
                    if (quote) {
                      persistRecipientFields(patch);
                    }
                  }}
                />
              </div>
            ) : (
              /* Chi con dung khi CHUA chon mau bao gia nao ca (khong co
               * schema nao de dung chung renderer) - giu ban toi gian cu lam
               * fallback cuoi cung cho dung truong hop hiem nay. */
              <div className="qc-workspace-preview-modal-body">
                <div className="qc-workspace-preview-modal-row">
                  <span className="qc-workspace-info-label">Khách hàng</span>
                  <strong>{deal?.customerName || (!quote && typeof draftPreviewData.customerRecipient === 'string' ? draftPreviewData.customerRecipient : '') || 'Chưa gắn cơ hội'}</strong>
                </div>
                <table className="qc-linked-table qc-linked-table--preview4col">
                  <thead>
                    <tr>
                      <th>Hạng mục</th>
                      <th className="qc-th-money">SL</th>
                      <th className="qc-th-money">Đơn giá</th>
                      <th className="qc-th-money">Thành tiền</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      let sectionCounter = 0;
                      return itemsDraft.map((item, index) => {
                        if (item.rowType === 'section') {
                          sectionCounter += 1;
                          const previewRoman = toRomanNumeral(sectionCounter);
                          return (
                            <tr key={item.id || index} className="qc-linked-table-section-row">
                              <td colSpan={4}>
                                <strong>{previewRoman}. {stripLeadingRomanPrefix(item.description || '', previewRoman) || 'Mục mới'}</strong>
                              </td>
                            </tr>
                          );
                        }
                        return (
                          <tr key={item.id || index}>
                            <td style={{ whiteSpace: 'pre-line' }}>{item.serviceDescription || '—'}</td>
                            <td className="qc-cell-money">{item.quantity}</td>
                            <td className="qc-cell-money">{formatMoney(item.unitPrice ?? 0)}</td>
                            <td className="qc-cell-money">{formatMoney(item.totalAmount || item.quantity * (item.unitPrice ?? 0) || 0)}</td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
                <div className="qc-workspace-summary-row">
                  <span>VAT</span>
                  <strong>{formatMoney(previewTotals.vat)}</strong>
                </div>
                <div className="qc-workspace-summary-row qc-workspace-summary-row--total">
                  <span>Tổng thanh toán</span>
                  <strong>{formatMoney(previewTotals.total)}</strong>
                </div>
                <div className="qc-workspace-preview-modal-row">
                  <span className="qc-workspace-info-label">Điều khoản thanh toán</span>
                  <p>Thanh toán trong {draftPaymentTermsDays} ngày kể từ ngày duyệt báo giá.</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </>
        );
      })() : null}

      {quote && sendModalOpen ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setSendModalOpen(false); }}>
          <div className="qc-deal-picker">
            <h3>Gửi khách hàng</h3>
            <p className="qc-workspace-note">Báo giá {quote.quoteNumber} · V{quote.versionNumber || 1}</p>

            {sendSuccess ? (
              <div className="qc-workspace-note-box qc-workspace-note-box--ok">
                Đã gửi báo giá tới {sendRecipientEmail}.
              </div>
            ) : (
              <>
                <label className="qc-workspace-info-label">Người nhận</label>
                <input
                  type="text"
                  className="crm-input"
                  value={sendRecipientName}
                  onChange={event => setSendRecipientName(event.target.value)}
                  placeholder="Tên người nhận (không bắt buộc)"
                />
                <label className="qc-workspace-info-label">Email người nhận</label>
                <input
                  type="email"
                  className="crm-input"
                  value={sendRecipientEmail}
                  onChange={event => { setSendRecipientEmail(event.target.value); setSendRecipientSource('manual'); }}
                  placeholder="email@khachhang.com"
                />
                {sendRecipientSource ? (
                  <p className="qc-workspace-muted" style={{ fontSize: 12, margin: '2px 0 0' }}>
                    Nguồn email: {sendRecipientSource === 'deal_contact' ? 'Cơ hội CRM' : sendRecipientSource === 'crm_customer' ? 'Hồ sơ khách hàng' : 'Nhập tay'}
                  </p>
                ) : null}

                <label className="qc-workspace-info-label">Tiêu đề</label>
                <input
                  type="text"
                  className="crm-input"
                  value={sendSubject}
                  onChange={event => setSendSubject(event.target.value)}
                />

                <label className="qc-workspace-info-label">Lời nhắn</label>
                <textarea
                  className="qc-workspace-handoff-note"
                  rows={3}
                  value={sendMessage}
                  onChange={event => setSendMessage(event.target.value)}
                  placeholder="Lời nhắn gửi kèm báo giá..."
                />

                <div className="qc-workspace-preview-modal-row">
                  <span className="qc-workspace-info-label">Public link</span>
                  <a href={buildPublicQuoteUrl(quote.publicUrl) || '#'} target="_blank" rel="noreferrer">{buildPublicQuoteUrl(quote.publicUrl)}</a>
                </div>

                <label className="qc-workspace-checklist-item" style={{ marginTop: 8 }}>
                  <input type="checkbox" checked={sendAttachPdf} onChange={event => setSendAttachPdf(event.target.checked)} />
                  <span>Đính kèm PDF (tự render từ bản khách hàng)</span>
                </label>

                {sendError ? (
                  <div className="qc-workspace-note-box qc-workspace-note-box--warn">{sendError}</div>
                ) : null}
              </>
            )}

            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" disabled={sendBusy} onClick={() => setSendModalOpen(false)}>
                {sendSuccess ? 'Đóng' : 'Huỷ'}
              </button>
              {!sendSuccess ? (
                <button
                  type="button"
                  className="qc-btn qc-btn-primary"
                  disabled={sendBusy || !sendRecipientEmail.trim()}
                  aria-busy={sendBusy}
                  onClick={() => void submitSendQuote()}
                >
                  {sendBusy ? (<><span className="qc-btn-spinner" aria-hidden="true" /> Đang gửi…</>) : sendError ? 'Thử lại' : 'Gửi báo giá'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}


      {workspaceToast ? (
        <div className={`qc-workspace-toast ${workspaceToast.ok ? 'qc-workspace-toast--ok' : 'qc-workspace-toast--error'}`}>
          <span>{workspaceToast.text}</span>
          {workspaceToast.action ? (
            <button
              type="button"
              className="qc-workspace-toast-action"
              onClick={() => {
                workspaceToast.action!.onClick();
                setWorkspaceToast(null);
              }}
            >
              {workspaceToast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}

      {quote && approveModalOpen ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setApproveModalOpen(false); }}>
          <div className="qc-deal-picker">
            <h3>Duyệt báo giá</h3>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Mã báo giá/version</span>
              <strong>{quote.quoteNumber} · V{quote.versionNumber || 1}</strong>
            </div>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Người gửi duyệt</span>
              <strong>{ownerNameFor(quote.quoteOwnerId) === 'Chưa gán' ? nameFor(quote.createdById) : ownerNameFor(quote.quoteOwnerId)}</strong>
            </div>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Tổng thanh toán</span>
              {/* quote.totalAmount la tong TRUOC "Giam gia toan bao gia"
                  (overall discount) - dung calculateOverallDiscountSummary (cung
                  cong thuc QuoteDocumentRenderer dung de in) de hien dung so
                  khach phai tra, khong phai tong truoc giam (task 2026-11-02).
                  Totals tinh lai TU items, KHONG dung thang
                  quote.totalAmount/vatAmount (co the lech voi tong tinh tu
                  items that). */}
              <strong>{formatMoney(calculateOverallDiscountSummary(
                calculateQuoteTotals(quote.items || [], 0, quote.currency),
                quote.overallDiscountPercent,
                quote.currency,
                quote.data?.overallDiscountAmount ?? null,
                /* Xem comment o khoi "Khách thanh toán" phia tren - dung
                 * `overallDiscountInputMode` (luon dong bo) thay vi
                 * `quote.overallDiscountType` (top-level, co the lech tam thoi). */
                overallDiscountInputMode
              ).grandTotal)}</strong>
            </div>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Margin</span>
              <strong className={marginBelowThreshold ? 'qc-cell-margin-warn' : hasCostData ? 'qc-cell-margin-good' : ''}>
                {hasCostData && quote.grossMarginPercent != null ? formatPercentTrim(quote.grossMarginPercent) : 'Chưa có dữ liệu giá vốn'}
              </strong>
            </div>
            {marginBelowThreshold ? (
              <div className="qc-workspace-note-box qc-workspace-note-box--warn">
                Cảnh báo: margin dưới ngưỡng tham chiếu 20%.
              </div>
            ) : null}
            <div className="qc-workspace-note-box">
              Sau khi duyệt, version {quote.versionNumber || 1} sẽ bị khoá — không sửa được nữa, chỉ tạo được phiên bản mới.
            </div>
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" disabled={busy} onClick={() => setApproveModalOpen(false)}>Huỷ</button>
              <button type="button" className="qc-btn qc-btn-primary" disabled={busy} aria-busy={busy && activeAction === 'approve'} onClick={() => void approveNow()}>
                {actionButtonContent('approve', 'Duyệt báo giá')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {quote && exceptionApprovalModal.open ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setExceptionApprovalModal({ open: false, reason: '', evaluation: null }); }}>
          <div className="qc-deal-picker">
            <h3>Phê duyệt ngoại lệ</h3>
            <div className="qc-workspace-note-box qc-workspace-note-box--warn">
              Báo giá {quote.quoteNumber} · V{quote.versionNumber || 1} chưa đạt Rule Engine
              {exceptionApprovalModal.evaluation?.result === 'insufficient_data' ? ' (chưa đủ dữ liệu để đánh giá)' : ''}.
              Bạn đang duyệt NGOẠI LỆ — bắt buộc nhập lý do, quyết định này sẽ được ghi lại trong lịch sử.
            </div>
            {Array.isArray((exceptionApprovalModal.evaluation?.details as Array<{ label?: string; reason?: string; status?: string }> | undefined)) ? (
              <ul className="qc-workspace-activity" style={{ marginBottom: 12 }}>
                {(exceptionApprovalModal.evaluation!.details as Array<{ ruleType: string; label: string; reason: string; status: string }>).map(d => (
                  <li key={d.ruleType} className={d.status === 'fail' ? 'qc-cell-margin-warn' : d.status === 'insufficient_data' ? 'qc-workspace-muted' : undefined}>
                    {d.reason}
                  </li>
                ))}
              </ul>
            ) : null}
            <label>
              <span className="qc-workspace-info-label">Lý do phê duyệt ngoại lệ (bắt buộc)</span>
              <textarea
                className="qc-workspace-handoff-note"
                rows={3}
                value={exceptionApprovalModal.reason}
                onChange={event => setExceptionApprovalModal(prev => ({ ...prev, reason: event.target.value }))}
                placeholder="Vd: Khách hàng chiến lược, chấp nhận margin thấp hơn ngưỡng để giữ quan hệ dài hạn."
              />
            </label>
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" disabled={busy} onClick={() => setExceptionApprovalModal({ open: false, reason: '', evaluation: null })}>Huỷ</button>
              <button
                type="button"
                className="qc-btn qc-btn-primary"
                disabled={busy || !exceptionApprovalModal.reason.trim()}
                aria-busy={busy && activeAction === 'approve'}
                onClick={() => void approveWithExceptionNow()}
              >
                {actionButtonContent('approve', 'Duyệt ngoại lệ')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {quote && publishModalOpen ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setPublishModalOpen(false); }}>
          <div className="qc-deal-picker">
            <h3>Phát hành báo giá</h3>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Version</span>
              <strong>{quote.quoteNumber} · V{quote.versionNumber || 1}</strong>
            </div>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Hiệu lực báo giá</span>
              <strong>{quote.validUntil ? formatDate(quote.validUntil) : 'Chưa đặt hiệu lực'}</strong>
            </div>
            <div className="qc-workspace-preview-modal-row">
              <span className="qc-workspace-info-label">Public link</span>
              {quote.publicUrl ? (
                <strong>Đã bật — {buildPublicQuoteUrl(quote.publicUrl)}</strong>
              ) : (
                <strong>Chưa bật</strong>
              )}
            </div>
            {quote.publicUrl ? (
              <button type="button" className="qc-btn" onClick={() => void copyPublicLink()}>
                <Link2 className="qc-icon" /> Sao chép public link
              </button>
            ) : null}
            <div className="qc-workspace-note-box">
              Sau khi phát hành, version {quote.versionNumber || 1} sẽ được khoá, public link sẽ được bật thật.
            </div>
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" disabled={busy} onClick={() => setPublishModalOpen(false)}>Huỷ</button>
              <button type="button" className="qc-btn qc-btn-primary" disabled={busy} aria-busy={busy && activeAction === 'publish'} onClick={() => void publishNow()}>
                {actionButtonContent('publish', 'Xác nhận phát hành')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {quote && deliveryLogModal.open ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setDeliveryLogModal(m => ({ ...m, open: false })); }}>
          <div className="qc-deal-picker">
            <h3>Lịch sử gửi báo giá</h3>
            {deliveryLogModal.loading ? (
              <div className="qc-workspace-muted">Đang tải lịch sử gửi…</div>
            ) : deliveryLogModal.error ? (
              <div className="qc-workspace-note-box qc-workspace-note-box--warn">{deliveryLogModal.error}</div>
            ) : deliveryLogModal.entries.length === 0 ? (
              <div className="qc-workspace-muted">Chưa có lần gửi nào.</div>
            ) : (
              <div className="qc-table-wrap">
                <table className="qc-linked-table">
                  <thead>
                    <tr>
                      <th>Thời gian</th>
                      <th>Người nhận</th>
                      <th>Người gửi</th>
                      <th>Trạng thái</th>
                      <th>Lần thử</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deliveryLogModal.entries.map(entry => (
                      <tr key={entry.id}>
                        <td>{entry.requestedAt ? formatDate(entry.requestedAt) : '—'}</td>
                        <td>
                          {entry.recipientName || 'Chưa rõ'}
                          {entry.recipientEmail ? <div className="qc-row-sub">{entry.recipientEmail}</div> : null}
                        </td>
                        <td>{nameFor(entry.requestedById)}</td>
                        <td>
                          <span className={`qc-badge qc-badge-${entry.status === 'sent' ? 'success' : entry.status === 'failed' ? 'danger' : 'neutral'}`}>
                            {entry.status === 'sent' ? 'Đã gửi' : entry.status === 'failed' ? 'Thất bại' : entry.status === 'sending' ? 'Đang gửi' : 'Đang chờ'}
                          </span>
                          {entry.status === 'failed' && entry.errorMessage ? <div className="qc-row-sub">{entry.errorMessage}</div> : null}
                        </td>
                        <td>{entry.attemptCount ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" onClick={() => setDeliveryLogModal(m => ({ ...m, open: false }))}>Đóng</button>
            </div>
          </div>
        </div>
      ) : null}

      {quote && requestChangesModalOpen ? (
        <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setRequestChangesModalOpen(false); }}>
          <div className="qc-deal-picker">
            <h3>Yêu cầu chỉnh sửa</h3>
            <label className="qc-workspace-info-label">Chọn phần cần sửa</label>
            <select className="crm-input" value={requestChangesSection} onChange={event => setRequestChangesSection(event.target.value as 'technical' | 'pricing')}>
              <option value="technical">Thông tin kỹ thuật</option>
              <option value="pricing">Giá bán</option>
            </select>
            <label className="qc-workspace-info-label">Lý do (bắt buộc)</label>
            <textarea
              className="qc-workspace-handoff-note"
              rows={3}
              value={requestChangesReason}
              onChange={event => setRequestChangesReason(event.target.value)}
              placeholder="Vì sao cần chỉnh sửa lại..."
            />
            <div className="qc-workspace-note-box">
              Báo giá sẽ chuyển lùi về đúng bước đã chọn để chỉnh sửa lại — chỉ áp dụng khi đang ở "Chờ duyệt", chưa duyệt.
            </div>
            <div className="qc-workspace-modal-actions">
              <button type="button" className="qc-btn" disabled={busy} onClick={() => setRequestChangesModalOpen(false)}>Huỷ</button>
              <button
                type="button"
                className="qc-btn qc-btn-primary"
                disabled={busy || !requestChangesReason.trim()}
                aria-busy={busy && activeAction === 'requestChanges'}
                onClick={() => void requestChangesNow()}
              >
                {actionButtonContent('requestChanges', 'Gửi yêu cầu chỉnh sửa')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <CatalogPickerModal
        open={catalogModalOpen}
        onClose={() => {
          setCatalogModalOpen(false);
          setAutoSelectCatalogItemId(null);
          setCatalogHydrationError(null);
          setCatalogHydrationRetryItem(null);
        }}
        showZoneTab
        activeSource={catalogSource}
        onSourceChange={source => {
          setCatalogSource(source);
          if (source === 'zone') void loadPriceBookItems();
        }}
        loading={catalogSource === 'zone' ? priceBookLoading : catalogLoading}
        items={catalogSource === 'zone' ? zonePickerItems : internalPickerItems}
        onAddSelected={ids => (catalogSource === 'zone' ? handleAddSelectedZoneItems(ids) : handleAddSelectedCatalogItems(ids))}
        autoSelectId={catalogSource === 'internal' ? autoSelectCatalogItemId : undefined}
        adding={catalogSource === 'internal' && Boolean(catalogHydratingItem)}
        hydratingItem={catalogSource === 'internal' ? catalogHydratingItem : null}
        hydrationError={catalogSource === 'internal' ? catalogHydrationError : null}
        onRetryHydration={catalogHydrationRetryItem ? () => {
          void handleQuickAddProductCreated(catalogHydrationRetryItem);
        } : undefined}
        groupFilterValue={catalogSource === 'internal' ? pickerGroupFilter : undefined}
        onGroupFilterChange={catalogSource === 'internal' ? setPickerGroupFilter : undefined}
        onQuickAddProduct={catalogSource === 'internal' ? () => setQuickAddProductTarget('newRow') : undefined}
        onQuickAddGroup={catalogSource === 'internal' ? () => setQuickAddGroupOpen(true) : undefined}
        onEditItem={catalogSource === 'internal' ? handleCatalogEditItem : undefined}
        onToggleItemStatus={catalogSource === 'internal' ? handleCatalogToggleItemStatus : undefined}
        onDeleteItem={catalogSource === 'internal' ? handleCatalogDeleteItem : undefined}
        quoteCurrency={workspaceCurrency}
        exchangeRate={workspaceExchangeRate}
        onQuoteCurrencyChange={canSwitchQuoteCurrency ? requestCurrencyChange : undefined}
        onIncreaseExisting={id => {
          const existingIndex = (catalogSource === 'zone' ? existingZoneKeys : existingCatalogKeys).get(id);
          if (existingIndex == null) return;
          const currentRow = itemsDraft[existingIndex];
          const nextQty = (currentRow?.quantity || 0) + 1;
          increaseExistingRowQty(existingIndex, 1);
          const rowName = currentRow?.serviceDescription || currentRow?.description || 'dòng này';
          showToast(true, `Đã tăng số lượng "${rowName}" lên ${nextQty}.`);
        }}
        onAddAnother={id => {
          if (catalogSource === 'zone') {
            const zoneItem = (priceBookItems || []).find(item => item.id === id);
            if (zoneItem) addItemsFromCatalog([priceBookItemToQuoteItem(zoneItem)]);
          } else {
            const catalogItem = catalogFlatItems.find(item => item.id === id);
            if (catalogItem) addItemsFromCatalog([catalogItemToQuoteItem(catalogItem)]);
          }
          const sameCount = itemsDraft.filter(row => (catalogSource === 'zone' ? row.priceBookItemId : row.catalogItemId) === id).length + 1;
          showToast(true, `Đã thêm một dòng mới (hiện có ${sameCount} dòng cho sản phẩm này).`);
        }}
        extraToolbar={
          catalogSource === 'internal' && catalogSectionOptions.length > 0 ? (
            <div className="cp-filter-chips" style={{ paddingTop: 0 }}>
              <select className="crm-input" value={catalogTargetSectionId} onChange={e => setCatalogTargetSectionId(e.target.value)}>
                <option value="">Thêm vào: Cuối bảng</option>
                {catalogSectionOptions.map(s => <option key={s.id} value={s.id}>Thêm vào mục: {s.label}</option>)}
              </select>
            </div>
          ) : undefined
        }
      />

      <QuickAddGroupModal
        open={quickAddGroupOpen}
        onClose={() => setQuickAddGroupOpen(false)}
        onCreated={group => void handleGroupCreated(group)}
      />

      <QuickAddProductModal
        open={quickAddProductTarget != null || quickEditProduct != null}
        onClose={() => { setQuickAddProductTarget(null); setQuickEditProduct(null); }}
        editingItem={quickEditProduct || undefined}
        onUpdated={updated => {
          setQuickEditProduct(null);
          void refreshCatalogTree();
          showToast(true, `Đã cập nhật "${updated.name}".`);
        }}
        groups={(catalogTree || []).filter(g => g.itemType === 'group')}
        existingItems={catalogFlatItems}
        defaultGroupId={
          // "Khi đang chọn nhóm VPS Hosting, bấm + Sản phẩm mới: Tự chọn sẵn
          // nhóm VPS Hosting" - suy tu pickerGroupFilter (ten nhom dang loc
          // trong Picker) sang id THAT tuong ung trong catalogTree.
          pickerGroupFilter ? (catalogTree || []).find(g => g.itemType === 'group' && g.name === pickerGroupFilter)?.id : undefined
        }
        initialValues={
          typeof quickAddProductTarget === 'object' && quickAddProductTarget
            ? (() => {
                const source = itemsDraft[quickAddProductTarget.linkIndex];
                return source
                  ? {
                      name: source.serviceDescription || source.description,
                      // Dien san "Mo ta chi tiet" theo mo ta dong dang co (neu Sale da go) - truoc
                      // day bo trong, dien duoc Ten nhung khong dien duoc Mo ta (bug thuc te
                      // 2026-10-10: "mô tả ở đây phải ăn với mô tả chi tiết trong đây").
                      description: source.description,
                      unit: source.unit,
                      vatRate: source.vatRate,
                      unitPriceVnd: source.unitPrice ?? undefined,
                      costPriceVnd: source.costPrice,
                    }
                  : undefined;
              })()
            : undefined
        }
        onCreated={item => void handleQuickAddProductCreated(item)}
      />

      {currencySwitch ? (
        <div className="crm-modal-backdrop" style={{ zIndex: 100300 }} onClick={event => { if (event.target === event.currentTarget) setCurrencySwitch(null); }}>
          <div className="crm-modal crm-modal--confirm" onClick={event => event.stopPropagation()}>
            <header className="crm-modal-header">
              <h2 className="crm-modal-title">Đổi tiền tệ báo giá sang {currencySwitch.target}</h2>
              <button type="button" className="crm-modal-close" onClick={() => setCurrencySwitch(null)} aria-label="Đóng">
                <X className="crm-icon" />
              </button>
            </header>
            <div className="crm-modal-body">
              <p>
                {hasPricedItems
                  ? `Toàn bộ giá vốn và giá khách của ${itemsDraft.filter(row => row.rowType !== 'section').length} hạng mục sẽ được quy đổi sang ${currencySwitch.target} và tổng tiền được tính lại. Giá gốc trong Danh mục / Bảng giá (VND) không bị thay đổi.`
                  : `Báo giá sẽ chuyển sang ${currencySwitch.target}.`}
              </p>
              {currencySwitch.target === 'USD' ? (
                systemExchangeRate && !currencySwitch.custom ? (
                  <p style={{ marginTop: 12 }}>
                    Tỷ giá hệ thống: <strong>1 USD = {systemExchangeRate.toLocaleString('vi-VN')} VND</strong> — sẽ được chốt cho báo giá này.
                    {systemRateInfo ? <small style={{ display: 'block', color: '#667085' }}>{describeSystemRate(systemRateInfo)}</small> : null}
                    {systemRateInfo?.stale ? <small style={{ display: 'block', color: '#bf7810' }}>Chưa lấy được tỷ giá mới — đang dùng tỷ giá gần nhất. Có thể dùng tỷ giá khác nếu cần.</small> : null}{' '}
                    <button type="button" className="qc-mini-btn" onClick={() => setCurrencySwitch(current => (current ? { ...current, custom: true } : current))}>
                      Dùng tỷ giá khác
                    </button>
                  </p>
                ) : (
                  <label className="qc-workspace-quickbar-field" style={{ display: 'block', marginTop: 12 }}>
                    Tỷ giá (1 USD = ? VND) — được chốt cho báo giá này
                    <CurrencyInput
                      className="qc-cell-input qc-cell-input-money"
                      decimals={2}
                      locale="en-US"
                      value={currencySwitch.rateInput}
                      placeholder={systemExchangeRate ? undefined : 'Chưa có tỷ giá hệ thống - nhập tỷ giá'}
                      onChange={value => setCurrencySwitch(current => (current ? { ...current, rateInput: value } : current))}
                    />
                    {!systemExchangeRate ? (
                      <small style={{ display: 'block', color: '#bf7810' }}>
                        Chưa lấy được tỷ giá tự động — nhập tỷ giá, hoặc Admin vào Cài đặt báo giá → Tỷ giá USD/VND để cập nhật.
                      </small>
                    ) : null}
                  </label>
                )
              ) : (
                <p className="qc-row-sub" style={{ marginTop: 8 }}>
                  Quy đổi ngược theo tỷ giá đã chốt: 1 USD = {(workspaceExchangeRate ?? 0).toLocaleString('vi-VN')} VND.
                </p>
              )}
            </div>
            <footer className="crm-modal-footer">
              <div className="crm-deal-footer-actions">
                <button type="button" className="crm-cancel-button" onClick={() => setCurrencySwitch(null)}>Huỷ</button>
                <button
                  type="button"
                  className="crm-save-button"
                  disabled={busy || (currencySwitch.target === 'USD' && !(currencySwitch.rateInput && currencySwitch.rateInput >= 1000 && currencySwitch.rateInput <= 100000))}
                  onClick={() => {
                    const target = currencySwitch.target;
                    const rate = currencySwitch.rateInput;
                    setCurrencySwitch(null);
                    void applyCurrencySwitch(target, rate);
                  }}
                >
                  Đổi sang {currencySwitch.target}
                </button>
              </div>
            </footer>
          </div>
        </div>
      ) : null}

      {pendingBundleRemoval ? (() => {
        const row = itemsDraft[pendingBundleRemoval.parentIndex];
        if (!row) return null;
        const targetIds = new Set(pendingBundleRemoval.componentIds);
        const nextComponents = bundleSnapshotComponents(row).filter(component => !targetIds.has(component.componentId));
        const targetGm = bundleSnapshotTargetGm(row);
        const beforePrice = row.unitPrice ?? 0;
        const autoPreview = recalculateBundleParent(row, nextComponents, 'auto', targetGm, workspaceFx);
        const fixedPreview = recalculateBundleParent(row, nextComponents, 'fixed', targetGm, workspaceFx);
        return (
          <ConfirmModal
            open
            title={`Xoá ${pendingBundleRemoval.label} khỏi gói Combo?`}
            message={`Giá bán Combo hiện tại: ${formatMoney(beforePrice)}. Chọn cách tính lại giá sau khi xoá:\n• Gói tuỳ chỉnh: ${formatMoney(autoPreview.unitPrice)} (tính lại theo chi phí còn lại)\n• Giữ giá gói cố định: ${formatMoney(fixedPreview.unitPrice)} (giữ nguyên giá đã chốt)`}
            cancelLabel="Huỷ"
            onClose={() => setPendingBundleRemoval(null)}
            actions={[
              { label: `Gói tuỳ chỉnh — ${formatMoney(autoPreview.unitPrice)}`, onClick: () => executeBundleRemoval('auto') },
              { label: `Giữ giá cố định — ${formatMoney(fixedPreview.unitPrice)}`, variant: 'primary', onClick: () => executeBundleRemoval('fixed') },
            ]}
          />
        );
      })() : null}

      <ConfirmModal
        open={zeroPriceConfirm != null}
        title="Có hạng mục giá khách bằng 0"
        message={zeroPriceConfirm
          ? `${zeroPriceConfirm.length === 1 ? 'Hạng mục/sản phẩm' : `${zeroPriceConfirm.length} hạng mục/sản phẩm`} sau đang có giá khách bằng 0: ${zeroPriceConfirm.slice(0, 5).join('; ')}${zeroPriceConfirm.length > 5 ? '…' : ''}. Bạn có đồng ý bàn giao để qua Bước 3 không?`
          : ''}
        cancelLabel="Quay lại chỉnh sửa"
        onClose={() => setZeroPriceConfirm(null)}
        actions={[
          {
            label: 'Đồng ý bàn giao',
            variant: 'primary',
            onClick: () => { setZeroPriceConfirm(null); handoffPricingToReview(true); },
          },
        ]}
      />

      <ConfirmModal
        open={discardCloseConfirmOpen}
        title="Bạn có thay đổi chưa lưu"
        message="Bạn có muốn lưu các thay đổi trước khi thoát không?"
        cancelLabel="Tiếp tục chỉnh sửa"
        onClose={() => setDiscardCloseConfirmOpen(false)}
        actions={[
          {
            label: 'Không lưu',
            variant: 'default',
            onClick: confirmDiscardAndClose,
          },
          {
            label: 'Lưu và thoát',
            variant: 'primary',
            onClick: () => { void confirmSaveAndClose(); },
          },
        ]}
      />

      <ConfirmModal
        open={fillDownConfirm != null}
        title="Ghi đè dòng đã có giá trị"
        message={
          fillDownConfirm
            ? `${fillDownConfirm.targetIndices.filter(i => {
                const row = itemsDraft[i];
                return fillDownConfirm.field === 'costPrice' ? row.costPrice != null : row.markupPercent != null;
              }).length} trong số ${fillDownConfirm.targetIndices.length} dòng đã có ${fillDownConfirm.field === 'costPrice' ? 'giá vốn' : 'markup'} — Điền xuống sẽ ghi đè các dòng này. Tiếp tục?`
            : ''
        }
        onClose={() => setFillDownConfirm(null)}
        actions={[
          {
            label: 'Điền xuống, ghi đè',
            variant: 'primary',
            onClick: () => fillDownConfirm && applyFillDown(fillDownConfirm.index, fillDownConfirm.field, fillDownConfirm.targetIndices, fillDownConfirm.mode),
          },
        ]}
      />

      <ConfirmModal
        open={markupApplyConfirm != null}
        title="Ghi đè Markup đã có"
        message={
          markupApplyConfirm
            ? `${itemsDraft.filter(row => row.costPrice != null && row.markupPercent != null).length} hạng mục đã có Markup — áp Markup ${markupApplyConfirm.percent}% sẽ ghi đè giá bán các dòng này. Tiếp tục?`
            : ''
        }
        onClose={() => setMarkupApplyConfirm(null)}
        actions={[
          {
            label: 'Áp dụng, ghi đè',
            variant: 'primary',
            onClick: () => {
              if (markupApplyConfirm) doApplyQuickMarkup(markupApplyConfirm.percent);
              setMarkupApplyConfirm(null);
            },
          },
        ]}
      />

      <ConfirmModal
        open={marginApplyConfirm != null}
        title="Ghi đè Margin đã có"
        message={
          marginApplyConfirm
            ? `${itemsDraft.filter(row => row.costPrice != null && row.markupPercent != null).length} hạng mục đã có Markup/Giá khách — áp Margin mục tiêu ${marginApplyConfirm.percent}% sẽ ghi đè giá bán các dòng này. Tiếp tục?`
            : ''
        }
        onClose={() => setMarginApplyConfirm(null)}
        actions={[
          {
            label: 'Áp dụng, ghi đè',
            variant: 'primary',
            onClick: () => {
              if (marginApplyConfirm) doApplyTargetMargin(marginApplyConfirm.percent);
              setMarginApplyConfirm(null);
            },
          },
        ]}
      />

      <ConfirmModal
        open={catalogAdd.dedupQueue.length > 0}
        title="Sản phẩm đã có trong bảng"
        message={
          catalogAdd.dedupQueue[0]
            ? `"${catalogAdd.dedupQueue[0].label}" đã có sẵn 1 dòng trong bảng hạng mục. Bạn muốn tăng số lượng dòng có sẵn hay vẫn thêm thành dòng mới?`
            : ''
        }
        onClose={() => catalogAdd.cancelDedup()}
        actions={[
          {
            label: 'Tăng số lượng dòng có sẵn',
            variant: 'primary',
            onClick: () => {
              const entry = catalogAdd.dedupQueue[0];
              catalogAdd.resolveDedup('increase', existingIndex => increaseExistingRowQty(existingIndex, entry?.candidate.item.quantity ?? 1));
            },
          },
          { label: 'Vẫn thêm dòng mới', onClick: () => catalogAdd.resolveDedup('addNew', () => {}) },
        ]}
      />

      <ConfirmModal
        open={zoneAdd.dedupQueue.length > 0}
        title="Sản phẩm đã có trong bảng"
        message={
          zoneAdd.dedupQueue[0]
            ? `"${zoneAdd.dedupQueue[0].label}" đã có sẵn 1 dòng trong bảng hạng mục. Bạn muốn tăng số lượng dòng có sẵn hay vẫn thêm thành dòng mới?`
            : ''
        }
        onClose={() => zoneAdd.cancelDedup()}
        actions={[
          {
            label: 'Tăng số lượng dòng có sẵn',
            variant: 'primary',
            onClick: () => {
              const entry = zoneAdd.dedupQueue[0];
              zoneAdd.resolveDedup('increase', existingIndex => increaseExistingRowQty(existingIndex, entry?.candidate.item.quantity ?? 1));
            },
          },
          { label: 'Vẫn thêm dòng mới', onClick: () => zoneAdd.resolveDedup('addNew', () => {}) },
        ]}
      />

      {priceBookDrawerIndex != null && itemsDraft[priceBookDrawerIndex] ? (() => {
        const drawerItem = itemsDraft[priceBookDrawerIndex];
        const snap = (drawerItem.priceBookSnapshot || {}) as Record<string, any>;
        const hasOverride = drawerItem.costPriceOriginal != null;
        return (
          <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setPriceBookDrawerIndex(null); }}>
            <div className="qc-workspace-preview-modal" style={{ maxWidth: 480 }}>
              <div className="qc-workspace-modal-head">
                <h3>Chi tiết giá — Bảng giá VPS Zone</h3>
                <button type="button" className="crm-icon-action" aria-label="Đóng" onClick={() => setPriceBookDrawerIndex(null)}>
                  <X className="qc-inline-icon" />
                </button>
              </div>
              <div className="qc-workspace-preview-modal-body">
                <p style={{ whiteSpace: 'pre-line' }}><strong>{drawerItem.serviceDescription || drawerItem.description}</strong></p>
                {costViewAllowed ? (
                  <>
                    <p>Chế độ giá vốn: {snap.costMode === 'usd' ? 'USD × Tỷ giá' : 'VND trực tiếp'}</p>
                    {snap.costMode === 'usd' ? (
                      <>
                        <p>Đơn giá USD: {snap.unitPriceUsd ?? '—'}</p>
                        <p>Tỷ giá: {snap.exchangeRate ?? '—'}</p>
                        <p>Thuế nhập khẩu: {snap.importDutyPercent ?? 0}%</p>
                      </>
                    ) : null}
                    <p>VAT đầu vào: {snap.vatInPercent ?? 0}%</p>
                    <p>Nhà cung cấp: {snap.vendorName || '—'}</p>
                    <p>VAT đầu ra: {snap.vatEuPercent ?? 0}%</p>
                    <p>Giá tham chiếu: {snap.referencePrice != null ? formatVndMoney(snap.referencePrice) : '—'}</p>
                    {snap.referenceLink ? <p>Link tham chiếu: <a href={snap.referenceLink} target="_blank" rel="noreferrer">{snap.referenceLink}</a></p> : null}
                    {snap.quoteLink ? <p>Link/chứng từ giá: <a href={snap.quoteLink} target="_blank" rel="noreferrer">{snap.quoteLink}</a></p> : null}

                    <hr />
                    <p>
                      Giá vốn hiện tại: <strong>{drawerItem.costPrice != null ? formatMoney(drawerItem.costPrice) : '—'}</strong>
                      {hasOverride ? <span className="qc-row-sub"> · Đã điều chỉnh (gốc: {formatMoney(drawerItem.costPriceOriginal || 0)})</span> : null}
                    </p>
                    {drawerItem.costOverrideReason ? (
                      <p className="qc-row-sub">
                        Lý do: {drawerItem.costOverrideReason} — {drawerItem.costOverrideAt ? new Date(drawerItem.costOverrideAt).toLocaleString('vi-VN') : ''}
                      </p>
                    ) : null}

                    {canEditCostCells ? (
                      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                        <button type="button" className="qc-btn" onClick={() => setCostOverrideModal({ index: priceBookDrawerIndex, reason: '', value: drawerItem.costPrice ?? null })}>
                          Ghi đè giá vốn (có lý do)
                        </button>
                        {hasOverride ? (
                          <button type="button" className="qc-btn" onClick={() => restoreCostFormula(priceBookDrawerIndex)}>
                            Khôi phục theo công thức
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="qc-row-sub">Không có quyền xem giá vốn.</p>
                )}
              </div>
              <div className="qc-workspace-modal-actions">
                <button type="button" className="qc-btn" onClick={() => setPriceBookDrawerIndex(null)}>Đóng</button>
              </div>
            </div>
          </div>
        );
      })() : null}

      {/* Popover "Chỉnh sửa phạm vi bảo hành & ghi chú/khuyến mãi hạng mục" -
       * NHO gon (khong phai drawer to), gom: Ten hang muc (chi doc) + Textarea
       * "Phạm vi bảo hành" + Textarea "Ghi chú/Khuyến mãi" + Huỷ/Lưu. "Nội
       * dung công việc" (quote_item.description) da CHUYEN ra textarea sua
       * truc tiep ngay duoi ten hang muc trong bang (khong con o popover nay -
       * yeu cau ro rang "chỉnh được ở đây luôn, không cần bấm vào chỉnh nữa").
       * "Ghi chú/Khuyến mãi" (quote_item.note) them cho "Mẫu ưu đãi combo
       * (Markee)" - field nay khach SE NHIN THAY (public), khac warrantyScope
       * cung public nhung khac muc dich. Luu vao DUNG quote_item.warrantyScope
       * + quote_item.note - dung DUNG persistQuote({items:next}) de tranh doc
       * lai itemsDraft cu (xem giai thich o saveDescriptionPopover). */}
      {descriptionPopoverIndex != null && itemsDraft[descriptionPopoverIndex] ? (() => {
        const descItem = itemsDraft[descriptionPopoverIndex];
        const canEditDescription = canEdit && isDraft && !isLockedForReview;
        return (
          <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setDescriptionPopoverIndex(null); }}>
            <div className="qc-workspace-preview-modal" style={{ maxWidth: 460 }}>
              <div className="qc-workspace-modal-head">
                <h3>Phạm vi bảo hành & ghi chú hạng mục</h3>
                <button type="button" className="crm-icon-action" aria-label="Đóng" onClick={() => setDescriptionPopoverIndex(null)}>
                  <X className="qc-inline-icon" />
                </button>
              </div>
              <div className="qc-workspace-preview-modal-body">
                <div className="qc-workspace-drawer-field">
                  <span className="qc-workspace-info-label">Tên hạng mục</span>
                  <p style={{ whiteSpace: 'pre-line' }}>{descItem.serviceDescription || '—'}</p>
                </div>
                <label className="qc-workspace-drawer-field">
                  <span className="qc-workspace-info-label">Phạm vi bảo hành</span>
                  <textarea className="qc-cell-input" rows={4} value={warrantyDraftText} disabled={!canEditDescription}
                    placeholder="Nhập phạm vi bảo hành riêng cho hạng mục..." onChange={e => setWarrantyDraftText(e.target.value)} />
                </label>
                <label className="qc-workspace-drawer-field">
                  <span className="qc-workspace-info-label">Ghi chú/Khuyến mãi</span>
                  <textarea className="qc-cell-input" rows={3} value={noteDraftText} disabled={!canEditDescription}
                    placeholder="Ví dụ: Giảm giá 15% cho khách hàng đầu tiên khi order trước ngày..." onChange={e => setNoteDraftText(e.target.value)} />
                </label>
              </div>
              <div className="qc-workspace-modal-actions">
                <button type="button" className="qc-btn" onClick={() => setDescriptionPopoverIndex(null)}>
                  {canEditDescription ? 'Huỷ' : 'Đóng'}
                </button>
                {canEditDescription ? (
                  <button type="button" className="qc-btn qc-btn-primary" onClick={saveDescriptionPopover}>
                    Lưu
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })() : null}

      {itemDetailDrawerIndex != null && itemsDraft[itemDetailDrawerIndex] ? (() => {
        const drawerIndex = itemDetailDrawerIndex;
        const drawerItem = itemsDraft[drawerIndex];
        const drawerEditableTechnical = canEditCostCells;
        const drawerEditablePricing = canEditPricingCells;
        const sourceLabel = drawerItem.priceBookItemId
          ? 'Bảng giá VPS Zone'
          : drawerItem.catalogItemId
            ? 'Danh mục dịch vụ'
            : 'Nhập tay';
        // Dong drawer: 'save' = ghi that (persistQuote), 'discard' = phuc
        // hoi lai DUNG snapshot luc mo (huy moi sua doi con dang o local
        // state, KHONG bao gio goi persistQuote) - khong con onBlur nao tu
        // luu am tham trong drawer nay nua.
        function closeItemDetailDrawer(action: 'save' | 'discard') {
          if (action === 'save') {
            void persistQuote({}, { silent: true });
          } else if (itemDetailDrawerSnapshot) {
            setItemsDraft(prev => prev.map((row, i) => (i === drawerIndex ? deepClone(itemDetailDrawerSnapshot) : row)));
          }
          setItemDetailDrawerIndex(null);
          setItemDetailDrawerSnapshot(null);
        }
        return (
          <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) closeItemDetailDrawer('discard'); }}>
            <div className="qc-workspace-preview-modal" style={{ maxWidth: 480 }}>
              <div className="qc-workspace-modal-head">
                <h3>Chi tiết hạng mục</h3>
                <button type="button" className="crm-icon-action" aria-label="Đóng" onClick={() => closeItemDetailDrawer('discard')}>
                  <X className="qc-inline-icon" />
                </button>
              </div>
              <div className="qc-workspace-preview-modal-body">
                <label className="qc-workspace-drawer-field">
                  Tên hạng mục
                  {drawerEditableTechnical ? (
                    <input
                      className="qc-cell-input"
                      value={drawerItem.serviceDescription || ''}
                      onChange={e => updateRow(drawerIndex, { serviceDescription: e.target.value })}
                    />
                  ) : (
                    <p style={{ whiteSpace: 'pre-line' }}>{drawerItem.serviceDescription || '—'}</p>
                  )}
                </label>
                <label className="qc-workspace-drawer-field">
                  Đơn vị tính (ĐVT)
                  {drawerEditableTechnical ? (
                    <input
                      className="qc-cell-input"
                      value={drawerItem.unit || ''}
                      onChange={e => updateRow(drawerIndex, { unit: e.target.value })}
                      placeholder="Gói, Tháng..."
                    />
                  ) : (
                    <p>{drawerItem.unit || '—'}</p>
                  )}
                </label>
                <label className="qc-workspace-drawer-field">
                  Số lượng
                  {drawerEditableTechnical ? (
                    <input
                      type="number"
                      className="qc-cell-input"
                      value={drawerItem.quantity}
                      onChange={e => updateRow(drawerIndex, { quantity: Math.max(0, Number(e.target.value) || 0), discountAmount: undefined })}
                    />
                  ) : (
                    <p>{drawerItem.quantity}</p>
                  )}
                </label>
                <p>Nguồn gốc: <strong>{sourceLabel}</strong></p>
                {costViewAllowed ? (
                  <>
                    <label className="qc-workspace-drawer-field">
                      Giá vốn/ĐV
                      {drawerEditableTechnical ? (
                        <CurrencyInput
                          className="qc-cell-input"
                          value={drawerItem.costPrice ?? null}
                          disabled={drawerItem.costNotApplicable}
                          onChange={value => handleCostPriceChange(drawerIndex, value)}
                        />
                      ) : (
                        <p>{drawerItem.costNotApplicable ? 'Không áp dụng' : drawerItem.costPrice != null ? formatMoney(drawerItem.costPrice) : 'Còn thiếu'}</p>
                      )}
                    </label>
                  </>
                ) : (
                  <p className="qc-row-sub">Không có quyền xem giá vốn.</p>
                )}
                {pricingViewAllowed ? (
                  <label className="qc-workspace-drawer-field">
                    Markup %
                    {drawerEditablePricing ? (
                      <input
                        type="number"
                        className="qc-cell-input"
                        value={drawerItem.markupPercent ?? ''}
                        disabled={drawerItem.costPrice == null}
                        onChange={e => handleMarkupChange(drawerIndex, e.target.value)}
                        onBlur={handlePricingBlur}
                      />
                    ) : (
                      <p>{formatPercentTrim(drawerItem.markupPercent)}</p>
                    )}
                  </label>
                ) : (
                  <p className="qc-row-sub">Không có quyền xem markup.</p>
                )}
                {drawerEditableTechnical || drawerEditablePricing ? (
                  <p className="qc-row-sub">Sửa xong bấm &quot;Lưu&quot; — đóng bằng X/&quot;Huỷ&quot; sẽ KHÔNG lưu các thay đổi ở trên.</p>
                ) : null}
              </div>
              <div className="qc-workspace-modal-actions">
                <button type="button" className="qc-btn" onClick={() => closeItemDetailDrawer('discard')}>Huỷ</button>
                {drawerEditableTechnical || drawerEditablePricing ? (
                  <button type="button" className="qc-btn qc-btn-primary" onClick={() => closeItemDetailDrawer('save')}>Lưu</button>
                ) : null}
              </div>
            </div>
          </div>
        );
      })() : null}

      {costOverrideModal ? (() => {
        const targetItem = itemsDraft[costOverrideModal.index];
        return (
          <div className="qc-modal-backdrop qc-modal-backdrop--nested" onMouseDown={event => { if (event.target === event.currentTarget) setCostOverrideModal(null); }}>
            <div className="qc-workspace-preview-modal" style={{ maxWidth: 420 }}>
              <div className="qc-workspace-modal-head">
                <h3>Ghi đè giá vốn</h3>
                <button type="button" className="crm-icon-action" aria-label="Đóng" onClick={() => setCostOverrideModal(null)}>
                  <X className="qc-inline-icon" />
                </button>
              </div>
              <div className="qc-workspace-preview-modal-body">
                <label className="qc-field">
                  <span>Giá vốn mới ({workspaceCurrency})</span>
                  <CurrencyInput
                    {...moneyInput}
                    className="qc-cell-input qc-cell-input-money"
                    value={costOverrideModal.value ?? targetItem?.costPrice ?? null}
                    onChange={value => setCostOverrideModal({ ...costOverrideModal, value })}
                  />
                </label>
                <label className="qc-field">
                  <span>Lý do điều chỉnh *</span>
                  <textarea
                    rows={2}
                    value={costOverrideModal.reason}
                    onChange={e => setCostOverrideModal({ ...costOverrideModal, reason: e.target.value })}
                  />
                </label>
              </div>
              <div className="qc-workspace-modal-actions">
                <button type="button" className="qc-btn" onClick={() => setCostOverrideModal(null)}>Huỷ</button>
                <button
                  type="button"
                  className="qc-btn qc-btn-primary"
                  disabled={!costOverrideModal.reason.trim()}
                  onClick={() => {
                    const value = costOverrideModal.value;
                    if (value === null || !Number.isFinite(value) || value < 0) return;
                    applyCostOverride(costOverrideModal.index, value, costOverrideModal.reason.trim());
                  }}
                >
                  Lưu
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}
      {/* Xem hợp đồng đã gắn với báo giá ngay trong 1 cửa sổ (feedback
       * 2026-09-25, "giống phần xem bản khách hàng") - tái dùng nguyên
       * ContractDetailPage (trang đầy đủ /all-platform/contracts/[id]),
       * chỉ khác onClose để đóng modal thay vì điều hướng đi. */}
      {contractPreviewId ? (
        <div className="qc-contract-preview-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setContractPreviewId(null); }}>
          <div className="qc-contract-preview-panel">
            <button
              type="button"
              className="qc-contract-preview-close"
              aria-label="Đóng"
              onClick={() => setContractPreviewId(null)}
            >
              <X className="qc-inline-icon" />
            </button>
            <ContractDetailPage contractId={contractPreviewId} onClose={() => setContractPreviewId(null)} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
