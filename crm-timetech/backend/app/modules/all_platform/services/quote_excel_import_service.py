"""Parse file Excel bao gia (lam theo mau noi bo: sheet IN / TONG HOP / EU +
1 hoac nhieu sheet "gui khach" dang <Issuer>-EU) thanh cau truc de prefill
QuoteWorkspaceModal (tinh nang Import Bao Gia Excel).

Khong hardcode toa do theo 1 file duy nhat - cac sheet gui khach (DTC-EU,
CG-EU...) co header o hang khac nhau, co cot khac nhau (vd CG-EU khong co
SKU, DTC-EU co). Dung marker KINH GUI/KHACH HANG de tim sheet gui khach +
dung STT (cot A sheet IN, dang so vd 201.0) lam ma tham chieu gia von khi
khong co SKU trung khop.
"""

from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any, Optional

import openpyxl

_CUSTOMER_SHEET_MARKER_RE = re.compile(r"KÍNH GỬI|KHÁCH HÀNG\s*:", re.IGNORECASE)
_SECTION_STT_RE = re.compile(r"^[IVXLC]+$", re.IGNORECASE)
# Ghi chu/dieu khoan cuoi bang (vd "2) Thoi gian giao hang...") dung so + ")"
# lam STT gia, KHAC voi STT hang that luon dang "1.0"/"2.0" (float) - khong
# loc duoc bang _SECTION_STT_RE (chi bat so La Ma).
_NOTE_ROW_STT_RE = re.compile(r"^\d+\)$")
_TOTAL_ROW_LABEL_RE = re.compile(
    r"TỔNG|TONG CONG|TOTAL|THUẾ GTGT|VAT\s*\(|CHƯA BAO GỒM|THANH TOÁN", re.IGNORECASE
)


def _cell(ws, row: int, col: int):
    return ws.cell(row=row, column=col).value


def _norm(v: Any) -> str:
    if v is None:
        return ""
    return str(v).strip()


def _to_number(v: Any) -> Optional[float]:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace(",", "").strip()
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _stt_key(v: Any) -> Optional[str]:
    """Chuan hoa STT lam key join ('201.0'/'201'/201 -> '201')."""
    n = _to_number(v)
    if n is None:
        return None
    return str(int(n)) if float(n).is_integer() else str(n)


@dataclass
class ParsedItem:
    stt: Optional[str] = None
    sku: Optional[str] = None
    description: str = ""
    unit: Optional[str] = None
    quantity: float = 1
    unit_price: Optional[float] = None
    vat_rate: Optional[float] = None
    subtotal: Optional[float] = None
    total: Optional[float] = None
    cost_price: Optional[float] = None
    cost_match_method: Optional[str] = None
    warnings: list[str] = field(default_factory=list)


@dataclass
class ParseWarning:
    sheet: str
    row: Optional[int]
    message: str
    level: str = "warning"


class QuoteExcelImportError(Exception):
    pass


_REQUIRED_SHEETS = ("IN", "TONG HOP", "EU")


def _find_customer_sheets(wb) -> list[str]:
    found = []
    skip = {"in", "tong hop", "eu", "rule", "bom"}
    for name in wb.sheetnames:
        key = name.strip().lower()
        if key in skip or key.startswith("copy of") or "bom" == key:
            continue
        ws = wb[name]
        max_scan_row = min(ws.max_row or 0, 15)
        for r in range(1, max_scan_row + 1):
            for c in range(1, min(ws.max_column or 0, 10) + 1):
                v = _cell(ws, r, c)
                if v and _CUSTOMER_SHEET_MARKER_RE.search(str(v)):
                    found.append(name)
                    break
            else:
                continue
            break
    return found


def _build_in_sheet_index(ws) -> dict[str, dict]:
    """Index sheet IN theo STT (cot A) -> {sku, unit_price, description}.
    Bo qua dong section (STT la so La Ma: I/II/III...) va dong rong."""
    header_row = 1
    headers = [_norm(_cell(ws, header_row, c)) for c in range(1, (ws.max_column or 1) + 1)]

    def _col_idx(*names: str) -> Optional[int]:
        for i, h in enumerate(headers, start=1):
            low = h.lower()
            if any(n.lower() in low for n in names):
                return i
        return None

    col_stt = 1
    col_sku = _col_idx("Vendor_ID") and None or None
    # cot "Part number" bi tach lam 2 dong header (merged) -> tim rieng
    col_part = None
    for i in range(1, len(headers) + 1):
        h1 = _norm(_cell(ws, 1, i))
        h2 = _norm(_cell(ws, 2, i)) if ws.max_row >= 2 else ""
        if "part" in h1.lower() or "part" in h2.lower():
            col_part = i
            break
    col_unit_price = _col_idx("Đơn giá VND")
    col_qty = _col_idx("SL")

    index: dict[str, dict] = {}
    start_row = 3 if col_part else 2
    for r in range(start_row, (ws.max_row or 0) + 1):
        stt_raw = _cell(ws, r, col_stt)
        stt_key = _stt_key(stt_raw)
        if not stt_key:
            continue
        sku = _norm(_cell(ws, r, col_part)) if col_part else None
        index[stt_key] = {
            "sku": sku or None,
            "unit_price": _to_number(_cell(ws, r, col_unit_price)) if col_unit_price else None,
            "quantity": _to_number(_cell(ws, r, col_qty)) if col_qty else None,
        }
    return index


def _detect_header_row(ws, max_scan: int = 25) -> Optional[int]:
    best_row, best_score = None, 0
    for r in range(1, min(ws.max_row or 0, max_scan) + 1):
        score = 0
        for c in range(1, min(ws.max_column or 0, 20) + 1):
            v = _norm(_cell(ws, r, c)).lower()
            if v in ("stt",):
                score += 3
            if "đơn giá" in v or "don gia" in v:
                score += 2
            if "thành tiền" in v or "thanh tien" in v:
                score += 2
            if "số lượng" in v or "sl" == v:
                score += 1
            if "hạng mục" in v or "chi tiết" in v or "mô tả" in v:
                score += 1
        if score > best_score:
            best_score, best_row = score, r
    return best_row if best_score >= 3 else None


def _col_map_for_customer_sheet(ws, header_row: int) -> tuple[dict[str, int], dict[str, str]]:
    cols: dict[str, int] = {}
    headers: dict[str, str] = {}
    max_c = min(ws.max_column or 0, 25)
    for c in range(1, max_c + 1):
        h = _norm(_cell(ws, header_row, c)).lower()
        h2 = _norm(_cell(ws, header_row + 1, c)).lower() if ws.max_row >= header_row + 1 else ""
        combo = f"{h} {h2}".strip()
        if "stt" in h and "stt" not in cols:
            cols["stt"] = c
        elif "sku" in combo and "sku" not in cols:
            cols["sku"] = c
        elif ("hạng mục" in combo or "chi tiết thiết bị" in combo or "mô tả" in combo) and "description" not in cols:
            cols["description"] = c
        elif ("đơn vị" in combo or "đvt" in combo) and "unit" not in cols:
            cols["unit"] = c
        elif ("số lượng" in combo) and "quantity" not in cols:
            cols["quantity"] = c
        elif "đơn giá" in combo and "unit_price" not in cols:
            cols["unit_price"] = c
            headers["unit_price"] = combo
        elif ("thành tiền trước vat" in combo or ("thành tiền" in combo and "vat" not in combo and "subtotal" not in cols)):
            cols["subtotal"] = c
            headers["subtotal"] = combo
        elif "vat" in combo and "thuế" in combo and "vat_amount" not in cols:
            cols["vat_amount"] = c
        elif ("thanh toán" in combo or "sau thuế" in combo) and "total" not in cols:
            cols["total"] = c
            headers["total"] = combo
        elif "bảo hành" in combo and "warranty" not in cols:
            cols["warranty"] = c
    return cols, headers


def _detect_price_mode(headers: dict[str, str]) -> str:
    """Khong hardcode 'exclusive' - doc dung tieu de cot da khop lam unit_price:
    neu cot 'Don gia' duy nhat trong sheet la 'Don gia sau thue'/'...sau VAT' thi
    gia tri do la gia DA GOM VAT (inclusive); con neu sheet co cot rieng
    'Thanh tien truoc VAT' lam subtotal thi unit_price dang la gia CHUA GOM VAT
    (exclusive, truong hop ca 2 file mau thuc te dang dung)."""
    unit_price_header = headers.get("unit_price", "")
    subtotal_header = headers.get("subtotal", "")
    if "sau thuế" in unit_price_header or "sau vat" in unit_price_header:
        return "inclusive"
    if "trước vat" in subtotal_header or "chưa" in subtotal_header:
        return "exclusive"
    # Khong co dau hieu ro rang tu tieu de cot - mac dinh exclusive (hanh vi
    # hien tai cua ca 2 file mau), nhung day KHONG phai gia dinh cung: duoc
    # suy ra tu cau truc cot thuc te cua tung sheet, se doi theo file khac.
    return "exclusive"


def _find_trailing_ref_col(ws, header_row: int, cols: dict[str, int]) -> Optional[int]:
    """Cot tham chieu STT sheet IN o cuoi bang (quan sat thuc te: cac so
    nhu 201.0 lap lai 2 lan o cuoi dong, dung lam key doi chieu gia von khi
    khong co SKU trung khop).

    BUG THAT DA GAP (file Asia Dragon/DTC-EU): gia dinh cung "data_row =
    header_row + 3" - dung voi file co 1 dong sub-header truoc hang that, SAI
    voi file co dong Section (I/II/III...) ngay sau header (vd DTC-EU: header
    row 11, data that bat dau row 14 nhung header_row+3=14 lai TRUNG dung voi
    dong Section "I" - khong co so o cuoi dong nen khong tim duoc candidate
    nao, ref_col=None, lam ca sheet mat kha nang doi chieu gia von qua STT).
    Gio quet NHIEU dong (bo qua dong Section/rong) de tim dong hang that dau
    tien roi moi do cot trailing numeric tai dong do."""
    used = set(cols.values())
    col_stt = cols.get("stt")
    max_scan_row = min((header_row or 0) + 20, ws.max_row or 0)
    for data_row in range(header_row + 1, max_scan_row + 1):
        stt_str = _norm(_cell(ws, data_row, col_stt)) if col_stt else ""
        if _SECTION_STT_RE.match(stt_str) or not stt_str:
            continue
        candidates = []
        for c in range((max(cols.values()) if cols else 0) + 1, min(ws.max_column or 0, 30) + 1):
            if c in used:
                continue
            v = _cell(ws, data_row, c)
            if _to_number(v) is not None:
                candidates.append(c)
        if candidates:
            return candidates[0]
    return None


def _extract_customer_sheet(ws, in_index: dict[str, dict]) -> dict:
    warnings: list[ParseWarning] = []
    header_row = _detect_header_row(ws)
    if header_row is None:
        warnings.append(ParseWarning(sheet=ws.title, row=None, message="Khong xac dinh duoc hang header bang gia - bo qua sheet nay"))
        return {"sheet": ws.title, "items": [], "warnings": warnings, "meta": {}}

    cols, col_headers = _col_map_for_customer_sheet(ws, header_row)
    ref_col = _find_trailing_ref_col(ws, header_row, cols)
    price_mode = _detect_price_mode(col_headers)

    meta: dict[str, Any] = {}
    header_scan_limit = header_row
    kinh_gui_row = None
    for r in range(1, header_scan_limit + 1):
        for c in range(1, min(ws.max_column or 0, 12) + 1):
            v = _norm(_cell(ws, r, c))
            if v and _CUSTOMER_SHEET_MARKER_RE.search(v):
                kinh_gui_row = r
                break
        if kinh_gui_row:
            break
    kinh_gui_row = kinh_gui_row or 1

    for r in range(1, header_scan_limit + 1):
        is_issuer_block = r < kinh_gui_row
        addr_key = "issuer_address" if is_issuer_block else "customer_address"
        name_key = "issuer_name" if is_issuer_block else "customer_name"
        for c in range(1, min(ws.max_column or 0, 12) + 1):
            v = _norm(_cell(ws, r, c))
            if not v:
                continue
            low = v.lower()
            if "kính gửi" in low or "khách hàng:" in low:
                meta["customer_name"] = re.sub(r"(?i)kính gửi:?|khách hàng:?", "", v).strip()
            elif low.startswith("địa chỉ") and addr_key not in meta:
                meta[addr_key] = re.sub(r"(?i)địa chỉ:?", "", v).strip()
            elif "email" in low and "issuer_email" not in meta:
                m = re.search(r"email\s*:?\s*([^\s|]+@[^\s|]+)", v, re.IGNORECASE)
                if m:
                    meta["issuer_email"] = m.group(1)
            elif "website" in low and "issuer_website" not in meta:
                m = re.search(r"website\s*:?\s*([^\s|]+)", v, re.IGNORECASE)
                if m:
                    meta["issuer_website"] = m.group(1)
            elif re.search(r"\b(sđt|tel|phone)\b", low) and "issuer_phone" not in meta and is_issuer_block:
                m = re.search(r"[\d][\d .+()-]{6,}", v)
                if m:
                    meta["issuer_phone"] = m.group(0).strip()
            elif "số:" in low and "quote_number" not in meta:
                m = re.search(r"số\s*:?\s*([^\s|]+)", v, re.IGNORECASE)
                if m:
                    meta["quote_number"] = m.group(1)
            elif low.startswith("ngày") and "quote_date" not in meta:
                m = re.search(r"\d{1,4}[/-]\d{1,2}[/-]\d{1,4}", v)
                if m:
                    meta["quote_date"] = m.group(0)
            elif is_issuer_block and name_key not in meta and re.search(r"công ty|cty\b", low):
                meta[name_key] = v

    items: list[dict] = []
    data_row_start = header_row + 1
    r = data_row_start
    blank_streak = 0
    while r <= (ws.max_row or 0) and blank_streak < 4:
        stt_val = _cell(ws, r, cols.get("stt", 1)) if cols.get("stt") else None
        desc_val = _norm(_cell(ws, r, cols.get("description"))) if cols.get("description") else ""
        if not stt_val and not desc_val:
            blank_streak += 1
            r += 1
            continue
        blank_streak = 0
        stt_str = _norm(stt_val)
        if _SECTION_STT_RE.match(stt_str) or _NOTE_ROW_STT_RE.match(stt_str):
            r += 1
            continue
        # Dong Tong/VAT/Thanh toan cuoi bang KHONG co STT so that va KHONG co
        # SL/don gia (chi co 1 so tien o cot tong) - chi loai dua tren tu khoa
        # mo ta se an nham hang that co chu "tong" trong ten san pham (vd
        # "tong cong suat PoE 240W" - da gap that, STT=2.0 ECS1528P bi mat).
        qty_cell_val = _cell(ws, r, cols.get("quantity")) if cols.get("quantity") else None
        unit_price_cell_val = _cell(ws, r, cols.get("unit_price")) if cols.get("unit_price") else None
        if (
            _TOTAL_ROW_LABEL_RE.search(desc_val)
            and _stt_key(stt_val) is None
            and _to_number(qty_cell_val) is None
            and _to_number(unit_price_cell_val) is None
        ):
            r += 1
            continue
        if not desc_val:
            r += 1
            continue

        stt_key = _stt_key(stt_val)
        sku = _norm(_cell(ws, r, cols.get("sku"))) if cols.get("sku") else None
        ref_val = _stt_key(_cell(ws, r, ref_col)) if ref_col else None

        item_warnings: list[str] = []
        cost_price = None
        cost_match_method = None
        in_row = None
        # BUG THAT DA GAP (file Asia Dragon/DTC-EU, dong "Day nhay quang"):
        # cot SKU cua sheet gui khach co the TRUNG NGAU NHIEN voi Part number
        # cua 1 dong KHAC trong sheet IN (vd SKU dong cap quang ghi nham
        # "RMT-SFP10G-SR" - dung la Part cua dong Transceiver, khong phai cua
        # chinh no) - uu tien SKU truoc se gan SAI gia von. ref_val (cot tham
        # chieu STT cuoi bang, neu co) la vi tri 1-1 CHINH XAC voi dong nay
        # trong sheet IN nen dang tin cay hon - thu ref_val TRUOC, SKU la
        # phuong an du phong khi sheet khong co cot tham chieu nay.
        if ref_val and ref_val in in_index:
            in_row = in_index[ref_val]
            cost_match_method = "stt_ref"
        if in_row is None and sku:
            for k, v in in_index.items():
                if v.get("sku") and v["sku"].strip().lower() == sku.strip().lower():
                    in_row = v
                    cost_match_method = "sku"
                    break
        if in_row is None and stt_key and stt_key in in_index:
            in_row = in_index[stt_key]
            cost_match_method = "stt_self"
        if in_row is not None:
            cost_price = in_row.get("unit_price")
        else:
            item_warnings.append("Khong tim duoc gia von doi chieu tu sheet IN (khong khop SKU/STT)")

        unit_price = _to_number(_cell(ws, r, cols.get("unit_price"))) if cols.get("unit_price") else None
        quantity = _to_number(_cell(ws, r, cols.get("quantity"))) if cols.get("quantity") else 1
        subtotal = _to_number(_cell(ws, r, cols.get("subtotal"))) if cols.get("subtotal") else None
        vat_amount = _to_number(_cell(ws, r, cols.get("vat_amount"))) if cols.get("vat_amount") else None
        total = _to_number(_cell(ws, r, cols.get("total"))) if cols.get("total") else None

        vat_rate = None
        if subtotal and vat_amount is not None and subtotal != 0:
            vat_rate = round(vat_amount / subtotal, 4)

        if unit_price and quantity and subtotal is not None:
            expected = round(unit_price * quantity, 0)
            if abs(expected - round(subtotal, 0)) > max(1, abs(subtotal) * 0.01):
                item_warnings.append(
                    f"So lech: Don gia x SL = {expected:,.0f} nhung Thanh tien ghi {subtotal:,.0f}"
                )

        items.append(
            {
                "stt": stt_str or None,
                "sku": sku or None,
                "description": desc_val,
                "unit": _norm(_cell(ws, r, cols.get("unit"))) if cols.get("unit") else None,
                "warrantyScope": _norm(_cell(ws, r, cols.get("warranty"))) if cols.get("warranty") else None,
                "quantity": quantity or 1,
                "unitPrice": unit_price,
                "vatRate": (vat_rate * 100) if vat_rate is not None else None,
                "subtotalAmount": subtotal,
                "vatAmount": vat_amount,
                "totalAmount": total,
                "costPrice": cost_price,
                "costMatchMethod": cost_match_method,
                "warnings": item_warnings,
            }
        )
        r += 1

    return {
        "sheet": ws.title,
        "items": items,
        "warnings": warnings,
        "meta": meta,
        "header_row": header_row,
        "price_mode": price_mode,
    }


def _extract_logo(file_bytes: bytes, sheet_name: str) -> Optional[dict]:
    """Logo cong ty phat hanh nhung trong sheet gui khach - doc truc tiep
    tu zip (xlsx la file zip) thay vi dua vao ws._images (API private, hay
    loi tren file thuc te)."""
    try:
        with zipfile.ZipFile(io.BytesIO(file_bytes)) as z:
            names = z.namelist()
            sheet_index = None
            wb_xml = z.read("xl/workbook.xml").decode("utf-8", errors="ignore")
            sheet_ids = re.findall(r'<sheet[^>]*name="([^"]+)"[^>]*sheetId="(\d+)"[^>]*r:id="(rId\d+)"', wb_xml)
            rels_xml = z.read("xl/_rels/workbook.xml.rels").decode("utf-8", errors="ignore")
            rid_to_target = dict(re.findall(r'<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]+)"', rels_xml))
            target_sheet_file = None
            for name, _sid, rid in sheet_ids:
                if name == sheet_name:
                    target = rid_to_target.get(rid)
                    if target:
                        target_sheet_file = target.replace("..", "xl").lstrip("/")
                    break
            if not target_sheet_file:
                return None
            sheet_base = target_sheet_file.split("/")[-1]
            sheet_rels_path = f"xl/worksheets/_rels/{sheet_base}.rels"
            if sheet_rels_path not in names:
                return None
            sheet_rels_xml = z.read(sheet_rels_path).decode("utf-8", errors="ignore")
            drawing_rids = re.findall(r'Type="[^"]*drawing"[^>]*Target="([^"]+)"', sheet_rels_xml)
            if not drawing_rids:
                return None
            drawing_path = drawing_rids[0].replace("..", "xl").lstrip("/")
            drawing_base = drawing_path.split("/")[-1]
            drawing_rels_path = f"xl/drawings/_rels/{drawing_base}.rels"
            if drawing_rels_path not in names:
                return None
            drawing_rels_xml = z.read(drawing_rels_path).decode("utf-8", errors="ignore")
            image_targets = re.findall(r'Type="[^"]*image"[^>]*Target="([^"]+)"', drawing_rels_xml)
            if not image_targets:
                return None
            image_path = image_targets[0].replace("..", "xl").lstrip("/")
            if image_path not in names:
                return None
            data = z.read(image_path)
            ext = image_path.rsplit(".", 1)[-1].lower()
            mime = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "emf": "image/x-emf"}.get(ext, "application/octet-stream")
            return {"bytes": data, "mime": mime, "filename": image_path.split("/")[-1]}
    except Exception:
        return None


def _find_header_cols(ws, header_row: int, wanted: dict[str, tuple[str, ...]], max_col: int = 20) -> dict[str, int]:
    """Map ten cot nghiep vu -> so cot, khop theo tung cum tu header (sheet
    IN/TONG HOP/EU co ten co dinh theo mau noi bo nen khop header that o day
    la an toan, KHAC voi sheet gui khach bien thien phai dung heuristic rieng)."""
    cols: dict[str, int] = {}
    for c in range(1, min(ws.max_column or 0, max_col) + 1):
        h = _norm(_cell(ws, header_row, c)).lower()
        if not h:
            continue
        for key, needles in wanted.items():
            if key in cols:
                continue
            if any(n in h for n in needles):
                cols[key] = c
                break
    return cols


def _business_rows_in(ws) -> list[dict]:
    cols = _find_header_cols(
        ws,
        1,
        {
            "stt": ("stt",),
            "solution": ("solution",),
            "vendor": ("vendor_id",),
            "part": ("part",),
            "description": ("description items",),
            "quantity": ("sl",),
            "unit_price": ("đơn giá vnd",),
            "subtotal": ("thành tiền vnd",),
            "vat_amount": ("thuế vat",),
            "unit_price_after_vat": ("đơn giá sau thuế",),
            "total_after_vat": ("thành tiền sau thuế",),
        },
    )
    rows = []
    for r in range(2, (ws.max_row or 0) + 1):
        stt_raw = _cell(ws, r, cols.get("stt", 1))
        desc = _norm(_cell(ws, r, cols.get("description"))) if cols.get("description") else ""
        if not stt_raw and not desc:
            continue
        stt_str = _norm(stt_raw)
        if _SECTION_STT_RE.match(stt_str):
            continue
        rows.append(
            {
                "stt": stt_str or None,
                "solution": _norm(_cell(ws, r, cols.get("solution"))) if cols.get("solution") else None,
                "vendor": _norm(_cell(ws, r, cols.get("vendor"))) if cols.get("vendor") else None,
                "partNumber": _norm(_cell(ws, r, cols.get("part"))) if cols.get("part") else None,
                "description": desc,
                "quantity": _to_number(_cell(ws, r, cols.get("quantity"))) if cols.get("quantity") else None,
                "unitPrice": _to_number(_cell(ws, r, cols.get("unit_price"))) if cols.get("unit_price") else None,
                "subtotalAmount": _to_number(_cell(ws, r, cols.get("subtotal"))) if cols.get("subtotal") else None,
                "vatAmount": _to_number(_cell(ws, r, cols.get("vat_amount"))) if cols.get("vat_amount") else None,
                "unitPriceAfterVat": _to_number(_cell(ws, r, cols.get("unit_price_after_vat"))) if cols.get("unit_price_after_vat") else None,
                "totalAfterVat": _to_number(_cell(ws, r, cols.get("total_after_vat"))) if cols.get("total_after_vat") else None,
            }
        )
    return rows


def _business_rows_tong_hop(ws) -> list[dict]:
    header_row = None
    for r in range(1, min(ws.max_row or 0, 20) + 1):
        v = _norm(_cell(ws, r, 1)).lower()
        if v == "stt":
            header_row = r
            break
    if header_row is None:
        return []
    cols = _find_header_cols(
        ws,
        header_row,
        {
            "stt": ("stt",),
            "solution": ("solution",),
            "description": ("description items",),
            "input_wt_vat": ("input w/t vat",),
            "input_included_vat": ("input included vat",),
            "enduser_wt_vat": ("enduser w/t vat",),
            "enduser_included_vat": ("enduser included vat",),
            "rate": ("rate",),
            "income": ("income",),
            "margin": ("margin",),
            "pct_vs_estimate": ("% giảm so với dự toán",),
        },
        max_col=18,
    )
    rows = []
    for r in range(header_row + 1, (ws.max_row or 0) + 1):
        stt_raw = _cell(ws, r, cols.get("stt", 1))
        desc = _norm(_cell(ws, r, cols.get("description"))) if cols.get("description") else ""
        if not stt_raw and not desc:
            continue
        stt_str = _norm(stt_raw)
        if _SECTION_STT_RE.match(stt_str):
            continue
        rows.append(
            {
                "stt": stt_str or None,
                "solution": _norm(_cell(ws, r, cols.get("solution"))) if cols.get("solution") else None,
                "description": desc,
                "inputWtVat": _to_number(_cell(ws, r, cols.get("input_wt_vat"))) if cols.get("input_wt_vat") else None,
                "inputIncludedVat": _to_number(_cell(ws, r, cols.get("input_included_vat"))) if cols.get("input_included_vat") else None,
                "enduserWtVat": _to_number(_cell(ws, r, cols.get("enduser_wt_vat"))) if cols.get("enduser_wt_vat") else None,
                "enduserIncludedVat": _to_number(_cell(ws, r, cols.get("enduser_included_vat"))) if cols.get("enduser_included_vat") else None,
                "rate": _to_number(_cell(ws, r, cols.get("rate"))) if cols.get("rate") else None,
                "income": _to_number(_cell(ws, r, cols.get("income"))) if cols.get("income") else None,
                "margin": _to_number(_cell(ws, r, cols.get("margin"))) if cols.get("margin") else None,
                "pctVsEstimate": _to_number(_cell(ws, r, cols.get("pct_vs_estimate"))) if cols.get("pct_vs_estimate") else None,
            }
        )
    return rows


def _business_rows_eu(ws) -> list[dict]:
    cols = _find_header_cols(
        ws,
        1,
        {
            "stt": ("stt",),
            "part": ("part",),
            "description": ("description items", "mô tả gửi eu"),
            "quantity": ("sl",),
            "unit_price": ("đơn giá vnd",),
            "subtotal": ("thành tiền vnd",),
            "vat_amount": ("thuế vat",),
            "unit_price_after_vat": ("đơn giá sau thuế",),
            "total_after_vat": ("thành tiền sau thuế",),
            "rate": ("rate",),
        },
    )
    rows = []
    for r in range(2, (ws.max_row or 0) + 1):
        stt_raw = _cell(ws, r, cols.get("stt", 1))
        desc = _norm(_cell(ws, r, cols.get("description"))) if cols.get("description") else ""
        if not stt_raw and not desc:
            continue
        stt_str = _norm(stt_raw)
        if _SECTION_STT_RE.match(stt_str):
            continue
        rows.append(
            {
                "stt": stt_str or None,
                "partNumber": _norm(_cell(ws, r, cols.get("part"))) if cols.get("part") else None,
                "description": desc,
                "quantity": _to_number(_cell(ws, r, cols.get("quantity"))) if cols.get("quantity") else None,
                "unitPrice": _to_number(_cell(ws, r, cols.get("unit_price"))) if cols.get("unit_price") else None,
                "subtotalAmount": _to_number(_cell(ws, r, cols.get("subtotal"))) if cols.get("subtotal") else None,
                "vatAmount": _to_number(_cell(ws, r, cols.get("vat_amount"))) if cols.get("vat_amount") else None,
                "unitPriceAfterVat": _to_number(_cell(ws, r, cols.get("unit_price_after_vat"))) if cols.get("unit_price_after_vat") else None,
                "totalAfterVat": _to_number(_cell(ws, r, cols.get("total_after_vat"))) if cols.get("total_after_vat") else None,
                "rate": _to_number(_cell(ws, r, cols.get("rate"))) if cols.get("rate") else None,
            }
        )
    return rows


def _cell_format_hint(number_format: Optional[str], value: Any) -> str:
    """Suy ra loai hien thi TU number_format cua Excel (KHONG hardcode theo
    ten cot) - de FE tu quyet dinh cach format (tien/%/ngay) ma khong can
    biet truoc ten cot nao la gi. Day la co che GENERIC, khac han
    _business_rows_in/_tong_hop/_eu() (hardcode danh sach field) - dung cho
    hien thi DAY DU 3 sheet IN/TONG HOP/EU theo yeu cau doi chieu Excel goc,
    KHONG dung de mapping vao bao gia CRM (van la _extract_customer_sheet)."""
    nf = (number_format or "").lower()
    if "%" in nf:
        return "percent"
    if nf not in ("general", "") and any(tok in nf for tok in ("yy", "mm", "dd", "hh")) and "0.0" not in nf:
        return "date"
    if any(tok in nf for tok in ("#,##0", "# ##0", "$", "đ")):
        return "money"
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return "number"
    return "text"


def _generic_grid(ws) -> dict:
    """Dump TOAN BO sheet thanh grid generic (moi cell: value/format/merge),
    KHONG loc/bo cot hay dong nao (tru dong/cot RONG HOAN TOAN cuoi sheet) -
    giu nguyen thu tu, ten cot, nhom cot (qua rowSpan/colSpan cua o merge),
    dong Total Project/Total Solution, khoi KPI dau sheet TONG HOP... File
    them cot moi lan sau se TU DONG hien ra vi khong co danh sach field cung
    nao ca - chi doc thang tu vi tri thuc te trong sheet."""
    max_row = ws.max_row or 0
    max_col = ws.max_column or 0

    last_row = 0
    for r in range(1, max_row + 1):
        if any(_cell(ws, r, c) is not None for c in range(1, max_col + 1)):
            last_row = r
    last_col = 0
    for c in range(1, max_col + 1):
        if any(_cell(ws, r, c) is not None for r in range(1, max_row + 1)):
            last_col = c

    if last_row == 0 or last_col == 0:
        return {"rows": [], "columnCount": 0}

    merge_span: dict[tuple[int, int], tuple[int, int]] = {}
    covered: set[tuple[int, int]] = set()
    for rng in ws.merged_cells.ranges:
        r0, c0, r1, c1 = rng.min_row, rng.min_col, rng.max_row, rng.max_col
        merge_span[(r0, c0)] = (r1 - r0 + 1, c1 - c0 + 1)
        for rr in range(r0, r1 + 1):
            for cc in range(c0, c1 + 1):
                if (rr, cc) != (r0, c0):
                    covered.add((rr, cc))

    rows_out: list[list[dict]] = []
    for r in range(1, last_row + 1):
        cells_out: list[dict] = []
        for c in range(1, last_col + 1):
            if (r, c) in covered:
                continue
            cell = ws.cell(row=r, column=c)
            value = cell.value
            row_span, col_span = merge_span.get((r, c), (1, 1))
            hyperlink = None
            try:
                if cell.hyperlink and cell.hyperlink.target:
                    hyperlink = cell.hyperlink.target
            except Exception:
                hyperlink = None
            cells_out.append(
                {
                    "value": None if value is None else (value if isinstance(value, (int, float)) else str(value)),
                    "format": _cell_format_hint(cell.number_format, value),
                    "rowSpan": row_span,
                    "colSpan": col_span,
                    "hyperlink": hyperlink,
                }
            )
        rows_out.append(cells_out)
    return {"rows": rows_out, "columnCount": last_col}


def reparse_full_sheets(file_bytes: bytes) -> dict:
    """Doc lai file Excel GOC de lay rieng fullSheets (sheet IN/TONG HOP/EU
    dang generic grid) - dung cho co che "khoi phuc du lieu 3 sheet cho bao
    gia cu" (quote da co excelImport.fileUrl nhung thieu/cu fullSheets).
    KHONG dong cham items/gia/stage/version cua quote - chi tra ve du lieu
    hien thi de ghi DE DUY NHAT truong data.excelImport.fullSheets."""
    wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
    missing = [s for s in _REQUIRED_SHEETS if s not in wb.sheetnames]
    if missing:
        raise QuoteExcelImportError(f"File thieu sheet bat buoc: {', '.join(missing)}")
    return {
        "in": _generic_grid(wb["IN"]),
        "tongHop": _generic_grid(wb["TONG HOP"]),
        "eu": _generic_grid(wb["EU"]),
    }


def parse_quote_excel(file_bytes: bytes, filename: str) -> dict:
    try:
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
    except Exception as e:
        raise QuoteExcelImportError(f"Khong doc duoc file Excel: {e}")

    missing = [s for s in _REQUIRED_SHEETS if s not in wb.sheetnames]
    if missing:
        raise QuoteExcelImportError(
            f"File thieu sheet bat buoc: {', '.join(missing)} (file phai co sheet IN / TONG HOP / EU theo mau noi bo)"
        )

    in_index = _build_in_sheet_index(wb["IN"])

    customer_sheet_names = _find_customer_sheets(wb)
    if not customer_sheet_names:
        raise QuoteExcelImportError(
            "Khong tim duoc sheet gui khach (can co dong 'KÍNH GỬI'/'Khách hàng:' trong 15 dong dau sheet)"
        )

    customer_sheets = []
    all_warnings: list[dict] = []
    for name in customer_sheet_names:
        result = _extract_customer_sheet(wb[name], in_index)
        logo = _extract_logo(file_bytes, name)
        customer_sheets.append(
            {
                "sheet": result["sheet"],
                "meta": result["meta"],
                "items": result["items"],
                "priceMode": result["price_mode"],
                "hasLogo": logo is not None,
                "_logo": logo,
            }
        )
        for w in result["warnings"]:
            all_warnings.append({"sheet": w.sheet, "row": w.row, "message": w.message, "level": w.level})
        for it in result["items"]:
            for w in it["warnings"]:
                all_warnings.append({"sheet": name, "row": None, "message": f"[{it.get('description','')[:40]}] {w}", "level": "warning"})

    def _dump_sheet(name: str) -> dict:
        ws = wb[name]
        rows = []
        for r in range(1, (ws.max_row or 0) + 1):
            vals = [_cell(ws, r, c) for c in range(1, (ws.max_column or 0) + 1)]
            if any(v is not None for v in vals):
                rows.append([None if v is None else (str(v) if not isinstance(v, (int, float)) else v) for v in vals])
        return {"sheet": name, "rows": rows}

    return {
        "filename": filename,
        "customerSheets": customer_sheets,
        "businessSheets": {
            "in": _business_rows_in(wb["IN"]),
            "tongHop": _business_rows_tong_hop(wb["TONG HOP"]),
            "eu": _business_rows_eu(wb["EU"]),
        },
        "fullSheets": {
            "in": _generic_grid(wb["IN"]),
            "tongHop": _generic_grid(wb["TONG HOP"]),
            "eu": _generic_grid(wb["EU"]),
        },
        "rawSnapshot": {
            "in": _dump_sheet("IN"),
            "tongHop": _dump_sheet("TONG HOP"),
            "eu": _dump_sheet("EU"),
        },
        "warnings": all_warnings,
    }
