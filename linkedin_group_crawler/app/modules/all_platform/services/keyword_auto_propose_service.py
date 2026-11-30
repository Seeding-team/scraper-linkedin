"""Tự động đề xuất từ khóa loại trừ khi 1 bài bị đánh giá thủ công 'khong-phu-hop'.

Trước đây, đánh giá "Không phù hợp" thủ công KHÔNG hề chặn các bài tương tự xuất hiện lại
ở lần cào sau - 2 tín hiệu auto-reject duy nhất đang có (`crawl_exclude_service.py`) là
từ khóa loại trừ ĐÃ DUYỆT và lead_score thấp, cả 2 đều cần hành động riêng của người dùng.
Module này đóng vòng phản hồi: khi 1 bài bị gắn tay 'khong-phu-hop', trích 1 vài cụm từ
đặc trưng trong content, rồi CHỈ tự tạo đề xuất (`crawl_keyword_proposals`, status='pending'
- vẫn cần Admin/Leader duyệt như đề xuất thủ công) khi cụm từ đó đã xuất hiện ở
>= _MIN_OCCURRENCES bài KHÁC NHAU (cùng platform) cũng bị đánh giá 'khong-phu-hop' trong
_LOOKBACK_DAYS ngày gần nhất - để không loại trừ nhầm chỉ vì 1 bài đơn lẻ chứa 1 cụm từ
chung chung (tên địa danh, câu chào hỏi...).

Repo không có thư viện NLP/tokenize tiếng Việt nào (đã kiểm tra) nên việc trích cụm từ ở
đây CHỈ là heuristic thuần Python (tách từ theo Unicode, loại stopword phổ biến), không
đảm bảo chính xác ngữ nghĩa - độ tin cậy thực sự đến từ bước đếm tần suất chéo nhiều bài
bên dưới, không phải từ chất lượng NLP.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.core.supabase_client import execute_supabase_query, get_supabase_client
from app.modules.all_platform.services.keyword_match import (
    has_matching_keyword,
    normalize_keyword_text,
)

logger = logging.getLogger(__name__)

_POST_TABLE_BY_PLATFORM = {
    "facebook": "facebook_posts",
    "linkedin": "linkedin_posts",
    "threads": "threads_posts",
    "youtube": "youtube_posts",
}

_MIN_OCCURRENCES = 3  # bao gồm chính bài vừa bị đánh giá
_LOOKBACK_DAYS = 30
_MAX_CANDIDATES_TRIED = 3
_MIN_PHRASE_WORDS = 2
_MAX_PHRASE_WORDS = 4
_MAX_CANDIDATES_RETURNED = 8

_URL_RE = re.compile(r"https?://\S+")
_PHONE_RE = re.compile(r"(?:\+84|0)\d{8,10}")
_WORD_RE = re.compile(r"[^\W\d_]+", re.UNICODE)

# Stopword phổ biến (đã bỏ dấu, viết thường) - chỉ để lọc bớt cụm từ quá chung chung,
# KHÔNG phải danh sách stopword chuẩn ngôn ngữ học.
_STOPWORDS = {
    "va", "la", "cua", "cho", "co", "nay", "do", "voi", "duoc", "mot", "cac", "nhung",
    "de", "khi", "nhu", "toi", "ban", "minh", "rat", "nhieu", "can", "dang", "se", "da",
    "khong", "hay", "hoac", "nen", "vi", "neu", "thi", "ma", "nhe", "a", "nha", "oi",
    "u", "ok", "oke", "o", "tai", "tren", "duoi", "trong", "ngoai", "sau", "truoc",
    "ve", "theo", "bang", "giua", "tu", "den", "lan", "lam", "ra", "vao", "len", "xuong",
    "nguoi", "ai", "gi", "sao", "nao", "em", "anh", "chi", "ong", "ba", "con",
    "roi", "chua", "van", "cung", "deu", "qua", "hon", "nhat", "moi", "thoi",
    "the", "nen", "neu", "boi", "vay", "the", "gio", "day", "kia",
}


def _strip_noise(text: str) -> str:
    text = _URL_RE.sub(" ", text or "")
    text = _PHONE_RE.sub(" ", text)
    return text


def extract_candidate_keywords(content: str) -> list[str]:
    """Trích tối đa `_MAX_CANDIDATES_RETURNED` cụm từ 2-4 từ liên tiếp (không bắt đầu/kết
    thúc bằng stopword) từ `content`, ưu tiên cụm dài hơn trước (đặc trưng hơn, ít
    false-positive hơn khi dùng làm từ khóa loại trừ)."""
    cleaned = _strip_noise(content)
    tokens = _WORD_RE.findall(cleaned)
    if len(tokens) < _MIN_PHRASE_WORDS:
        return []

    is_stop = [normalize_keyword_text(t) in _STOPWORDS or len(t) < 2 for t in tokens]

    candidates: list[str] = []
    seen_norm: set[str] = set()
    n = len(tokens)
    i = 0
    while i < n:
        if is_stop[i]:
            i += 1
            continue
        j = i
        while j < n and not is_stop[j]:
            j += 1
        run = tokens[i:j]
        for length in range(min(_MAX_PHRASE_WORDS, len(run)), _MIN_PHRASE_WORDS - 1, -1):
            for start in range(0, len(run) - length + 1):
                phrase = " ".join(run[start:start + length])
                norm = normalize_keyword_text(phrase)
                if norm and norm not in seen_norm:
                    seen_norm.add(norm)
                    candidates.append(phrase)
        i = j

    candidates.sort(key=lambda p: len(p.split()), reverse=True)
    return candidates[:_MAX_CANDIDATES_RETURNED]


def _fetch_post_content(post_id: str, platform: str) -> Optional[str]:
    table = _POST_TABLE_BY_PLATFORM.get(platform)
    if not table:
        return None
    supabase = get_supabase_client()
    try:
        res = execute_supabase_query(
            lambda: supabase.table(table).select("content").eq("id", post_id).maybe_single().execute()
        )
    except Exception as exc:
        logger.warning(
            "keyword_auto_propose: lỗi đọc content post_id=%s platform=%s: %s", post_id, platform, exc
        )
        return None
    return (res.data or {}).get("content") if res else None


def _count_rejected_posts_with_phrase(platform: str, phrase: str) -> int:
    """Đếm số bài KHÁC NHAU (cùng platform) đang có `evaluation_code='khong-phu-hop'`
    trong `_LOOKBACK_DAYS` ngày gần nhất mà content chứa `phrase` (contains-match, bỏ
    dấu/hoa thường, dùng chung logic với `crawl_exclude_keywords`)."""
    table = _POST_TABLE_BY_PLATFORM.get(platform)
    if not table:
        return 0

    supabase = get_supabase_client()
    since_iso = (datetime.now(timezone.utc) - timedelta(days=_LOOKBACK_DAYS)).isoformat()

    try:
        review_rows = execute_supabase_query(
            lambda: supabase.table("post_quick_review")
            .select("post_id")
            .eq("platform", platform)
            .eq("evaluation_code", "khong-phu-hop")
            .gte("evaluated_at", since_iso)
            .execute()
        ).data or []
    except Exception as exc:
        logger.warning("keyword_auto_propose: lỗi đọc post_quick_review platform=%s: %s", platform, exc)
        return 0

    post_ids = list({str(r["post_id"]) for r in review_rows if r.get("post_id")})
    if not post_ids:
        return 0

    try:
        post_rows = execute_supabase_query(
            lambda: supabase.table(table).select("id, content").in_("id", post_ids).execute()
        ).data or []
    except Exception as exc:
        logger.warning("keyword_auto_propose: lỗi đọc nội dung bài ở bảng %s: %s", table, exc)
        return 0

    return sum(1 for row in post_rows if has_matching_keyword(row.get("content") or "", [phrase]))


def _already_covered(platform: str, phrase: str) -> bool:
    """True nếu `phrase` đã có trong `crawl_exclude_keywords` (active) hoặc đã có đề xuất
    pending/approved tương ứng - tránh tạo đề xuất trùng lặp."""
    from app.modules.all_platform.services.crawl_exclude_service import list_exclude_keywords

    norm_phrase = normalize_keyword_text(phrase)
    if not norm_phrase:
        return True

    active_keywords = list_exclude_keywords(platform=platform, status="active")
    if any(normalize_keyword_text(kw.get("keyword") or "") == norm_phrase for kw in active_keywords):
        return True

    supabase = get_supabase_client()
    try:
        proposal_rows = execute_supabase_query(
            lambda: supabase.table("crawl_keyword_proposals")
            .select("keyword, platform, status")
            .in_("status", ["pending", "approved"])
            .execute()
        ).data or []
    except Exception as exc:
        logger.warning("keyword_auto_propose: lỗi đọc crawl_keyword_proposals: %s", exc)
        return False

    for row in proposal_rows:
        row_platform = row.get("platform")
        if row_platform not in (None, platform):
            continue
        if normalize_keyword_text(row.get("keyword") or "") == norm_phrase:
            return True
    return False


def maybe_auto_propose_keyword(
    post_id: str,
    platform: str,
    content: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    """Gọi NGAY SAU KHI 1 bài được gắn tay 'khong-phu-hop' (update_evaluation/batch_reject).

    Không bao giờ raise - mọi lỗi chỉ log warning để không ảnh hưởng luồng đánh giá chính
    (đây là tính năng cộng thêm, không phải core flow).
    """
    try:
        text = content if content is not None else _fetch_post_content(post_id, platform)
        if not text:
            return None

        from app.modules.all_platform.services.crawl_exclude_service import create_proposal

        for phrase in extract_candidate_keywords(text)[:_MAX_CANDIDATES_TRIED]:
            if _already_covered(platform, phrase):
                continue
            occurrences = _count_rejected_posts_with_phrase(platform, phrase)
            if occurrences < _MIN_OCCURRENCES:
                continue

            proposal = create_proposal(
                {
                    "keyword": phrase,
                    "reason": (
                        f"Tự động đề xuất: cụm từ xuất hiện ở {occurrences} bài đã bị đánh giá "
                        f"'Chưa phù hợp' trong {_LOOKBACK_DAYS} ngày gần nhất."
                    ),
                    "source_post_id": post_id,
                    "platform": platform,
                },
                {"id": None},
            )
            logger.info(
                "keyword_auto_propose: tạo đề xuất keyword=%r platform=%s occurrences=%s post_id=%s",
                phrase,
                platform,
                occurrences,
                post_id,
            )
            return proposal
        return None
    except Exception as exc:
        logger.warning(
            "keyword_auto_propose: lỗi khi tự đề xuất từ khóa post_id=%s platform=%s: %s",
            post_id,
            platform,
            exc,
        )
        return None
