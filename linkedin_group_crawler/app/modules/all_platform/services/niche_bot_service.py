"""Standalone Niche Seeding Bot Engine (Dev-Isolated).

Designed for strict isolation between environments:
- Production / App (`NICHE_BOT_PROFILE` unset): `is_active()` returns False,
  so every hook in scoring / deduplication / comment generation is a 100% no-op.
- Isolated Dev (`NICHE_BOT_PROFILE=shoes_authentic`): Activates a dedicated
  Authentic & Outdoor/Gym/Trail/Trekking Shoes Seeding Bot whose shop profile
  (shop name, sold product lines, purchase links/locations, CTA templates) is
  persisted in Supabase `categories` (`category_type='niche_bot_profile'`) so
  future code pushes never overwrite Master's configuration.

Fail-soft guarantees:
- If DB config row is missing or temporarily unreachable, seamlessly falls back
  to `DEFAULT_SHOE_BOT_PROFILE`.
- If `OPENAI_API_KEY` is missing or times out, automatically uses the built-in
  Vietnamese Shoe-Intent Hybrid Rule Engine instead of leaving posts unscored.
"""

from __future__ import annotations

import copy
import json
import os
import re
import time
import unicodedata
from datetime import datetime, timezone
from typing import Any, Optional, Tuple

from app.core.config import settings
from app.core.logger import get_logger
from app.core.supabase_client import get_supabase_client

logger = get_logger(__name__)

PROFILE_KEY_SHOES = "shoes_authentic"
CATEGORY_TYPE_NICHE_PROFILE = "niche_bot_profile"

SHOE_NEED_CATEGORIES: tuple[str, ...] = (
    "barefoot_shoes",
    "flat_feet",
    "foot_health",
    "trail_trekking",
    "gym_indoor",
    "running_outdoor",
    "authentic_shoes",
    "shoe_shop_inquiry",
    "other",
)

SHOE_CATEGORY_LABELS: dict[str, str] = {
    "barefoot_shoes": "Giày Barefoot / Chân trần",
    "flat_feet": "Bàn chân bẹt (Flat Feet)",
    "foot_health": "Bệnh lý & Đau bàn chân",
    "trail_trekking": "Giày Trail & Trekking",
    "gym_indoor": "Giày tập Gym & Indoor",
    "running_outdoor": "Giày chạy & Outdoor",
    "authentic_shoes": "Sneaker & Giày chính hãng",
    "shoe_shop_inquiry": "Hỏi chỗ mua / Shop uy tín",
    "other": "Thể thao khác",
}

DEFAULT_SHOE_TOPICS: tuple[str, ...] = (
    "Barefoot Shoes",
    "Bàn Chân Bẹt",
    "Bệnh Lý Bàn Chân",
    "Gym · Trail · Trekking",
    "Sneaker & Chỗ Mua Giày",
)

DEFAULT_SHOE_THREADS_KEYWORDS: tuple[str, ...] = (
    "barefoot",
    "giày barefoot",
    "barefoot shoes",
    "giày chân trần",
    "zero drop",
    "wide toe box",
    "vivobarefoot",
    "vibram",
    "bàn chân bẹt",
    "chân bẹt",
    "flat feet",
    "giày chân bẹt",
    "chân bè",
    "lót giày chỉnh hình",
    "sụp vòm chân",
    "viêm cân gan chân",
    "đau gót chân",
    "gai gót chân",
    "đau lòng bàn chân",
    "vẹo ngón chân cái",
    "hallux valgus",
    "đau bàn chân",
    "lật cổ chân",
    "giày tập gym",
    "giày squat",
    "giày trail",
    "giày trekking",
    "giày leo núi",
    "giày chạy bộ",
    "giày indoor",
    "sneaker",
    "giày sneaker",
    "mua giày ở đâu",
    "shop giày uy tín",
    "giày chính hãng",
    "check legit giày",
)

DEFAULT_SHOE_BOT_PROFILE: dict[str, Any] = {
    "profile_key": PROFILE_KEY_SHOES,
    "enabled": True,
    "bot_name": "BOT Seeding Giày Barefoot · Sneaker · Gym/Trail · Bàn Chân (Dev)",
    "shop_name": "Shop Giày Chính Hãng (Barefoot · Sneaker · Gym/Trail · Hỗ Trợ Bàn Chân)",
    "shop_products": (
        "Giày Barefoot (chân trần, mũi rộng wide toe box, đế zero-drop), Sneaker chính hãng, "
        "giày tập gym/lifting/indoor, giày chạy trail & trekking, và các dòng giày hỗ trợ người "
        "bàn chân bẹt / đau gót / viêm cân gan chân / chân bè."
    ),
    "purchase_channels": (
        "Nhắn trực tiếp bên mình (hoặc điền link Shopee / Website / Zalo / Địa chỉ cửa hàng của bạn tại đây)"
    ),
    "brand_focus": [
        "Vivobarefoot",
        "Xero Shoes",
        "Altra",
        "Vibram FiveFingers",
        "Saguaro",
        "Nike",
        "Adidas",
        "Asics",
        "Hoka",
        "Salomon",
        "Merrell",
        "New Balance",
        "Puma",
        "Under Armour",
        "On Running",
    ],
    "custom_reply_cta": (
        "Bên mình có sẵn các dòng giày Barefoot (mũi rộng, zero-drop), Sneaker chính hãng & giày "
        "tập gym / trail / trekking hỗ trợ tốt cho bàn chân bẹt và người hay đau bàn chân. "
        "Bạn xem mẫu và đặt mua tại {purchase_channels} hoặc nhắn mình tư vấn form chân & size chuẩn nhất nha!"
    ),
    "negative_keywords": [
        "rep 1:1",
        "siêu cấp",
        "hàng replica",
        "fake",
        "xả kho",
        "sỉ lẻ",
        "tuyển sỉ",
        "tuyển ctv",
        "thanh lý cả lô",
        "nhận order giá gốc",
        "tủ giày",
        "kệ giày",
        "giày bảo hộ",
        "giày công trình",
        "phòng khám",
        "đặt lịch khám",
    ],
    "updated_at": None,
}

# ── Heuristics (Vietnamese Shoes Domain) ──────────────────────────────────────

_SHOE_SELLER_PHRASES: tuple[str, ...] = (
    "rep 1:1",
    "hàng rep",
    "siêu cấp",
    "like auth",
    "hàng replica",
    "xả kho giày",
    "chuyên sỉ lẻ",
    "sỉ lẻ giày",
    "tuyển sỉ",
    "tuyển ctv",
    "thanh lý cả lô",
    "nhận order taobao",
    "order 1688",
    "pass lại đôi",
    "pass nhanh đôi",
    "mới đi 1 lần pass",
    "mới xỏ 1 lần pass",
    "ib em báo giá",
    "inbox em báo giá",
    "ib shop tư vấn",
    "inbox shop tư vấn",
    "inbox em tư vấn",
    "ib em tư vấn",
    "inbox em nhé",
    "ib em nhé",
    "nhắn tin shop tư vấn",
    "bên em luôn sẵn",
    "sẵn sàng phục vụ",
    "giày bảo hộ",
    "giày đi công trình",
    "phòng khám chuyên khoa",
    "đặt lịch thăm khám",
    "chiropractic",
    "bác sĩ tư vấn miễn phí",
    "liên hệ phòng khám",
    "ưu đãi khám",
    "lót giày y khoa bên em",
    "xưởng đóng giày",
    "ship cod toàn quốc",
    "fullbox bill túi",
    "full box bill tag",
    "giá học sinh sinh viên",
    "sale sập sàn",
    "order 7-15",
    "order 7 - 15",
    "hàng order",
    "nhận order",
    "sẵn size",
    "đủ size",
    "full size",
    "inbox đặt hàng",
    "ib đặt hàng",
    "whatsapp/ call",
)

_SHOE_HARD_NOISE_PHRASES: tuple[str, ...] = (
    "tủ giày",
    "tủ đựng giày",
    "kệ giày",
    "kệ để giày",
    "sửa giày",
    "đóng đế giày",
    "giày bảo hộ",
    "giày công trình",
    "giày nhà xưởng",
    "giày cao gót",
    "xi đánh giày",
    "giặt giày",
    "vệ sinh giày",
    "tẩy ố giày",
    "spa giày",
)

_SHOE_ANTI_SELLER_BUYER_CUES: tuple[str, ...] = (
    "tìm shop",
    "shop nào",
    "mua ở đâu",
    "chỗ nào bán",
    "nên mua",
    "gợi ý",
    "tư vấn",
    "không mua rep",
    "tránh hàng fake",
    "phân biệt thật giả",
    "check legit",
    "cần mua",
    "muốn mua",
    "đang tìm",
)

_SHOE_BUYER_INTENT_PHRASES: tuple[str, ...] = (
    "mua giày",
    "tìm giày",
    "cần giày",
    "nên mua đôi nào",
    "nên mang giày gì",
    "đi giày gì",
    "mang giày nào",
    "gợi ý giày",
    "recommend giày",
    "xin review giày",
    "review giúp em đôi",
    "tư vấn giày",
    "mua ở đâu",
    "shop nào bán",
    "chỗ nào bán",
    "store nào uy tín",
    "shop giày uy tín",
    "web nào bán giày",
    "xin địa chỉ mua giày",
    "tài chính tầm",
    "ngân sách tầm",
    "under ",
    "dưới 2tr",
    "dưới 3tr",
    "tầm 2 củ",
    "tầm 3 củ",
    "chọn size giày",
    "chân bè nên đi",
    "chân hơi bè",
    "chuẩn bị đi trekking",
    "đi leo núi nên",
    "mới tập gym nên",
    "chơi pickleball nên",
    "barefoot",
    "bàn chân bẹt nên",
    "chân bẹt đi giày",
    "đau gót chân nên",
    "viêm cân gan chân nên",
    "hallux valgus nên",
    "bị bàn chân bẹt",
    "bị viêm cân gan chân",
    "bị đau gót chân",
    "bị lật cổ chân",
    "cách khắc phục bàn chân bẹt",
    "tập gì cho bàn chân bẹt",
    "giày nào đỡ đau",
    "mang giày bị đau",
    "đi giày bị cấn",
    "xin kinh nghiệm",
    "có ai bị",
    "ai dùng barefoot",
    "review barefoot",
)

_SHOE_DOMAIN_GROUPS: dict[str, tuple[str, ...]] = {
    "barefoot_shoes": (
        "barefoot",
        "giày barefoot",
        "barefoot shoe",
        "barefoot shoes",
        "chân trần",
        "giày chân trần",
        "zero drop",
        "zero-drop",
        "wide toe box",
        "toe box rộng",
        "mũi rộng",
        "đế mỏng",
        "tối giản",
        "minimalist",
        "vivobarefoot",
        "xero shoes",
        "xero",
        "fivefingers",
        "vibram",
        "saguaro",
        "vapor glove",
        "trail glove",
        "altra",
    ),
    "flat_feet": (
        "bàn chân bẹt",
        "chân bẹt",
        "flat feet",
        "flat foot",
        "sụp vòm",
        "vòm chân thấp",
        "không có vòm",
        "đổ cổ chân",
        "lệch trục cổ chân",
        "overpronation",
        "bàn chân phẳng",
        "chân chữ x",
        "tập vòm chân",
        "lót chỉnh hình",
        "lót giày chỉnh hình",
    ),
    "foot_health": (
        "viêm cân gan chân",
        "đau gót chân",
        "gai gót chân",
        "plantar fasciitis",
        "đau lòng bàn chân",
        "đau gan bàn chân",
        "đau vòm chân",
        "đau mũi chân",
        "đau bàn chân",
        "vẹo ngón chân cái",
        "ngón chân cái vẹo",
        "biến dạng ngón cái",
        "hallux valgus",
        "bunion",
        "cục u ngón chân",
        "viêm gân achilles",
        "đau gân achilles",
        "lật cổ chân",
        "bong gân cổ chân",
        "đau ống đồng",
        "shin splints",
        "chân bè",
        "bàn chân bè",
        "ngón chân bị ép",
        "phồng rộp ngón chân",
        "mỏi bàn chân",
        "tê bàn chân",
        "bệnh lý bàn chân",
        "đau khớp cổ chân",
    ),
    "trail_trekking": (
        "trail",
        "trekking",
        "hiking",
        "leo núi",
        "chạy địa hình",
        "đồi núi",
        "gore-tex",
        "vibram",
        "chống trượt",
        "chống nước",
        "lội suối",
        "salomon",
        "hoka",
        "merrell",
        "kailas",
        "altralon",
        "altra",
        "dã ngoại",
        "cắm trại",
    ),
    "gym_indoor": (
        "tập gym",
        "đi gym",
        "squat",
        "deadlift",
        "nâng tạ",
        "tập tạ",
        "training",
        "crossfit",
        "metcon",
        "nano",
        "indoor",
        "trong nhà",
        "sân gỗ",
        "sân thảm",
        "cầu lông",
        "pickleball",
        "bóng chuyền",
        "bóng rổ",
        "đế bằng",
        "đế phẳng",
    ),
    "running_outdoor": (
        "chạy bộ",
        "running",
        "jogging",
        "marathon",
        "half marathon",
        "outdoor",
        "ngoài trời",
        "đi bộ nhiều",
        "du lịch đi bộ",
        "đứng lâu",
        "asics",
        "nimbus",
        "kayano",
        "pegasus",
        "novablast",
        "on running",
        "new balance",
        "ultraboost",
    ),
    "shoe_shop_inquiry": (
        "mua ở đâu",
        "shop nào",
        "chỗ nào bán",
        "store uy tín",
        "order chính hãng",
        "ship auth",
        "chỗ mua",
        "địa chỉ bán",
        "uy tín",
    ),
    "authentic_shoes": (
        "chính hãng",
        "auth",
        "legit",
        "real",
        "retail",
        "sneaker",
        "giày thể thao",
        "nike",
        "adidas",
        "puma",
        "converse",
        "vans",
    ),
}

_SHOE_NOISE_IDIOM_PHRASES: tuple[str, ...] = (
    "tháo giày",
    "cởi giày",
    "ném giày",
    "chọi giày",
    "đạp giày",
    "dẫm giày",
    "giẫm giày",
    "xi đánh giày",
    "tủ đựng giày",
    "kệ giày",
    "giặt giày",
    "vệ sinh giày",
    "tẩy ố giày",
)

_PROFILE_CACHE: dict[str, Any] = {"profile": None, "fetched_at": 0.0}
_PROFILE_CACHE_TTL_SEC = 30.0


def _normalize_text(text: Optional[str]) -> str:
    if not text:
        return ""
    norm = unicodedata.normalize("NFC", str(text))
    norm = re.sub(r"[\r\n\t]+", " ", norm)
    return re.sub(r"\s+", " ", norm).strip().lower()


def get_configured_profile_key() -> str:
    env_val = os.getenv("NICHE_BOT_PROFILE")
    raw = env_val if env_val is not None else settings.niche_bot_profile
    return (raw or "").strip().lower()


def is_active() -> bool:
    """Return True ONLY when running in dedicated Niche Bot mode (Dev shoes bot)."""
    return get_configured_profile_key() == PROFILE_KEY_SHOES


def invalidate_profile_cache() -> None:
    _PROFILE_CACHE["profile"] = None
    _PROFILE_CACHE["fetched_at"] = 0.0


def _merge_profile(raw: Optional[dict[str, Any]]) -> dict[str, Any]:
    merged = copy.deepcopy(DEFAULT_SHOE_BOT_PROFILE)
    if not isinstance(raw, dict):
        return merged

    for str_field in ("bot_name", "shop_name", "shop_products", "purchase_channels", "custom_reply_cta", "updated_at"):
        val = raw.get(str_field)
        if isinstance(val, str) and val.strip():
            merged[str_field] = val.strip()

    if "enabled" in raw and isinstance(raw.get("enabled"), bool):
        merged["enabled"] = bool(raw["enabled"])

    for list_field in ("brand_focus", "negative_keywords"):
        items = raw.get(list_field)
        if isinstance(items, list):
            cleaned = [str(x).strip() for x in items if str(x).strip()]
            if cleaned:
                merged[list_field] = cleaned[:30]

    merged["profile_key"] = PROFILE_KEY_SHOES
    return merged


def get_profile_sync(*, force_refresh: bool = False) -> dict[str, Any]:
    """Load Shop/Bot profile from Supabase `categories` with fail-soft defaults."""
    now = time.monotonic()
    cached = _PROFILE_CACHE.get("profile")
    if (
        not force_refresh
        and cached is not None
        and (now - float(_PROFILE_CACHE.get("fetched_at") or 0.0)) < _PROFILE_CACHE_TTL_SEC
    ):
        return copy.deepcopy(cached)

    merged = copy.deepcopy(DEFAULT_SHOE_BOT_PROFILE)
    try:
        supabase = get_supabase_client()
        res = (
            supabase.table("categories")
            .select("id, name, code, description, is_active, updated_at")
            .eq("category_type", CATEGORY_TYPE_NICHE_PROFILE)
            .eq("code", PROFILE_KEY_SHOES)
            .limit(1)
            .execute()
        )
        rows = res.data or []
        if rows:
            row = rows[0]
            desc = row.get("description") or ""
            parsed: dict[str, Any] = {}
            if isinstance(desc, str) and desc.strip().startswith("{"):
                parsed = json.loads(desc)
            if isinstance(parsed, dict):
                if "enabled" not in parsed and row.get("is_active") is not None:
                    parsed["enabled"] = bool(row["is_active"])
                if not parsed.get("updated_at") and row.get("updated_at"):
                    parsed["updated_at"] = str(row["updated_at"])
                merged = _merge_profile(parsed)
    except Exception as exc:
        logger.debug(f"[NICHE-BOT] Could not read profile from DB (using defaults): {exc}")

    _PROFILE_CACHE["profile"] = merged
    _PROFILE_CACHE["fetched_at"] = now
    return copy.deepcopy(merged)


def update_profile_sync(patch: dict[str, Any]) -> dict[str, Any]:
    """Persist Shoe Bot shop profile into Supabase `categories` (push-safe storage)."""
    current = get_profile_sync(force_refresh=True)
    candidate = copy.deepcopy(current)

    for str_field in ("bot_name", "shop_name", "shop_products", "purchase_channels", "custom_reply_cta"):
        if str_field in patch and patch[str_field] is not None:
            candidate[str_field] = str(patch[str_field]).strip() or current[str_field]

    if "enabled" in patch and patch["enabled"] is not None:
        candidate["enabled"] = bool(patch["enabled"])

    for list_field in ("brand_focus", "negative_keywords"):
        if list_field in patch and patch[list_field] is not None:
            raw_list = patch[list_field]
            if isinstance(raw_list, str):
                raw_list = [x.strip() for x in re.split(r"[\n,;]+", raw_list) if x.strip()]
            if isinstance(raw_list, list):
                candidate[list_field] = [str(x).strip() for x in raw_list if str(x).strip()][:30]

    candidate["updated_at"] = datetime.now(timezone.utc).isoformat()
    candidate = _merge_profile(candidate)

    payload_json = json.dumps(candidate, ensure_ascii=False)
    supabase = get_supabase_client()
    existing = (
        supabase.table("categories")
        .select("id")
        .eq("category_type", CATEGORY_TYPE_NICHE_PROFILE)
        .eq("code", PROFILE_KEY_SHOES)
        .limit(1)
        .execute()
    )
    row_data = {
        "category_type": CATEGORY_TYPE_NICHE_PROFILE,
        "code": PROFILE_KEY_SHOES,
        "name": candidate["bot_name"][:120],
        "description": payload_json,
        "is_active": bool(candidate.get("enabled", True)),
    }
    if existing.data:
        row_id = existing.data[0]["id"]
        supabase.table("categories").update(row_data).eq("id", row_id).execute()
    else:
        supabase.table("categories").insert(row_data).execute()

    _PROFILE_CACHE["profile"] = candidate
    _PROFILE_CACHE["fetched_at"] = time.monotonic()
    return copy.deepcopy(candidate)


def get_status_payload() -> dict[str, Any]:
    """Return status + current profile for Dev UI / API inspection."""
    active = is_active()
    profile = get_profile_sync() if active else None
    return {
        "is_niche_mode": active,
        "profile_key": get_configured_profile_key() or None,
        "enabled": bool(active and (profile or {}).get("enabled", True)),
        "ai_configured": bool((settings.openai_api_key or "").strip()),
        "hybrid_fallback_enabled": active,
        "category_labels": SHOE_CATEGORY_LABELS if active else {},
        "profile": profile,
    }


def is_shoe_competitor_or_noise(
    content: Optional[str],
    *,
    profile: Optional[dict[str, Any]] = None,
) -> Tuple[bool, str]:
    """Fast heuristic catching shoe sellers / rep-1:1 / resellers while preserving real buyers."""
    norm = _normalize_text(content)
    if len(norm) < 15:
        return False, ""

    prof = profile or get_profile_sync()
    neg_phrases = list(_SHOE_SELLER_PHRASES)
    for kw in (prof.get("negative_keywords") or []):
        nk = _normalize_text(kw)
        if nk and nk not in neg_phrases:
            neg_phrases.append(nk)

    matched: Optional[str] = None
    for phrase in neg_phrases:
        if phrase in norm:
            matched = phrase
            break

    if not matched:
        return False, ""

    # Preserve buyers explicitly asking how to avoid fakes or looking for legit shops
    for cue in _SHOE_ANTI_SELLER_BUYER_CUES:
        if cue in norm:
            c_idx = norm.find(cue)
            m_idx = norm.find(matched)
            if c_idx < m_idx or any(w in norm for w in ("chính hãng", "hàng thật", "tránh", "không muốn mua")):
                return False, ""

    return True, f"[BOT Giày] Phát hiện người bán / chào hàng / pass giày / hàng rep: '{matched}'"


def build_shoe_scoring_system_prompt(profile: Optional[dict[str, Any]] = None) -> str:
    prof = profile or get_profile_sync()
    brands = ", ".join(prof.get("brand_focus") or DEFAULT_SHOE_BOT_PROFILE["brand_focus"])
    return (
        "Bạn là chuyên gia AI thẩm định Lead cho NGÁCH GIÀY BAREFOOT, SNEAKER CHÍNH HÃNG, GYM/TRAIL/TREKKING "
        "& HỖ TRỢ BÀN CHÂN BẸT / BỆNH LÝ BÀN CHÂN tại Việt Nam.\n"
        f"Sản phẩm bên mình bán: {prof.get('shop_products')}\n"
        f"Các thương hiệu tiêu biểu: {brands}\n\n"
        "NHIỆM VỤ: Đọc bài đăng mạng xã hội (Threads / Facebook / Instagram) và trả về JSON:\n"
        "{\n"
        '  "score": <số nguyên 0..100>,\n'
        '  "is_competitor": <true | false>,\n'
        '  "is_buyer": <true | false>,\n'
        '  "need_category": "<barefoot_shoes|flat_feet|foot_health|trail_trekking|gym_indoor|running_outdoor|authentic_shoes|shoe_shop_inquiry|other>",\n'
        '  "reason": "<lý do tiếng Việt ngắn gọn dưới 180 ký tự>",\n'
        '  "contact_phone": "<SĐT khách hàng nếu có trong bài, hoặc null>"\n'
        "}\n\n"
        "QUY TẮC CHẤM ĐIỂM NGHIÊM NGẶT:\n"
        "- score 75–100 (is_buyer=true, is_competitor=false): Người đăng ĐANG TÌM MUA, xin gợi ý, xin review giày barefoot (chân trần/zero-drop/mũi rộng), "
        "sneaker chính hãng, giày tập gym/squat/indoor, giày đi trail/trekking/leo núi, giày chạy bộ outdoor, hoặc đang bị bàn chân bẹt / viêm cân gan chân / đau gót / hallux valgus tìm giày phù hợp.\n"
        "- score 55–74 (is_buyer=true, is_competitor=false): Người đăng chia sẻ vấn đề bàn chân bẹt, đau gót/gan bàn chân, cấn mũi ngón cái, trơn trượt khi trekking/tập gym, chuẩn bị leo núi/vào gym -> tiềm năng seeding tư vấn & giới thiệu giày rất cao.\n"
        "- score 0 (is_competitor=true, is_buyer=false): Shop/cá nhân/phòng khám ĐĂNG BÁN GIÀY, bán lót, đặt lịch khám, xả kho, tuyển sỉ/CTV, nhận order, hàng rep 1:1/siêu cấp, giày bảo hộ công trình, hoặc pass giày cũ.\n"
        "- score 0–25 (is_buyer=false): Đồ nội thất (tủ giày, kệ giày), dịch vụ vệ sinh/sửa giày, hoặc meme/chuyện đùa có chữ 'giày' (tháo giày, ném giày) không có nhu cầu mua giày.\n"
        "- BẮT BUỘC chỉ trả về JSON hợp lệ."
    )


def build_shoe_comment(
    need_category: Optional[str],
    post_content: str = "",
    *,
    profile: Optional[dict[str, Any]] = None,
) -> str:
    """Build a natural Vietnamese seeding reply introducing Master's shoe shop & where to buy."""
    prof = profile or get_profile_sync()
    shop_name = prof.get("shop_name") or DEFAULT_SHOE_BOT_PROFILE["shop_name"]
    channels = prof.get("purchase_channels") or DEFAULT_SHOE_BOT_PROFILE["purchase_channels"]
    custom_cta = (prof.get("custom_reply_cta") or "").strip()

    if custom_cta and "{purchase_channels}" in custom_cta:
        cta_tail = custom_cta.replace("{purchase_channels}", channels)
    elif custom_cta:
        cta_tail = f"{custom_cta} ({channels})"
    else:
        cta_tail = f"Bạn có thể xem mẫu & đặt mua chính hãng tại {channels} nha!"

    cat = (need_category or "").strip().lower()
    content_norm = _normalize_text(post_content)

    if cat == "barefoot_shoes" or any(w in content_norm for w in ("barefoot", "chân trần", "zero drop", "zero-drop", "wide toe box", "mũi rộng")):
        opener = (
            "Đi barefoot chuẩn giúp 5 ngón chân xòe tự nhiên (wide toe box) và đế zero-drop mỏng linh hoạt để giữ thăng bằng cực vững khi tập gym, đi bộ hay đi trail. "
            f"Bên {shop_name} có sẵn nhiều dòng barefoot chính hãng phù hợp từng bài tập & địa hình. "
        )
    elif cat == "flat_feet" or any(w in content_norm for w in ("bàn chân bẹt", "chân bẹt", "flat feet", "sụp vòm")):
        opener = (
            "Người bàn chân bẹt nên kết hợp tập khỏe cơ vòm chân và ưu tiên đôi có hộp mũi rộng (tránh bóp mũi gây lệch trục) hoặc độ nâng/ôm gót chuẩn để đi lâu không mỏi. "
            f"Bên {shop_name} có sẵn các mẫu sneaker, training và barefoot chính hãng chuyên cho form chân bè/chân bẹt. "
        )
    elif cat == "foot_health" or any(w in content_norm for w in ("viêm cân gan chân", "đau gót chân", "gai gót chân", "hallux valgus", "bunion", "vẹo ngón chân cái", "đau lòng bàn chân", "lật cổ chân")):
        opener = (
            "Đau gót, viêm cân gan chân hay cấn ngón cái thường nặng hơn khi đi giày mũi nhọn/đế quá cứng hoặc quá cao gót. Bạn nên ưu tiên đôi mũi rộng giải phóng ngón, êm gót và bám vững cổ chân. "
            f"Bên {shop_name} tư vấn rất kỹ theo đúng tình trạng bàn chân và có sẵn nhiều dòng giày chính hãng dễ chịu cho chân nhạy cảm. "
        )
    elif cat == "trail_trekking" or any(w in content_norm for w in ("trail", "trekking", "hiking", "leo núi")):
        opener = (
            "Đi trail hay trekking quan trọng nhất là đôi giày bám đá/bùn tốt, mũi rộng không kích ngón khi đổ dốc và thoát nước/chống trượt ổn. "
            f"Bên {shop_name} đang có sẵn mấy dòng trail, trekking & barefoot trail chính hãng bao check auth. "
        )
    elif cat == "gym_indoor" or any(w in content_norm for w in ("gym", "squat", "deadlift", "pickleball", "cầu lông", "indoor")):
        opener = (
            "Tập gym, squat hay thể thao indoor bạn ưu tiên đôi đế phẳng zero-drop/ít lún, bám sàn và mở rộng bàn chân để phát lực an toàn khớp nhé. "
            f"Bên {shop_name} có sẵn các dòng barefoot tập gym & training chính hãng cực vững chân. "
        )
    elif cat == "running_outdoor" or any(w in content_norm for w in ("chạy bộ", "running", "outdoor", "đi bộ")):
        opener = (
            "Chạy bộ hoặc vận động outdoor nhiều bạn nên chọn đôi vừa đúng form bàn chân, thoáng khí và phân bổ lực tốt để đỡ mỏi gối/gót. "
            f"Bên {shop_name} sẵn nhiều mẫu chính hãng Asics, Hoka, Altra, New Balance, Vivobarefoot để bạn chọn đúng nhu cầu. "
        )
    elif cat == "shoe_shop_inquiry" or any(w in content_norm for w in ("ở đâu", "shop nào", "uy tín", "chính hãng", "auth")):
        opener = (
            f"Nếu bạn đang tìm chỗ mua giày chính hãng 100% bao check legit (đủ dòng Barefoot, Sneaker, tập Gym, Trail/Trekking & hỗ trợ bàn chân bẹt), "
            f"bên {shop_name} đang có sẵn nhiều size đẹp và tư vấn form chân rất kỹ. "
        )
    else:
        opener = (
            f"Bạn tham khảo thử bên {shop_name} nha — chuyên giày Barefoot, Sneaker chính hãng và các dòng cho tập gym, trail/trekking & bàn chân nhạy cảm, bao check auth đàng hoàng. "
        )

    return f"{opener}{cta_tail}".strip()


def score_shoe_post_offline(
    content: str,
    *,
    keywords: Optional[list[str]] = None,
    profile: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Deterministic Vietnamese shoe-lead rule scorer used when OPENAI_API_KEY is absent/down."""
    prof = profile or get_profile_sync()
    norm = _normalize_text(content)
    if len(norm) < 10:
        return {
            "score": 0,
            "is_competitor": False,
            "is_buyer": False,
            "reason": "[BOT Giày] Nội dung quá ngắn, loại bỏ.",
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    is_comp, comp_reason = is_shoe_competitor_or_noise(content, profile=prof)
    if is_comp:
        return {
            "score": 0,
            "is_competitor": True,
            "is_buyer": False,
            "reason": comp_reason[:200],
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    core_override_terms = ("barefoot", "bàn chân bẹt", "viêm cân gan chân", "hallux valgus", "trail", "trekking", "tập gym", "sneaker")
    if any(noise in norm for noise in _SHOE_HARD_NOISE_PHRASES) and not any(t in norm for t in core_override_terms):
        return {
            "score": 10,
            "is_competitor": False,
            "is_buyer": False,
            "reason": "[BOT Giày] Không đúng ngách giày thể thao/barefoot/chăm sóc chân (tủ giày/bảo hộ/vệ sinh).",
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    has_buyer_intent = any(p in norm for p in _SHOE_BUYER_INTENT_PHRASES) or (
        "?" in norm
        and any(
            w in norm
            for w in (
                "giày",
                "sneaker",
                "barefoot",
                "size",
                "trail",
                "trekking",
                "gym",
                "bàn chân bẹt",
                "chân bẹt",
                "đau gót",
                "gan chân",
                "ngón cái",
            )
        )
    )

    if any(idiom in norm for idiom in _SHOE_NOISE_IDIOM_PHRASES) and not has_buyer_intent:
        return {
            "score": 12,
            "is_competitor": False,
            "is_buyer": False,
            "reason": "[BOT Giày] Tin giải trí/trò chuyện nhắc tới giày, không có nhu cầu mua.",
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    # Count domain hits per category
    cat_hits: dict[str, list[str]] = {}
    for cat, terms in _SHOE_DOMAIN_GROUPS.items():
        hits = [t for t in terms if t in norm]
        if hits:
            cat_hits[cat] = hits

    mentions_shoe_core = (
        "giày" in norm
        or "sneaker" in norm
        or bool(cat_hits.get("barefoot_shoes"))
        or bool(cat_hits.get("flat_feet"))
        or bool(cat_hits.get("foot_health"))
        or any(b.lower() in norm for b in (prof.get("brand_focus") or []))
    )

    if not mentions_shoe_core and not cat_hits:
        return {
            "score": 15,
            "is_competitor": False,
            "is_buyer": False,
            "reason": "[BOT Giày] Không liên quan tới barefoot / sneaker / gym / trail / bàn chân bẹt.",
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    # Pain-point / trip-prep signals even without explicit "mua giày"
    soft_need = any(
        s in norm
        for s in (
            "đau chân",
            "trơn trượt",
            "trượt ngã",
            "rách đế",
            "hỏng giày",
            "đi trekking",
            "leo núi",
            "vào phòng gym",
            "bắt đầu tập gym",
            "đánh pickleball",
            "bàn chân bẹt",
            "chân bẹt",
            "flat feet",
            "viêm cân gan chân",
            "đau gót chân",
            "gai gót chân",
            "đau lòng bàn chân",
            "đau bàn chân",
            "hallux valgus",
            "bunion",
            "vẹo ngón chân cái",
            "lật cổ chân",
            "mỏi bàn chân",
            "ngón chân bị ép",
            "barefoot",
            "zero drop",
            "wide toe box",
            "chân bè",
        )
    )

    if not has_buyer_intent and not soft_need:
        return {
            "score": 22,
            "is_competitor": False,
            "is_buyer": False,
            "reason": "[BOT Giày] Chỉ nhắc tên giày/câu chuyện cá nhân, chưa thấy ý định tìm mua.",
            "need_category": "other",
            "contact_phone": None,
            "suggested_comment": None,
        }

    # Choose best category priority
    need_category = "authentic_shoes"
    for candidate_cat in (
        "barefoot_shoes",
        "flat_feet",
        "foot_health",
        "trail_trekking",
        "gym_indoor",
        "shoe_shop_inquiry",
        "running_outdoor",
        "authentic_shoes",
    ):
        if cat_hits.get(candidate_cat):
            need_category = candidate_cat
            break

    score = 62 if need_category in ("barefoot_shoes", "flat_feet", "foot_health") else 58
    if has_buyer_intent:
        score += 22
    if cat_hits:
        score += min(12, sum(len(v) for v in cat_hits.values()) * 4)
    if cat_hits.get("shoe_shop_inquiry") or "chính hãng" in norm or "auth" in norm:
        score += 6
    if need_category in ("flat_feet", "foot_health") and soft_need and score < 72:
        score = 74
    score = max(45, min(96, score))

    # Extract optional VN phone number
    phone_match = re.search(r"(?:\+?84|0)(?:3|5|7|8|9)\d(?:[\s.\-]?\d){7}", content)
    contact_phone = None
    if phone_match:
        from app.core.phone import vn_phone_to_e164

        contact_phone = vn_phone_to_e164(phone_match.group(0))

    matched_summary = ", ".join(h for hits in cat_hits.values() for h in hits[:2])[:80]
    cat_label = SHOE_CATEGORY_LABELS.get(need_category, need_category)
    reason = f"[BOT Giày · Rule] Khách tìm {cat_label}"
    if matched_summary:
        reason += f" ({matched_summary})"

    return {
        "score": score,
        "is_competitor": False,
        "is_buyer": True,
        "reason": reason[:200],
        "need_category": need_category,
        "contact_phone": contact_phone,
        "suggested_comment": build_shoe_comment(need_category, content, profile=prof),
    }


def build_shoe_ai_comment_system_prompt(profile: Optional[dict[str, Any]] = None) -> str:
    prof = profile or get_profile_sync()
    shop_name = prof.get("shop_name") or DEFAULT_SHOE_BOT_PROFILE["shop_name"]
    channels = prof.get("purchase_channels") or DEFAULT_SHOE_BOT_PROFILE["purchase_channels"]
    return (
        f"Bạn là trợ lý tư vấn của {shop_name}. "
        f"Sản phẩm chính: {prof.get('shop_products')}. "
        f"Kênh/chỗ mua hàng của shop: {channels}.\n"
        "Hãy viết 1 bình luận tiếng Việt tự nhiên, chân thành (2–3 câu ngắn gọn), đúng trọng tâm vấn đề của người đăng "
        "(giày barefoot/chân trần, sneaker chính hãng, giày tập gym/trail/trekking, bàn chân bẹt hoặc bệnh lý/đau bàn chân), "
        "khéo léo giới thiệu mẫu giày phù hợp bên shop và chỉ rõ chỗ mua/liên hệ của shop. "
        "Không dùng ngôn ngữ sến, không đặt trong dấu ngoặc kép."
    )


async def rescore_unscored_posts(limit: int = 100) -> dict[str, Any]:
    """Re-score existing un-scored posts (e.g. previously marked 'unconfigured') in Dev DB."""
    if not is_active():
        return {"enabled": False, "processed": 0, "high": 0, "deleted": 0}

    from app.modules.all_platform.services.lead_score_service import score_and_save_posts

    supabase = get_supabase_client()
    safe_limit = max(1, min(int(limit or 100), 300))
    totals = {"enabled": True, "processed": 0, "high": 0, "deleted": 0}

    for table in ("threads_posts", "facebook_posts"):
        try:
            res = (
                supabase.table(table)
                .select("id, post_url, content, keyword" if table == "threads_posts" else "id, post_url, content, group_id")
                .is_("lead_score", "null")
                .order("created_at", desc=True)
                .limit(safe_limit)
                .execute()
            )
            rows = res.data or []
            if not rows:
                continue
            summary = await score_and_save_posts(
                table,
                rows,
                crawl_source="public_4g",
                group_name="BOT Giày (Chấm lại bài chưa check)" if table == "threads_posts" else None,
            )
            totals["processed"] += int(summary.get("total") or 0)
            totals["high"] += int(summary.get("high") or 0)
            totals["deleted"] += int(summary.get("deleted") or 0)
        except Exception as exc:
            logger.warning(f"[NICHE-BOT] rescore_unscored_posts lỗi ở {table}: {exc}")

    return totals
