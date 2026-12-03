'use client';

import { useState } from 'react';
import type { QuoteExcelImportSnapshot } from '../types';
import '@/modules/crm/styles/quote-center.css';

function fmtMoney(v: number | null | undefined): string {
  return v == null ? '—' : v.toLocaleString('vi-VN');
}
function fmtPct(v: number | null | undefined): string {
  return v == null ? '—' : `${(v * 100).toFixed(2)}%`;
}

/** 3 tab noi bo IN / TONG HOP / EU (2026-12-03) - dung CHUNG giua
 * QuoteWorkspaceModal.tsx (modal tao/sua) va InternalQuoteWorkspacePage.tsx
 * (trang "Xem chi tiết" rieng, route /all-platform/quotes/[id] - noi nut
 * "Xem chi tiết" trong CustomerQuotesTab.tsx THAT SU mo toi, khac voi modal).
 * CHI render khi quote.data.excelImport ton tai. Trinh bay BANG NGHIEP VU
 * day du cot (gia von/ban, Rate, Markup, Margin...), KHONG dump cell tho.
 * KHONG bao gio duoc QuoteDocumentRenderer.tsx (public/PDF) doc. */
export function ExcelImportSnapshotCard({ snapshot }: { snapshot: QuoteExcelImportSnapshot }) {
  const [tab, setTab] = useState<'in' | 'tongHop' | 'eu'>('in');
  const business = snapshot.businessSheets;
  return (
    <div className="qc-workspace-card">
      <h3>Dữ liệu Excel gốc (nội bộ) — IN / TỔNG HỢP / EU</h3>
      <div className="qc-row-sub" style={{ marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>File: {snapshot.fileName}</span>
        {snapshot.fileUrl ? (
          <a
            href={snapshot.fileUrl}
            target="_blank"
            rel="noreferrer"
            className="qc-mini-btn"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            ⬇ Tải Excel gốc
          </a>
        ) : null}
        <span style={{ color: '#94a3b8' }}>Sheet đã chọn: {snapshot.sheet}</span>
      </div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {(['in', 'tongHop', 'eu'] as const).map(key => (
          <button
            key={key}
            type="button"
            className="qc-mini-btn"
            style={tab === key ? { background: '#c2185b', color: '#fff' } : undefined}
            onClick={() => setTab(key)}
          >
            {key === 'in' ? 'IN' : key === 'tongHop' ? 'TỔNG HỢP' : 'EU'}
          </button>
        ))}
      </div>
      {!business ? (
        <div className="qc-row-sub" style={{ color: '#94a3b8' }}>
          Báo giá này được import trước khi có bảng nghiệp vụ chi tiết - chỉ còn dữ liệu thô.
        </div>
      ) : tab === 'in' ? (
        <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          <table style={{ fontSize: 11, borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left' }}>
                {['STT', 'Solution', 'Vendor/Part', 'Mô tả', 'SL', 'Đơn giá VND', 'Thành tiền VND', 'Thuế VAT', 'Đơn giá sau thuế', 'Thành tiền sau thuế'].map(h => (
                  <th key={h} style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {business.in.map((row, idx) => (
                <tr key={idx} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '2px 6px' }}>{row.stt}</td>
                  <td style={{ padding: '2px 6px' }}>{row.solution}</td>
                  <td style={{ padding: '2px 6px' }}>{row.vendor} / {row.partNumber}</td>
                  <td style={{ padding: '2px 6px', maxWidth: 260 }}>{row.description}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{row.quantity}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.unitPrice)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.subtotalAmount)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.vatAmount)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.unitPriceAfterVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.totalAfterVat)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'tongHop' ? (
        <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          <table style={{ fontSize: 11, borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left' }}>
                {['STT', 'Solution', 'Mô tả', 'INPUT W/T VAT', 'INPUT INCLUDED VAT', 'ENDUSER W/T VAT', 'ENDUSER INCLUDED VAT', 'Rate', 'Income', 'Margin', '% so với dự toán'].map(h => (
                  <th key={h} style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {business.tongHop.map((row, idx) => (
                <tr key={idx} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '2px 6px', whiteSpace: 'pre-line' }}>{row.stt}</td>
                  <td style={{ padding: '2px 6px' }}>{row.solution}</td>
                  <td style={{ padding: '2px 6px', maxWidth: 260, whiteSpace: 'pre-line' }}>{row.description}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.inputWtVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.inputIncludedVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.enduserWtVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.enduserIncludedVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{row.rate != null ? row.rate.toFixed(4) : '—'}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.income)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtPct(row.margin)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtPct(row.pctVsEstimate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ maxHeight: 320, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          <table style={{ fontSize: 11, borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr style={{ background: '#f8fafc', textAlign: 'left' }}>
                {['STT', 'Part number', 'Mô tả', 'SL', 'Đơn giá VND', 'Thành tiền VND', 'VAT', 'Đơn giá sau thuế', 'Thành tiền sau thuế', 'Rate'].map(h => (
                  <th key={h} style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {business.eu.map((row, idx) => (
                <tr key={idx} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '2px 6px' }}>{row.stt}</td>
                  <td style={{ padding: '2px 6px' }}>{row.partNumber}</td>
                  <td style={{ padding: '2px 6px', maxWidth: 260 }}>{row.description}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{row.quantity}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.unitPrice)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.subtotalAmount)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.vatAmount)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.unitPriceAfterVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{fmtMoney(row.totalAfterVat)}</td>
                  <td style={{ padding: '2px 6px', textAlign: 'right' }}>{row.rate != null ? row.rate.toFixed(4) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {snapshot.warnings.length > 0 ? (
        <div className="qc-row-sub" style={{ marginTop: 6, color: '#b45309' }}>
          {snapshot.warnings.length} cảnh báo lúc import (xem lại nếu cần).
        </div>
      ) : null}
    </div>
  );
}
