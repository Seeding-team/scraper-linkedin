import { useEffect, useMemo, useState } from 'react';
import { X, UploadCloud, AlertTriangle, CheckCircle2, Loader2, FileSpreadsheet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { seedingQuoteRepository } from '../../quotes';
import type { IssuerCompany, QuoteExcelImportSnapshot } from '../../quotes';
import type { ContactOption } from './dealHydration';
import { usersService, type QuoteBusinessRoleUser } from '@/services/all-platform.service';

type ParsedCustomerSheet = {
  sheet: string;
  meta: Record<string, string>;
  items: QuoteExcelImportSnapshot['items'];
  priceMode: 'exclusive' | 'inclusive';
  logoUrl: string | null;
};

type ParseResult = {
  filename: string;
  customerSheets: ParsedCustomerSheet[];
  businessSheets: QuoteExcelImportSnapshot['businessSheets'];
  fullSheets: QuoteExcelImportSnapshot['fullSheets'];
  rawSnapshot: QuoteExcelImportSnapshot['rawSnapshot'];
  warnings: QuoteExcelImportSnapshot['warnings'];
  fileUrl: string | null;
  fileHash: string;
  fileName: string;
  duplicateOf: { quoteId: string; title: string | null; createdAt: string } | null;
};

export function ImportQuoteExcelWizard({
  customerId,
  deals,
  contacts,
  onClose,
  onImport,
}: {
  customerId?: string | null;
  deals: Array<{ id: string; servicePackage?: string; package?: string; nextStep?: string; stage?: string }>;
  contacts: ContactOption[];
  onClose: () => void;
  onImport: (snapshot: QuoteExcelImportSnapshot) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Phai goi dung API loc theo quote_business_role (giong QuoteWorkspaceModal),
  // KHONG dung danh sach "members" chung cua team - members khong loc theo
  // quote_business_role nen rong/sai o day (bug da gap thuc te: dropdown
  // Presale/Sale trong wizard rong trong khi popup tao bao gia thuong van co).
  const [presaleUsers, setPresaleUsers] = useState<QuoteBusinessRoleUser[]>([]);
  const [saleUsers, setSaleUsers] = useState<QuoteBusinessRoleUser[]>([]);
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
  const [parseResult, setParseResult] = useState<ParseResult | null>(null);
  const [selectedSheet, setSelectedSheet] = useState<string>('');
  const [issuerCompanies, setIssuerCompanies] = useState<IssuerCompany[]>([]);
  const [issuerMode, setIssuerMode] = useState<'existing' | 'new'>('existing');
  const [issuerCompanyId, setIssuerCompanyId] = useState('');
  const [newIssuerName, setNewIssuerName] = useState('');
  const [newIssuerCode, setNewIssuerCode] = useState('');
  const [dealId, setDealId] = useState('');
  const [contactId, setContactId] = useState('');
  const [technicalOwnerId, setTechnicalOwnerId] = useState('');
  const [quoteOwnerId, setQuoteOwnerId] = useState('');
  const [warningsAck, setWarningsAck] = useState(false);

  useEffect(() => {
    seedingQuoteRepository.getIssuerCompanies().then(setIssuerCompanies).catch(() => setIssuerCompanies([]));
  }, []);

  const selectedSheetData = useMemo(
    () => parseResult?.customerSheets.find(cs => cs.sheet === selectedSheet) || null,
    [parseResult, selectedSheet]
  );

  const sheetWarnings = useMemo(() => {
    if (!parseResult) return [];
    const global = parseResult.warnings.filter(w => w.sheet === null);
    const forSheet = parseResult.warnings.filter(w => w.sheet === selectedSheet);
    return [...global, ...forSheet];
  }, [parseResult, selectedSheet]);

  function collectUploadedUrls(pr: ParseResult | null): string[] {
    if (!pr) return [];
    const urls: string[] = [];
    if (pr.fileUrl) urls.push(pr.fileUrl);
    for (const cs of pr.customerSheets) {
      if ((cs as any).logoUrl) urls.push((cs as any).logoUrl);
    }
    return urls;
  }

  async function cleanupUploaded(pr: ParseResult | null) {
    const urls = collectUploadedUrls(pr);
    if (urls.length === 0) return;
    try {
      await seedingQuoteRepository.cleanupExcelImportFiles(urls);
    } catch {
      // Best-effort - khong chan user dong wizard vi loi don rac.
    }
  }

  async function handleCancel() {
    await cleanupUploaded(parseResult);
    onClose();
  }

  async function handleFile(file: File) {
    setBusy(true);
    setError('');
    try {
      // Upload lai file khac (hoac thu lai sau loi) ma file truoc da len
      // Storage roi - don truoc de khong tich rac (feedback 2026-12-03, muc 9).
      await cleanupUploaded(parseResult);
      const data = await seedingQuoteRepository.parseExcelImport(file, customerId);
      setParseResult(data);
      const first = data.customerSheets?.[0];
      if (first) {
        setSelectedSheet(first.sheet);
        const guessedIssuer = issuerCompanies.find(
          c =>
            first.meta?.issuer_name &&
            (c.legalName?.toLowerCase().includes(first.meta.issuer_name.toLowerCase().slice(0, 12)) ||
              c.brandName?.toLowerCase().includes(first.meta.issuer_name.toLowerCase().slice(0, 12)))
        );
        if (guessedIssuer) {
          setIssuerMode('existing');
          setIssuerCompanyId(guessedIssuer.id);
        } else {
          setIssuerMode('new');
          setNewIssuerName(first.meta?.issuer_name || '');
        }
      }
      setStep(2);
    } catch (e: any) {
      setError(e?.message || 'Không đọc được file Excel');
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!parseResult || !selectedSheetData) return;
    if (!dealId) {
      setError('Vui lòng chọn Cơ hội (Deal) để gắn báo giá này.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let resolvedIssuerCompanyId = issuerCompanyId;
      if (issuerMode === 'new') {
        if (!newIssuerName.trim() || !newIssuerCode.trim()) {
          setError('Vui lòng nhập Mã + Tên công ty phát hành mới.');
          setBusy(false);
          return;
        }
        const created = await seedingQuoteRepository.createIssuerCompany({
          code: newIssuerCode.trim(),
          legalName: newIssuerName.trim(),
          address: selectedSheetData.meta?.issuer_address || undefined,
          email: selectedSheetData.meta?.issuer_email || undefined,
          phone: selectedSheetData.meta?.issuer_phone || undefined,
          website: selectedSheetData.meta?.issuer_website || undefined,
          logoUrl: selectedSheetData.logoUrl || undefined,
        });
        resolvedIssuerCompanyId = created.id;
      }
      const snapshot: QuoteExcelImportSnapshot = {
        fileUrl: parseResult.fileUrl,
        fileHash: parseResult.fileHash,
        fileName: parseResult.fileName,
        sheet: selectedSheetData.sheet,
        meta: selectedSheetData.meta as any,
        items: selectedSheetData.items,
        priceMode: selectedSheetData.priceMode,
        logoUrl: selectedSheetData.logoUrl,
        businessSheets: parseResult.businessSheets,
        fullSheets: parseResult.fullSheets,
        issuerCompanyId: resolvedIssuerCompanyId || undefined,
        dealId,
        contactId: contactId || undefined,
        technicalOwnerId: technicalOwnerId || undefined,
        quoteOwnerId: quoteOwnerId || undefined,
        // BUG THAT DA GAP: truoc day luu CA parseResult.warnings (gom warning
        // cua TAT CA sheet gui khach phat hien duoc trong file, ke ca cac
        // sheet phuong an/nhap nhap khac user KHONG chon) - lam so "canh bao"
        // hien tren quote hien sai/gay nham (vd lan tay ca warning cua
        // CG-EU-Aruba/Cisco du user chon DTC-EU). Chi luu warning CUA DUNG
        // sheet da chon + warning muc file (sheet=null, hien chua phat sinh
        // nhung giu de tuong thich).
        warnings: parseResult.warnings.filter(w => w.sheet === selectedSheetData.sheet || w.sheet === null),
        rawSnapshot: parseResult.rawSnapshot,
      };
      onImport(snapshot);
    } catch (e: any) {
      setError(e?.message || 'Không hoàn tất được import');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4">
      <div className="flex h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="size-4.5 text-[#c2185b]" />
            <h2 className="text-sm font-semibold text-slate-800">Import Báo Giá Excel</h2>
            <span className="text-xs text-slate-400">Bước {step}/4</span>
          </div>
          <button type="button" onClick={() => void handleCancel()} className="rounded-full p-1.5 hover:bg-slate-100">
            <X className="size-4 text-slate-500" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error ? (
            <div className="mb-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {step === 1 ? (
            <label className="flex h-56 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 text-slate-500 hover:border-[#c2185b] hover:text-[#c2185b]">
              {busy ? <Loader2 className="size-8 animate-spin" /> : <UploadCloud className="size-8" />}
              <span className="text-sm font-medium">{busy ? 'Đang đọc file...' : 'Chọn file Excel báo giá (.xlsx)'}</span>
              <span className="text-xs">Phải có sheet IN / TONG HOP / EU theo mẫu nội bộ</span>
              <input
                type="file"
                accept=".xlsx"
                className="hidden"
                disabled={busy}
                onChange={e => {
                  const file = e.target.files?.[0];
                  if (file) void handleFile(file);
                }}
              />
            </label>
          ) : null}

          {step === 2 && parseResult ? (
            <div className="space-y-3">
              {parseResult.duplicateOf ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    File này có vẻ đã được import trước đó (báo giá "{parseResult.duplicateOf.title || parseResult.duplicateOf.quoteId}").
                    Bạn vẫn có thể tiếp tục nếu đây là import hợp lệ (vd. phiên bản khác).
                  </span>
                </div>
              ) : null}
              <p className="text-xs text-slate-500">
                Tìm thấy {parseResult.customerSheets.length} sheet gửi khách. Chọn đúng bảng báo giá cuối cùng gửi khách hàng:
              </p>
              <div className="space-y-2">
                {parseResult.customerSheets.map(cs => {
                  const warnCount = parseResult.warnings.filter(w => w.sheet === cs.sheet).length;
                  return (
                    <label
                      key={cs.sheet}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 ${selectedSheet === cs.sheet ? 'border-[#c2185b] bg-rose-50/40' : 'border-slate-200'}`}
                    >
                      <input type="radio" className="mt-1" checked={selectedSheet === cs.sheet} onChange={() => setSelectedSheet(cs.sheet)} />
                      <div className="flex-1 text-xs">
                        <div className="font-semibold text-slate-800">{cs.sheet}</div>
                        <div className="text-slate-500">Khách hàng: {cs.meta?.customer_name || '—'}</div>
                        <div className="text-slate-500">Số báo giá: {cs.meta?.quote_number || '—'} · {cs.items.length} hạng mục</div>
                        {warnCount > 0 ? <div className="mt-1 text-amber-600">⚠ {warnCount} cảnh báo</div> : null}
                      </div>
                      {cs.logoUrl ? <img src={cs.logoUrl} alt="logo" className="size-10 rounded object-contain" /> : null}
                    </label>
                  );
                })}
              </div>
              {selectedSheetData ? (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-2 py-1.5 text-left">STT</th>
                        <th className="px-2 py-1.5 text-left">Mô tả</th>
                        <th className="px-2 py-1.5 text-right">SL</th>
                        <th className="px-2 py-1.5 text-right">Đơn giá</th>
                        <th className="px-2 py-1.5 text-right">Giá vốn</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedSheetData.items.map((it, idx) => (
                        <tr key={idx} className="border-t border-slate-100">
                          <td className="px-2 py-1 text-slate-500">{it.stt}</td>
                          <td className="px-2 py-1 text-slate-700">{it.description}</td>
                          <td className="px-2 py-1 text-right">{it.quantity}</td>
                          <td className="px-2 py-1 text-right">{it.unitPrice?.toLocaleString('vi-VN') ?? '—'}</td>
                          <td className="px-2 py-1 text-right">
                            {it.costPrice != null ? it.costPrice.toLocaleString('vi-VN') : <span className="text-amber-600">chưa rõ</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 3 && selectedSheetData ? (
            <div className="space-y-4 text-xs">
              <div>
                <div className="mb-1 font-medium text-slate-700">Cơ hội (Deal) *</div>
                <select data-testid="import-wizard-deal-select" className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" value={dealId} onChange={e => setDealId(e.target.value)}>
                  <option value="">— Chọn cơ hội —</option>
                  {deals.map(d => (
                    <option key={d.id} value={d.id}>{d.servicePackage || d.package || d.nextStep || d.stage || d.id}</option>
                  ))}
                </select>
              </div>
              <div>
                <div className="mb-1 font-medium text-slate-700">Người liên hệ</div>
                <select className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" value={contactId} onChange={e => setContactId(e.target.value)}>
                  <option value="">— Không chọn —</option>
                  {contacts.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <div className="mb-1 font-medium text-slate-700">Đơn vị phát hành</div>
                <div className="mb-2 flex gap-2">
                  <button type="button" className={`rounded-lg border px-2.5 py-1 ${issuerMode === 'existing' ? 'border-[#c2185b] bg-rose-50 text-[#c2185b]' : 'border-slate-200'}`} onClick={() => setIssuerMode('existing')}>Chọn có sẵn</button>
                  <button type="button" className={`rounded-lg border px-2.5 py-1 ${issuerMode === 'new' ? 'border-[#c2185b] bg-rose-50 text-[#c2185b]' : 'border-slate-200'}`} onClick={() => setIssuerMode('new')}>Tạo mới</button>
                </div>
                {issuerMode === 'existing' ? (
                  <select className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" value={issuerCompanyId} onChange={e => setIssuerCompanyId(e.target.value)}>
                    <option value="">— Chọn công ty phát hành —</option>
                    {issuerCompanies.map(c => (
                      <option key={c.id} value={c.id}>{c.brandName || c.legalName}</option>
                    ))}
                  </select>
                ) : (
                  <div className="space-y-2 rounded-lg border border-slate-200 p-2.5">
                    {selectedSheetData.logoUrl ? <img src={selectedSheetData.logoUrl} alt="logo trích từ Excel" className="h-10 object-contain" /> : null}
                    <input className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" placeholder="Mã công ty (vd. DTC)" value={newIssuerCode} onChange={e => setNewIssuerCode(e.target.value)} />
                    <input className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" placeholder="Tên công ty phát hành" value={newIssuerName} onChange={e => setNewIssuerName(e.target.value)} />
                    <div className="text-[11px] text-slate-400">
                      Địa chỉ/Email/SĐT/Website sẽ lấy tự động từ file Excel ({selectedSheetData.meta?.issuer_email || 'chưa có email'}).
                    </div>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="mb-1 font-medium text-slate-700">Presale</div>
                  <select className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" value={technicalOwnerId} onChange={e => setTechnicalOwnerId(e.target.value)}>
                    <option value="">— Chưa gán —</option>
                    {presaleUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
                <div>
                  <div className="mb-1 font-medium text-slate-700">Sale</div>
                  <select className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5" value={quoteOwnerId} onChange={e => setQuoteOwnerId(e.target.value)}>
                    <option value="">— Chưa gán —</option>
                    {saleUsers.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
              </div>
            </div>
          ) : null}

          {step === 4 ? (
            <div className="space-y-3 text-xs">
              <p className="text-slate-600">
                File Excel được coi là tài liệu giá đã hoàn chỉnh - hệ thống KHÔNG tự sửa số liệu, chỉ cảnh báo để bạn tự kiểm tra lại trước khi tạo báo giá:
              </p>
              {sheetWarnings.length === 0 ? (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-700">
                  <CheckCircle2 className="size-4" /> Không có cảnh báo nào.
                </div>
              ) : (
                <div className="max-h-64 space-y-1.5 overflow-y-auto">
                  {sheetWarnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-800">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                      <span>{w.message}</span>
                    </div>
                  ))}
                </div>
              )}
              <label className="flex items-center gap-2 pt-2">
                <input type="checkbox" checked={warningsAck} onChange={e => setWarningsAck(e.target.checked)} disabled={sheetWarnings.length === 0} />
                <span>Tôi đã xem và xác nhận các cảnh báo trên (nếu có).</span>
              </label>
            </div>
          ) : null}
        </div>

        <div className="flex items-center justify-between border-t px-5 py-3">
          <Button variant="outline" size="sm" onClick={() => (step > 1 ? setStep((step - 1) as any) : void handleCancel())}>
            {step > 1 ? 'Quay lại' : 'Huỷ'}
          </Button>
          {step < 4 ? (
            <Button
              size="sm"
              className="bg-[#c2185b] hover:bg-[#a91549]"
              disabled={busy || (step === 2 && !selectedSheet) || (step === 1 && !parseResult)}
              onClick={() => setStep((step + 1) as any)}
            >
              Tiếp tục
            </Button>
          ) : (
            <Button
              size="sm"
              className="bg-[#c2185b] hover:bg-[#a91549]"
              disabled={busy || (sheetWarnings.length > 0 && !warningsAck)}
              onClick={() => void finish()}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : 'Tạo báo giá từ Excel'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
