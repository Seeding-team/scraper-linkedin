export type QuoteFormStatus = 'active' | 'inactive' | 'archived';
export type QuoteStatus = 'draft' | 'confirmed' | 'approved' | 'cancelled';
export type QuoteLayoutType =
  | 'cloudgate_standard_quote'
  | 'villa_solution_package'
  | 'markee_promo_bundle'
  | 'blank_quote';

export type QuoteFieldType =
  | 'text'
  | 'textarea'
  | 'phone'
  | 'email'
  | 'date'
  | 'number'
  | 'select'
  | 'repeater-table'
  | 'auto-number'
  | 'currency'
  | 'calculated'
  | 'repeatable-textarea'
  | 'checkbox';

export interface QuoteField {
  key: string;
  label: string;
  type: QuoteFieldType;
  required?: boolean;
  visible?: boolean;
  editable?: boolean;
  placeholder?: string;
  helpText?: string;
  defaultValue?: unknown;
  options?: string[];
  config?: {
    allowAddRows?: boolean;
    allowDeleteRows?: boolean;
    allowReorderRows?: boolean;
    initialRows?: number;
    columns?: QuoteField[];
    [key: string]: unknown;
  };
}

export interface QuoteSection {
  key: string;
  title: string;
  fields: QuoteField[];
}

/** Nhom "Tong hop gia" trong "Cot hien thi" (5 dong cua khoi tong tien cuoi bao
 * gia - KHAC HOAN TOAN voi cot bang hang muc, xem resolveQuoteItemColumns) -
 * cau hinh nay thuoc VE SCHEMA cua tung Mau bao gia (giong het cach
 * config.columns[].visible/required cua bang hang muc da la 1 phan schema),
 * KHONG hardcode theo layoutType trong resolver - xem quoteSummaryFields.ts. */
export interface SummaryFieldConfig {
  key: 'grossSubtotal' | 'subtotalBeforeVat' | 'overallDiscount' | 'totalDiscount' | 'subtotalAfterDiscount' | 'vatTotal' | 'grandTotal';
  label?: string;
  order?: number;
  defaultVisible?: boolean;
  /** true = khong duoc phep tat (hien "Bắt buộc" trong Cột hiển thị). Mac dinh
   * KHONG khoa truong nao (xem DEFAULT_SUMMARY_FIELDS) - mau nao can bat buoc 1
   * truong thi tu khai rieng required:true trong CHINH schema cua minh. */
  required?: boolean;
}

export interface QuoteSchema {
  enableDynamicPaymentPlan?: boolean;
  version: number;
  layoutType: QuoteLayoutType;
  sections: QuoteSection[];
  /** Optional - schema chua co (mau cu chua backfill) thi resolver dung fallback
   * DEFAULT_SUMMARY_FIELDS (xem quoteSummaryFields.ts), khong bao gio undefined
   * gay loi hien thi. */
  summaryFields?: SummaryFieldConfig[];
}

export interface QuoteForm {
  id: string;
  code: string;
  name: string;
  description: string;
  status: QuoteFormStatus;
  /** Mẫu dùng làm fallback khi công ty phát hành (IssuerCompany) chưa gán
   * defaultQuoteFormId riêng — chỉ đúng 1 mẫu active được set true (unique index
   * ở DB). Xem CreateQuoteModal bước "Khách hàng". */
  isDefaultTemplate?: boolean;
  /** Công ty sở hữu mẫu này — 1 công ty có thể có nhiều mẫu, nhưng 1 mẫu chỉ
   * thuộc đúng 1 công ty (không dùng chung giữa các công ty). undefined/null =
   * mẫu trung tính (vd "Mẫu báo giá chuẩn"), dùng chung cho công ty chưa có mẫu
   * riêng. Xem dropdown "Mẫu báo giá" ở Bước 1 wizard tạo báo giá. */
  issuerCompanyId?: string;
  schemaVersion: number;
  schemaJson: QuoteSchema;
  createdAt: string;
  updatedAt: string;
  sectionCount: number;
  fieldCount: number;
  shareToken?: string;
  shareEnabled?: boolean;
  shareUrl?: string;
}

export type TelegramSendStatus = 'pending' | 'success' | 'failed';

/** 1 lần gửi báo giá qua Telegram (group "Markee Team", topic "Báo giá" cố
 * định) — append-only, mỗi lần bấm gửi/gửi lại tạo 1 dòng mới. */
export interface QuoteTelegramLog {
  id: string;
  quoteId: string;
  chatId: string;
  messageThreadId?: string;
  telegramMessageId?: string;
  status: TelegramSendStatus;
  errorMessage?: string;
  sentById?: string;
  sentAt: string;
}

/** Đơn vị phát hành báo giá (bên bán) — vd SecurityZone/Cloudgate/Markee. Tách biệt
 * với khách hàng CRM (bên nhận). Chọn ở Bước 1 wizard tạo báo giá; thông tin được
 * SNAPSHOT thẳng vào QuoteData lúc chọn (xem quoteDraftFromForm) — sửa công ty ở
 * danh mục sau này không ảnh hưởng báo giá đã tạo. */
/** 1 dong goi y trong picker "Giới hạn theo Email/SĐT" (xem
 * SeedingQuoteRepository.getAccessSuggestions()) - name/role de hien thi
 * phan biet, email/phone co the null (1 nguon chi co 1 trong 2). */
export interface QuoteAccessSuggestion {
  name: string;
  role: string;
  email?: string | null;
  phone?: string | null;
}

export interface IssuerCompany {
  id: string;
  code: string;
  legalName: string;
  brandName?: string;
  address?: string;
  contactName?: string;
  /** Chức vụ của "Người liên hệ" (contactName) - tái sử dụng dropdown Chức vụ chung (category_type=crm_position). */
  positionCategoryId?: string;
  positionLabel?: string;
  phone?: string;
  email?: string;
  website?: string;
  taxCode?: string;
  logoUrl?: string;
  defaultQuoteFormId?: string;
  status: 'active' | 'inactive';
  /** Workspace "nhà" của đơn vị phát hành này (CRM_INSTANCE, vd 'markee'/'cloudgate') -
   * dùng để gợi ý MẶC ĐỊNH đúng đơn vị theo workspace đang chạy lúc tạo báo giá mới
   * (xem CreateQuoteModal.tsx) - KHÔNG dùng để lọc/ẩn, mọi workspace vẫn thấy đủ
   * danh sách (bảng quote_issuer_companies dùng chung giữa các workspace). */
  instance?: string;
  /** (I) Điều khoản thanh toán MẶC ĐỊNH của đơn vị phát hành này - SNAPSHOT
   * 1 LẦN vào custom block 'payment_terms' của báo giá lúc tạo mới (nếu block
   * đó đang trống) - sửa ở đây KHÔNG đổi báo giá đã tạo trước đó. */
  paymentTerms?: string;
}

export interface BundleSnapshotComponent {
  componentId: string;
  sku?: string;
  name?: string;
  description?: string;
  unit?: string;
  quantity: number;
  computedQuantity: number;
  displayText: string;
  unitPriceVnd: number;
  monthlyPriceVnd?: number | null;
  annualCommitMonthlyPriceVnd?: number | null;
  defaultCostPriceVnd?: number | null;
  defaultMarkupPercent?: number | null;
  defaultCustomerPriceVnd?: number | null;
  quota?: string | null;
  customerDisplayName?: string | null;
  crmNote?: string | null;
  quotaPoolKey?: string | null;
  quotaPoolName?: string | null;
  quotaPoolQuota?: string | null;
  quotaPoolLimit?: number | null;
  required?: boolean;
  overagePolicy?: string | null;
  showOnQuote?: boolean;
  sortOrder?: number;
}

export interface BundleSnapshotValue {
  pricingMode?: 'fixed' | 'auto';
  targetGrossMarginPercent?: number | null;
  components: BundleSnapshotComponent[];
  /** "Ẩn/Hiện GIÁ của thành phần con trên báo giá" (2026-10-14, doi y nghia tu
   * "an/hien THANH PHAN CON" - yeu cau xac nhan lai: ten thanh phan con LUON
   * hien voi khach, chi GIA tung thanh phan la can bat/tat) - mac dinh FALSE
   * (an gia tung thanh phan, chi gia o dong goi cha). Bat len (true) thi khach
   * thay ca gia rieng tung thanh phan con. CHI anh huong hien thi o
   * QuoteDocumentRenderer (preview/PDF/link cong khai) - man Sale sua
   * (QuoteWorkspaceModal.tsx, bundleComponentsToWorkspaceRows) LUON hien du
   * thanh phan con VA gia cua chung, khong doc field nay. */
  showComponentsOnQuote?: boolean;
  /** "Chuan hoa gia von Combo" (2026-10-13) - nguon gia von dang dung:
   * 'target' = dung CHINH gia von muc tieu cua Combo (targetCostPerMonthVnd),
   * KHONG tinh tu thanh phan con. 'rollup' (mac dinh khi chua cau hinh HOAC
   * bao gia cu chua co key nay) = hanh vi CU 100% (tong gia von thanh phan
   * con, calculateBundleComponentCost). Fixed/Auto deu dung CHUNG 1 nguon
   * nay. */
  costSource?: 'target' | 'rollup';
  /** Gia von muc tieu/thang cua Combo, DONG BANG luc them vao bao gia (tu
   * ServiceCatalogItem.defaultCostPriceVnd cua CHINH Combo, KHAC gia von
   * tung thanh phan con) - KHONG tu tinh lai khi giam gia/doi Chu ky/xoa
   * thanh phan con. Chi dung khi costSource==='target'. */
  targetCostPerMonthVnd?: number | null;
}

export interface QuoteItem {
  warrantyScope?: string | null;
  id?: string;
  quoteId?: string;
  parentItemId?: string;
  /** Muc cha (Section, "I/II/III..." kieu file Excel) khong tinh tien - server
   * (quote_update RPC, migration 104) tu ep quantity/unitPrice/costPrice ve
   * 0/null cho dong nay bat ke FE gui gi len. 'item' (mac dinh) = hang muc
   * that, tinh tien binh thuong. Neu thuoc 1 nhom, parentItemId tro toi id
   * cua dong section do. */
  rowType?: 'section' | 'item';
  description?: string;
  serviceDescription?: string;
  unit?: string;
  quantity: number;
  unitPrice: number | null;
  discountPercent?: number;
  discountAmount?: number;
  discountType?: 'percent' | 'amount';
  amountAfterDiscount?: number;
  /** Ghi chú/Khuyến mãi rieng cho tung dong hang muc (public, khach xem duoc -
   * KHAC voi warrantyScope). Da co san o DB/backend (quote_items.note), chua
   * tung duoc khai bao rieng o day (roi vao index signature) - khai bao ro de
   * co type-safety, theo dung tien le VillaSolutionItem.note. */
  note?: string | null;
  vatRate: number;
  subtotalAmount?: number;
  vatAmount?: number;
  totalAmount?: number;
  /** true = vatAmount la gia tri LITERAL lay tu Excel luc Import (khac voi
   * ty le vatRate*subtotal tinh lai - Excel co the da lam tron san, vd
   * CG-EU lam tron VAT ve boi so 1000). Chi dung o buoc TAO quote tu Import
   * Excel de khop CHINH XAC Excel goc khi Sale chua sua gi; bi xoa (false)
   * ngay khi Sale sua bat ky truong anh huong toi VAT (unitPrice/quantity/
   * discount/vatRate) de quay lai cong thuc tinh lai binh thuong. */
  excelLocked?: boolean;
  sortOrder?: number;
  children?: QuoteItem[];
  /** Danh mục dịch vụ: truy vết + snapshot USD/VND/tỷ giá đông cứng lúc chọn dịch vụ. */
  catalogItemId?: string;
  bundleSnapshot?: BundleSnapshotComponent[] | BundleSnapshotValue;
  __bundleComponent?: boolean;
  /** Chi dung trong QuoteDocumentRenderer.tsx - true khi dong thanh phan con
   * nay PHAI che cot gia (Combo cha dang showComponentsOnQuote!==true). Gan
   * san luc dung bundleComponentsToDisplayItems() vi renderCell() chi nhan
   * dong con, khong co ngu canh Combo cha. */
  __bundleComponentPricesHidden?: boolean;
  __bundleComponentIds?: string[];
  __bundlePoolKey?: string | null;
  __bundleRequired?: boolean;
  __bundleCanDeriveCost?: boolean;
  listPriceUsd?: number;
  unitPriceUsd?: number;
  exchangeRate?: number;
  unitPriceVnd?: number;
  /** Gia von/markup noi bo (migration 086) - null = chua nhap (bao gia cu
   * hoac chua ai dien), KHONG bia du lieu. costTotal = quantity*costPrice,
   * tinh o backend, null neu costPrice null. */
  costPrice?: number | null;
  /** Gia von GOC bang VND (chi o bao gia USD) - doi lai VND khong troi do lam tron. */
  costPriceVnd?: number | null;
  markupPercent?: number | null;
  costTotal?: number | null;
  /** true = hạng mục này không có giá vốn để nhập (migration 090) - cho phép
   * bỏ qua yêu cầu "bắt buộc giá vốn" khi bàn giao sang xử lý giá, KHÁC với
   * costPrice=null mặc định (= "chưa nhập", vẫn bị chặn bàn giao). */
  costNotApplicable?: boolean;
  /** Bảng giá VPS Zone (migration 106) - snapshot đông cứng lúc chọn từ danh
   * mục, KHÔNG BAO GIỜ đọc lại price_book_items sau khi đã chọn. Sửa/override
   * trong quote chỉ ghi vào các field của CHÍNH dòng này, không gọi ngược lại
   * Bảng giá VPS Zone chuẩn. */
  priceBookItemId?: string | null;
  priceBookVersionId?: string | null;
  priceBookSnapshot?: Record<string, unknown> | null;
  costOverrideReason?: string | null;
  costOverrideBy?: string | null;
  costOverrideAt?: string | null;
  costPriceOriginal?: number | null;
  /** Chu ky "tra thang/tra nam" (migration 189) - dung chung moi nhom san
   * pham co ca 2 gia tu danh muc (vd Markee Chat MCHAT-AGENT). null/undefined
   * = hang muc chi co 1 gia (khong doi duoc chu ky) hoac bao gia cu truoc
   * tinh nang nay - calculateItemSubtotal() coi nhu billingTermMonths=1,
   * hanh vi tinh tien giu nguyen y het truoc day. */
  billingCycle?: 'monthly' | 'annual' | null;
  /** So thang nhan vao Thanh tien khi billingCycle='annual' (thuong la 12) -
   * dung boi calculateItemSubtotal(). 1/null cho hang muc thang thuong. */
  billingTermMonths?: number | null;
  /** Snapshot 2 gia goc tu danh muc luc them hang (KHONG doi khi danh muc doi
   * sau nay, giong nguyen tac snapshot cua bundleSnapshot) - dung de doi qua
   * lai Chu ky ma khong can goi lai danh muc. */
  catalogMonthlyPriceVnd?: number | null;
  catalogAnnualCommitMonthlyPriceVnd?: number | null;
  [key: string]: unknown;
}

export interface VillaSolutionItem {
  name: string;
  description?: string;
  originalPrice?: number;
  offerPrice: number;
  note?: string;
  /** Danh mục dịch vụ: truy vết nguồn gốc khi dòng này được chọn từ "+ Chọn từ
   * danh mục" (giống QuoteItem.catalogItemId) — undefined nếu dòng nhập tay
   * ("+ Thêm hạng mục ngoài danh mục"). Chỉ là truy vết, KHÔNG live-join lại
   * Danh mục dịch vụ - giá/tên đã snapshot thẳng vào name/description/offerPrice
   * lúc chọn, sửa danh mục sau này không ảnh hưởng báo giá đã lưu (data JSONB). */
  catalogItemId?: string;
}

/** 7 loại khối nội dung tự do Sale có thể thêm ngay lúc tạo báo giá (không đụng
 * mẫu gốc) — xem CustomBlocksEditor.tsx. Tất cả trừ 'custom_field' chỉ cho phép
 * tối đa 1 khối/báo giá (tránh trùng lặp). */
export type CustomBlockKind =
  | 'scope_of_work'
  | 'timeline'
  | 'handover'
  | 'payment_terms'
  | 'warranty'
  | 'note'
  | 'custom_field';

/** 1 khối nội dung tự do — chỉ lưu trong `QuoteData.customBlocks` của ĐÚNG báo
 * giá đang tạo/sửa, không ghi ngược vào mẫu (`quote_forms.schema_json`). Sống
 * sót qua sửa draft và tạo phiên bản mới vì đi kèm `data` (đã tự schema-less,
 * không cần đổi form_snapshot/backend). */
export interface CustomBlock {
  id: string;
  kind: CustomBlockKind;
  title: string;
  content: string;
}

export interface PaymentPlanRow {
  id: string;
  phase: string;
  percent: number;
  condition: string;
  note: string;
}

export interface QuoteData {
  paymentPlan?: PaymentPlanRow[];
  quoteTitle?: string;
  quoteNumber?: string;
  quoteDate?: string;
  validityDays?: number;
  currency?: string;
  solutionItems?: VillaSolutionItem[];
  /** Cột bảng dịch vụ hiện cho KHÁCH (public link/PDF) — không có nghĩa là
   * undefined = hiện hết. Nội bộ (preview/detail) luôn hiện đủ cột, không bị
   * ảnh hưởng bởi field này. Xem QuoteDocumentRenderer (mode==='public'). */
  visibleColumns?: string[];
  /** Trường "Tổng hợp giá" hiện cho KHÁCH (5 dòng khối tổng tiền) - áp dụng ở
   * MỌI mode (preview/detail/public/print), KHÁC với visibleColumns (chỉ lọc ở
   * public/print/preview, mode='detail' luôn hiện đủ cột bảng). Xem
  * quoteSummaryFields.ts. */
  visibleSummaryFields?: string[];
  /** Truong thong tin khach hang hien cho KHACH (public/PDF/preview khach).
   * undefined = dung mac dinh: Kinh gui + Khach hang + SDT lien he + Email. */
  visibleCustomerFields?: string[];
  /** Section cuoi tai lieu bi an theo tung bao gia. undefined/rong = hien
   * tat ca de tuong thich nguoc voi moi bao gia cu. Chi an luc render, khong
   * xoa paymentPlan/customBlocks/notes/chu ky khoi data. */
  hiddenDocumentSections?: string[];
  customBlocks?: CustomBlock[];
  /** Id Don vi phat hanh da snapshot vao cac field seller* (applyIssuerCompanySnapshot). */
  issuerSnapshotCompanyId?: string;
  /** Dieu khoan thanh toan mac dinh cua issuer da snapshot lan gan nhat (applyIssuerPaymentTermsSnapshot). */
  issuerPaymentTermsSnapshot?: string;
  /** (D) id crm_contacts cua "Người liên hệ" da chon luc tao/sua bao gia nay -
   * CHI la tham chieu snapshot-tai-thoi-diem (khong doc song tu crm_contacts),
   * cac gia tri hien thi THAT su van la customerRecipient/customerPhone/
   * customerEmail o cung object nay - xem quoteDraftFromForm trong
   * modules/crm/integrations/quotes/types.ts. */
  customerContactId?: string;
  /** Huong giay + do rong cot da keo tay o toolbar in, luu qua nut "Lưu"
   * tren QuoteDetailPage (trang noi bo da dang nhap) - xem
   * SeedingQuoteRepository.updatePrintLayoutPrefs + backend
   * set_print_layout_prefs. columnWidths key la QuoteItemColumn['key']. KHONG
   * duoc set tu trang public /baogia/[token] (khong xac thuc) - xem thao
   * luan trong PublicQuotePage.tsx. */
  printLayoutPrefs?: {
    orientation: 'portrait' | 'landscape';
    columnWidths?: Record<string, number>;
  };
  /** Số tiền giảm giá cố định toàn báo giá (VND/USD) khi nhập theo số tiền thay vì %. */
  overallDiscountAmount?: number | null;
  overallDiscountType?: 'percent' | 'amount' | null;
  vatAmount?: number | null;
  vatType?: 'percent' | 'amount' | null;
  itemDiscountTypes?: Record<string, 'percent' | 'amount'>;
  [key: string]: unknown;
}

export interface Quote {
  id: string;
  code?: string;
  grandTotal?: number;
  accountId?: string;
  contactId?: string;
  dealId?: string;
  quoteFormId: string;
  /** Chỉ dùng để truy vết nguồn gốc — thông tin bên bán hiển thị luôn đọc từ `data`
   * (snapshot lúc tạo/sửa), KHÔNG bao giờ live-join lại quote_issuer_companies. */
  issuerCompanyId?: string;
  quoteNumber: string;
  status: QuoteStatus;
  formSchemaVersion: number;
  formSnapshot: QuoteSchema;
  data: QuoteData;
  items: QuoteItem[];
  subtotalAmount: number;
  vatAmount: number;
  totalAmount: number;
  /** Tien te CAP QUOTE: 'VND' (mac dinh, ke ca bao gia cu) | 'USD'. Moi so tien cua
   * quote/hang muc nam TRONG tien te nay. */
  currency: string;
  /** So VND cho 1 USD, DONG BANG luc tao/chuyen currency (null voi bao gia VND). */
  exchangeRate?: number | null;
  currencySnapshot?: { currency: string; exchange_rate: number | null; base_currency: string; captured_at: string } | null;
  /** "Gia da gom VAT" toggle (migration 204, 2026-11-04) - 'exclusive' (mac
   * dinh, HANH VI CU - unitPrice chua gom VAT, VAT cong them) | 'inclusive'
   * (unitPrice da gom VAT, VAT tach nguoc ra). Khong truyen = 'exclusive' =
   * bao gia cu. Xem calculateItemSubtotal trong quoteCalculations.ts. */
  priceMode?: 'exclusive' | 'inclusive';
  issuedAt: string;
  validUntil?: string;
  createdById?: string;
  createdAt: string;
  updatedAt: string;
  updatedById?: string;
  approvedById?: string;
  approvedAt?: string;
  publicToken?: string;
  publicUrl?: string;
  publicEnabled?: boolean;
  /** "Giới hạn xem link báo giá bằng Email hoặc Số điện thoại" (migration 118)
   * - NOI BO, khong bao gio co mat tren Quote lay tu getPublicQuote() (khach
   * xem link cong khai). `publicAccessMode`: 'none' | 'email' | 'phone'. */
  publicAccessMode?: 'none' | 'email' | 'phone';
  publicAllowedEmails?: string[];
  publicAllowedPhones?: string[];
  /** Chuỗi phiên bản (V1/V2/V3...) — cùng versionChainId là cùng 1 chuỗi báo
   * giá, versionNumber tăng độc lập theo thứ tự tạo (không suy theo ngày).
   * parentQuoteId trỏ bản ngay trước nó trong chuỗi (null nếu là V1 gốc). */
  versionChainId?: string;
  versionNumber?: number;
  parentQuoteId?: string;
  /** Phase 2 "Workspace xu ly bao gia" (migration 085) - buoc xu ly noi bo,
   * chi y nghia khi status='draft' (xem QuoteProcessingStage). Nguoi phu
   * trach ky thuat/bao gia co the khac createdById. */
  processingStage?: QuoteProcessingStage;
  technicalOwnerId?: string;
  quoteOwnerId?: string;
  /** Ten hien thi that cua Sale dang duoc gan (quote_owner_id) - backend tra
   * san qua embed, dung de hien "Người liên hệ" tren tai lieu bao gia (xem
   * QuoteDocumentRenderer contactPersonName) thay vi field tu do
   * sellerContactName. null/undefined = quote chua co Sale. */
  quoteOwnerName?: string | null;
  /** Gia von/loi nhuan (migration 086) - tinh THAT o backend tu cost_price
   * tung dong (khong tin so tong tu FE). hasCostData=false khi CHUA co dong
   * nao nhap cost_price - UI phai hien "Chua co du lieu gia von", KHONG bia
   * so 0. netRevenue = totalAmount - vatAmount (doanh thu thuan, sau chiet
   * khau, TRUOC VAT - khac totalAmount da gom VAT). */
  hasCostData?: boolean;
  costTotal?: number | null;
  netRevenue?: number | null;
  grossProfit?: number | null;
  grossMarginPercent?: number | null;
  /** Quyen DOC (khac hoan toan hasCostData - "Không có quyền xem" != "Chưa
   * có dữ liệu", UI phai phan biet 2 truong hop nay). false = backend da CHU
   * DONG ha costTotal/hasCostData/item.costPrice ve null/false du gia tri
   * that co ton tai, vi user hien tai KHONG co quyen xem gia von (khong phai
   * technical_owner/quote_owner/admin cua quote nay). */
  costViewAllowed?: boolean;
  /** Tuong tu costViewAllowed nhung cho markupPercent (tung dong item) - chi
   * admin/quote_owner (Sale duoc gan) moi co, Presale (chi la technical_owner)
   * KHONG duoc xem markupPercent du co the xem duoc costPrice. */
  pricingViewAllowed?: boolean;
  /** Tuong tu costViewAllowed nhung cho grossProfit/grossMarginPercent -
   * false = khong co quyen xem loi nhuan (chi admin/quote_owner moi co). */
  profitabilityViewAllowed?: boolean;
  /** Phase 1/3 lifecycle that (migration 087) - soft-delete/cancel/publish/
   * send/request-changes. Tat ca deu co the null (chua xay ra). */
  deletedAt?: string | null;
  deletedById?: string | null;
  cancellationReason?: string | null;
  /** Ket qua cua KHACH sau phat hanh (migration 179): null = dang cho phan hoi; 'lost' = Khong chot / OUT. */
  customerOutcome?: 'lost' | null;
  lostReason?: string | null;
  lostReasonLabel?: string | null;
  lostReasonOther?: string | null;
  lostNote?: string | null;
  lostById?: string | null;
  lostByName?: string | null;
  lostAt?: string | null;
  cancelledAt?: string | null;
  cancelledById?: string | null;
  publishedAt?: string | null;
  publishedById?: string | null;
  sentAt?: string | null;
  sentById?: string | null;
  requestedChangesTargetStage?: 'technical' | 'pricing' | null;
  requestedChangesReason?: string | null;
  requestedChangesAt?: string | null;
  requestedChangesById?: string | null;
  /** Du an that (migration 097) - null = bao gia doc lap, khong gan Du an
   * nao (hop le, tuong thich du lieu cu). */
  projectId?: string | null;
  /** SLA XU LY NOI BO that (migration 097) - KHAC HOAN TOAN validUntil
   * (hieu luc bao gia VOI KHACH HANG). slaStartedAt set 1 lan luc "Gui yeu
   * cau xu ly" (request->technical), slaDueAt nguoi tao chon, completedAt
   * CHI set khi gui email thanh cong that. */
  slaStartedAt?: string | null;
  slaDueAt?: string | null;
  completedAt?: string | null;
  /** Giam gia tong cap quote (migration 106, muc 6.9) - null = khong ap dung.
   * Chi anh huong hien thi Buoc 2 (Gia sau giam/Margin sau giam), KHONG dung
   * de tinh lai subtotalAmount/vatAmount/totalAmount o tren. */
  overallDiscountPercent?: number | null;
  overallDiscountType?: 'percent' | 'amount' | null;
  /** "Loai bao gia" (migration 112) - multi-select CODE cua
   * category_type='crm_quote_type' (Danh muc CRM), DOC LAP voi Linh vuc
   * khach hang. Luon la mang (co the rong []), khong bao gio null/undefined
   * tu response that (server tra `row.get(...) or []`). */
  quoteTypeCodes?: string[];
  /** Toan bo field duoi day CHI CO tren ket qua tu getQuotesByPhase()
   * (backend gom theo version_chain_id + join project/owner cung luc, xem
   * list_quotes_by_phase()) - khong co tren getQuote()/getQuotes() thuong. */
  phase?: QuotePhase;
  versionCount?: number;
  currentVersionNumber?: number;
  /** Gia khach TRUOC VAT, SAU chiet khau - alias cua netRevenue, dat ten
   * rieng cho dung wording cot "GIÁ KHÁCH" trong Quote Center. */
  customerPriceBeforeVat?: number | null;
  project?: { id: string; code: string | null; name: string | null; status: string | null } | null;
  technicalOwner?: { id: string; name: string | null } | null;
  quoteOwner?: { id: string; name: string | null } | null;
}

/** 5 bucket THAT cua Quote Center (Trung tam bao gia) - suy tu
 * processing_stage/status/sent_at THAT o backend (_derive_quote_phase),
 * KHONG phai enum rieng luu trong DB. 'admin_review' la buoc cho Admin duyet
 * (khong phai "CEO review" - he thong khong co role CEO rieng). */
export type QuotePhase = 'presale' | 'sale_markup' | 'admin_review' | 'ready_to_send' | 'sent';

export interface QuotePhaseCounts extends Record<QuotePhase, number> {
  all: number;
}

export interface QuotesByPhaseResult {
  items: Quote[];
  counts: QuotePhaseCounts;
  /** Section 7 - KPI SLA Quote Center. Dem TREN CA TAP DA LOC (bam theo
   * Customer/Project/Owner/Team/Mine/Period hien tai) TRUOC pagination -
   * KHONG phai dem tren `items` (chi 1 trang). */
  slaCounts: { overdue: number; dueSoon: number };
  page: number;
  pageSize: number;
  total: number;
}

export interface QuoteVersionResult {
  quote: Quote;
  created: boolean;
  sourceQuoteId?: string;
  sourceVersionNumber?: number;
  redirectedFromClickedQuote: boolean;
}

/** 4 buoc that (khong phai Presale/Sale/CEO gia) - xem quote_set_processing_stage
 * RPC (migration 085): chi tien, khong lui, chi doi duoc khi status='draft'. */
export type QuoteProcessingStage =
  | 'request'
  | 'technical'
  | 'pricing'
  | 'review'
  | 'ready_to_publish'
  | 'published';

export interface QuoteHandoffChecklist {
  quoteId: string;
  scopeConfirmed: boolean;
  scopeNote?: string | null;
  costConfirmed: boolean;
  costNote?: string | null;
  timelineConfirmed: boolean;
  timelineNote?: string | null;
  assumptionConfirmed: boolean;
  assumptionNote?: string | null;
  handoffNote?: string | null;
  handedOffAt?: string | null;
  handedOffById?: string | null;
  updatedAt?: string | null;
  updatedById?: string | null;
}

export type UpdateQuoteHandoffChecklistInput = Omit<QuoteHandoffChecklist, 'quoteId' | 'handedOffAt' | 'handedOffById' | 'updatedAt' | 'updatedById'>;

export interface QuoteActivityLogEntry {
  id: string;
  quoteId: string;
  actorId?: string;
  action: string;
  changes?: Record<string, unknown> | null;
  createdAt: string;
}

export interface QuoteReference {
  id?: string;
  number?: string;
  url?: string;
  totalAmount?: number;
  status?: QuoteStatus;
}

export interface CreateQuoteFormInput {
  name: string;
  description?: string;
  status: QuoteFormStatus;
  layoutType?: QuoteLayoutType;
  schemaVersion?: number;
  schemaJson: QuoteSchema;
  issuerCompanyId?: string;
}

export type UpdateQuoteFormInput = Partial<CreateQuoteFormInput>;

export interface CreateIssuerCompanyInput {
  code: string;
  legalName: string;
  brandName?: string;
  address?: string;
  contactName?: string;
  positionCategoryId?: string;
  phone?: string;
  email?: string;
  website?: string;
  taxCode?: string;
  logoUrl?: string;
  defaultQuoteFormId?: string;
  status?: 'active' | 'inactive';
  sortOrder?: number;
  paymentTerms?: string;
}

export type UpdateIssuerCompanyInput = Partial<CreateIssuerCompanyInput>;

export interface CreateQuoteInput {
  quoteFormId: string;
  dealId?: string;
  issuerCompanyId?: string;
  status?: QuoteStatus;
  data: QuoteData;
  items?: QuoteItem[];
  projectId?: string | null;
  slaDueAt?: string | null;
  quoteTypeCodes?: string[];
  /** 'VND' | 'USD' + ty gia (VND/USD). Bo trong = VND. */
  currency?: string;
  exchangeRate?: number | null;
  /** "Gia da gom VAT" (migration 204) - bo trong = 'exclusive' (HANH VI CU). */
  priceMode?: 'exclusive' | 'inclusive';
}

export interface UpdateQuoteInput {
  data?: QuoteData;
  items?: QuoteItem[];
  issuerCompanyId?: string;
  quoteFormId?: string;
  projectId?: string | null;
  slaDueAt?: string | null;
  overallDiscountPercent?: number | null;
  quoteTypeCodes?: string[];
  /** Doi tien te bao gia DRAFT - PHAI gui kem toan bo `items` da quy doi. */
  currency?: string;
  exchangeRate?: number | null;
  /** "Gia da gom VAT" (migration 204) - KHONG can gui kem items (chi doi
   * cach dien giai unitPrice, khong rescale gi ca - khac han currency). */
  priceMode?: 'exclusive' | 'inclusive';
}

/** Snapshot ket qua wizard "Import Báo Giá Excel" (2026-12-03) - tra ve tu
 * ImportQuoteExcelWizard.tsx sau khi nguoi dung chon sheet + xac nhan link
 * CRM, dua vao QuoteWorkspaceModal (initialImportSnapshot) de dien san form
 * tao moi. Luu lai NGUYEN VEN vao data.excelImport luc tao de 3 tab noi bo
 * (IN/TONG HOP/EU) doc lai - KHONG bao gio doc field nay tu
 * QuoteDocumentRenderer.tsx (public/PDF). */
export interface QuoteExcelImportSnapshot {
  fileUrl: string | null;
  fileHash: string;
  fileName: string;
  sheet: string;
  meta: {
    issuer_name?: string;
    issuer_address?: string;
    issuer_email?: string;
    issuer_phone?: string;
    issuer_website?: string;
    customer_name?: string;
    customer_address?: string;
    quote_number?: string;
    quote_date?: string;
  };
  items: Array<{
    stt?: string | null;
    sku?: string | null;
    description: string;
    unit?: string | null;
    warrantyScope?: string | null;
    quantity: number;
    unitPrice: number | null;
    vatRate: number | null;
    subtotalAmount?: number | null;
    /** So tien VAT GHI SAN trong Excel (co the da lam tron theo cach rieng
     * cua file, KHAC voi vatRate*subtotal tinh lai) - dung de khop CHINH XAC
     * Excel goc khi tao quote (xem QuoteItem.excelLocked). */
    vatAmount?: number | null;
    costPrice?: number | null;
    costMatchMethod?: string | null;
    warnings: string[];
  }>;
  /** Suy ra tu tieu de cot thuc te cua sheet gui khach duoc chon ("Don gia"
   * truoc VAT vs "Don gia sau thue") - KHONG hardcode, co the khac nhau giua
   * cac file Excel khac nhau. */
  priceMode?: 'exclusive' | 'inclusive';
  logoUrl?: string | null;
  issuerCompanyId?: string;
  dealId?: string;
  contactId?: string;
  technicalOwnerId?: string;
  quoteOwnerId?: string;
  warnings: Array<{ sheet: string | null; row: number | null; message: string; level: string }>;
  rawSnapshot: {
    in: { sheet: string; rows: unknown[][] };
    tongHop: { sheet: string; rows: unknown[][] };
    eu: { sheet: string; rows: unknown[][] };
  };
  /** Bang nghiep vu day du cot (STT/Solution/Don gia/VAT/Markup/Margin...)
   * cho 3 tab noi bo IN/TONG HOP/EU - thay the rawSnapshot tho khi render UI. */
  businessSheets?: {
    in: Array<{
      stt: string | null; solution: string | null; vendor: string | null; partNumber: string | null;
      description: string; quantity: number | null; unitPrice: number | null; subtotalAmount: number | null;
      vatAmount: number | null; unitPriceAfterVat: number | null; totalAfterVat: number | null;
    }>;
    tongHop: Array<{
      stt: string | null; solution: string | null; description: string;
      inputWtVat: number | null; inputIncludedVat: number | null; enduserWtVat: number | null;
      enduserIncludedVat: number | null; rate: number | null; income: number | null; margin: number | null;
      pctVsEstimate: number | null;
    }>;
    eu: Array<{
      stt: string | null; partNumber: string | null; description: string; quantity: number | null;
      unitPrice: number | null; subtotalAmount: number | null; vatAmount: number | null;
      unitPriceAfterVat: number | null; totalAfterVat: number | null; rate: number | null;
    }>;
  };
  /** Grid GENERIC (moi cell Excel, khong loc/hardcode cot nao) cho 3 sheet
   * IN/TONG HOP/EU - dung de HIEN THI DOI CHIEU voi Excel goc tren trang chi
   * tiet (/all-platform/quotes/[id]), TACH BIET voi businessSheets (van giu
   * nguyen, dang duoc QuoteWorkspaceModal.tsx dung that cho picker "chon gia
   * von tu sheet IN" - KHONG duoc xoa/doi shape). File them cot moi se tu
   * hien ra o day vi khong co danh sach field cung nao. */
  fullSheets?: {
    in: ExcelGenericGrid;
    tongHop: ExcelGenericGrid;
    eu: ExcelGenericGrid;
  };
}

export interface ExcelGenericGridCell {
  value: string | number | null;
  format: 'text' | 'number' | 'money' | 'percent' | 'date';
  rowSpan: number;
  colSpan: number;
  hyperlink?: string | null;
}

export interface ExcelGenericGrid {
  rows: ExcelGenericGridCell[][];
  columnCount: number;
}
