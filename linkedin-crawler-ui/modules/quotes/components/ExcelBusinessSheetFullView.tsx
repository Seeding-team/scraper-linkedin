'use client';

import type { ExcelGenericGrid, ExcelGenericGridCell, QuoteExcelImportSnapshot } from '../types';

function fmtCell(cell: ExcelGenericGridCell): string {
  if (cell.value == null || cell.value === '') return '';
  if (cell.format === 'money' && typeof cell.value === 'number') {
    return `${cell.value.toLocaleString('vi-VN')} đ`;
  }
  if (cell.format === 'percent' && typeof cell.value === 'number') {
    return `${(cell.value * 100).toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`;
  }
  if (cell.format === 'date' && typeof cell.value === 'string') {
    const m = cell.value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return cell.value;
  }
  if (typeof cell.value === 'number') {
    return cell.value.toLocaleString('vi-VN');
  }
  return String(cell.value);
}

/** Nhom mau cot (nhe, xen ke) de de doc hang - cot DAU TIEN luon frozen nen
 * khong tinh vao dai nhom nay. KHONG co gi dam bao nhom = dung "khoi" that
 * cua Excel (merge header co the lech) - day chi la phan bien thi phu, uu
 * tien don gian/an toan hon la suy doan nhom sai. */
function bandClass(colOffset: number): string {
  return Math.floor(colOffset / 3) % 2 === 0 ? 'bg-white' : 'bg-slate-50/50';
}

function GridTable({ grid }: { grid: ExcelGenericGrid }) {
  if (grid.rows.length === 0) {
    return <div className="p-6 text-xs text-slate-400">Sheet này không có dữ liệu trong file Excel gốc.</div>;
  }
  return (
    <div className="overflow-auto max-h-[75vh]">
      {/* border-separate (KHONG border-collapse) vi Chromium tat position:sticky
       * tren <td> khi table dung border-collapse - can de sticky header/cot
       * dau hoat dong khi cuon ngang/doc. */}
      <table className="text-xs border-separate border-spacing-0" style={{ minWidth: '100%' }}>
        <tbody>
          {grid.rows.map((row, rIdx) => {
            // Theo doi offset cot THUC TE (tinh ca colSpan cua o truoc do) de
            // to mau nhom dung vi tri, vi cell bi che (merge) khong xuat
            // hien trong mang `row`.
            let colOffset = 0;
            return (
              <tr key={rIdx} className={rIdx === 0 ? 'sticky top-0 z-20' : undefined}>
                {row.map((cell, cIdx) => {
                  const myOffset = colOffset;
                  colOffset += cell.colSpan;
                  const isFirstCol = cIdx === 0;
                  const isHeaderRow = rIdx === 0;
                  const text = fmtCell(cell);
                  const classes = [
                    'py-1.5 px-2.5 border-b border-r border-slate-100 align-top whitespace-pre-line',
                    rIdx === 0 ? 'border-t' : '',
                    isFirstCol ? 'border-l' : '',
                    isHeaderRow ? 'bg-slate-100 font-bold text-slate-700 sticky top-0' : bandClass(myOffset),
                    isFirstCol ? 'sticky left-0 font-semibold text-slate-800' : '',
                    /* Goc tren-trai (header + cot dau) phai de len CA 2 truc nen z cao nhat,
                     * neu khong hai nhom cell sticky cung z se bi quyet dinh boi thu tu DOM
                     * (cell sau trong hang se de len cell dau khi cuon ngang). */
                    isFirstCol && isHeaderRow ? 'z-30' : isHeaderRow ? 'z-20' : isFirstCol ? 'z-10' : '',
                    isFirstCol && !isHeaderRow ? 'bg-white' : '',
                    cell.format === 'money' || cell.format === 'percent' || cell.format === 'number' ? 'text-right tabular-nums whitespace-nowrap' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <td key={cIdx} className={classes} rowSpan={cell.rowSpan} colSpan={cell.colSpan}>
                      {cell.hyperlink ? (
                        <a href={cell.hyperlink} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                          {text || cell.hyperlink}
                        </a>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Bang day du 1 trong 3 sheet IN/TONG HOP/EU, chiem 100% chieu rong vung noi
 * dung trang "Xem chi tiet" (/all-platform/quotes/[id]). Render GENERIC theo
 * `snapshot.fullSheets` (moi cell Excel, khong hardcode ten/so luong cot) -
 * KHAC voi `businessSheets` (van giu rieng, dung cho nghiep vu CRM nhu picker
 * chon gia von - xem QuoteWorkspaceModal.tsx). Neu quote cu chua co
 * `fullSheets` (import truoc khi co co che nay), hien thong bao + goi y khoi
 * phuc thay vi bao loi cung. */
export function ExcelBusinessSheetFullView({
  snapshot,
  tab,
  onRestoreFullSheets,
  restoring,
}: {
  snapshot: QuoteExcelImportSnapshot;
  tab: 'in' | 'tongHop' | 'eu';
  onRestoreFullSheets?: () => void;
  restoring?: boolean;
}) {
  const fullSheets = snapshot.fullSheets;
  if (!fullSheets) {
    return (
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-2xs text-xs text-slate-500 space-y-3">
        <p>
          Báo giá này được import trước khi có bảng đối chiếu đầy đủ 3 sheet Excel gốc — chỉ còn dữ liệu nghiệp vụ rút gọn.
        </p>
        {snapshot.fileUrl && onRestoreFullSheets ? (
          <button
            type="button"
            className="qc-mini-btn"
            onClick={onRestoreFullSheets}
            disabled={restoring}
          >
            {restoring ? 'Đang khôi phục...' : 'Khôi phục dữ liệu đầy đủ từ Excel gốc'}
          </button>
        ) : null}
      </div>
    );
  }

  const grid = tab === 'in' ? fullSheets.in : tab === 'tongHop' ? fullSheets.tongHop : fullSheets.eu;

  return (
    <div className="bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden">
      <GridTable grid={grid} />
    </div>
  );
}
