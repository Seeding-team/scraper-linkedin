"""Lưu bài viết Threads cào bằng "Markee Seeding Extension" (lệnh MK_TH_CRAWL_*) vào bảng `threads_posts`.

Tính năng "Siêu Tốc Cào Dữ Liệu" cho Threads (tab "Seeding bên ngoài"), tương tự
luồng Facebook (`routers/extension_crawl.py`) nhưng Threads không có "group": extension
mở trang tìm kiếm threads.com/search?q=<từ khoá>, lấy bài từ JSON dữ liệu của trang
rồi gửi lên đây — mỗi request là kết quả của ĐÚNG 1 từ khoá.

Các bước lọc (chạy đồng bộ, router gọi qua `asyncio.to_thread`):
1. Chuẩn hoá + kiểm tra URL bài (chỉ nhận dạng https://www.threads.com/@user/post/code).
2. Bỏ bài trùng trong batch và bài đã có trong DB (dedupe theo post_url).
3. Bỏ bài cũ hơn `max_age_days` ngày (nếu có truyền) — search Threads trả cả bài cũ.
4. Xếp theo tương tác (comment*2 + like + share*3, giống công thức chọn bài của FB)
   rồi lấy tối đa `post_limit` bài.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.core.logger import get_logger
from app.core.supabase_client import get_supabase_client

logger = get_logger(__name__)

TABLE = "threads_posts"
DEFAULT_POST_LIMIT = 20
MAX_POST_LIMIT = 100

# threads.com (domain mới) và threads.net (domain cũ, vẫn redirect) — username Threads
# chỉ gồm chữ/số/dấu chấm/gạch dưới; shortcode bài gồm chữ/số/-/_.
_POST_URL_RE = re.compile(
    r"^https?://(?:www\.)?threads\.(?:com|net)/@([A-Za-z0-9._]+)/post/([A-Za-z0-9_-]+)",
    re.IGNORECASE,
)


def normalize_threads_post_url(url: Optional[str]) -> Optional[tuple[str, str, str]]:
    """Trả về (url_chuẩn, username, code) hoặc None nếu không phải URL bài Threads hợp lệ.

    Bỏ query string, hậu tố /media, /replies... để 1 bài chỉ có đúng 1 URL trong DB.
    """
    if not url:
        return None
    m = _POST_URL_RE.match(url.strip())
    if not m:
        return None
    username, code = m.group(1), m.group(2)
    return f"https://www.threads.com/@{username}/post/{code}", username, code


def _parse_post_time(raw: Any) -> Optional[datetime]:
    """Nhận ISO string (extension gửi) hoặc unix seconds/ms; trả datetime UTC hoặc None."""
    if raw is None or raw == "":
        return None
    try:
        now_utc = datetime.now(timezone.utc)
        if isinstance(raw, (int, float)):
            val = float(raw)
            if val > 1e12:
                val = val / 1000.0
            dt = datetime.fromtimestamp(val, tz=timezone.utc)
        else:
            text = str(raw).strip()
            if text.isdigit():
                val = float(text)
                if val > 1e12:
                    val = val / 1000.0
                dt = datetime.fromtimestamp(val, tz=timezone.utc)
            else:
                dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                dt = dt.astimezone(timezone.utc)
        # Chặn mốc thời gian rác (< 2023) hoặc lệch tương lai
        if dt.year < 2023:
            return None
        if dt > now_utc + timedelta(hours=2):
            return None
        if dt > now_utc:
            dt = now_utc
        return dt
    except (ValueError, OverflowError, OSError):
        return None


def _as_int(val: Any) -> int:
    try:
        return max(0, int(val or 0))
    except (TypeError, ValueError):
        return 0


def _engagement_score(p: dict) -> int:
    return p["comments"] * 2 + p["reactions"] + p["shares"] * 3


def _strip_accents(text: str) -> str:
    norm = unicodedata.normalize("NFD", text or "")
    no_acc = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    return no_acc.replace("đ", "d").replace("Đ", "D").lower()


def _is_comment_or_reply(raw: dict) -> bool:
    """Kiểm tra bài viết có phải là bình luận/reply hay không để loại bỏ triệt để."""
    if not raw or not isinstance(raw, dict):
        return False
    if raw.get("is_reply") is True:
        return True
    content = str(raw.get("content") or "").strip()
    if not content:
        return False
    # 1. Bắt đầu bằng mention @username (đặc trưng 100% của comment/reply trên Threads)
    if re.match(r"^@[A-Za-z0-9._]+", content):
        return True
    # 2. Bắt đầu bằng chỉ báo trả lời (Đang trả lời / Replying to / Trả lời)
    if re.match(r"^(?:đang trả lời|replying to|trả lời)\s+@?[A-Za-z0-9._]+", content, re.IGNORECASE):
        return True
    return False


def _content_matches_keyword(content: Optional[str], keyword: Optional[str]) -> bool:
    """Kiểm tra nội dung bài Threads có THỰC SỰ khớp chuẩn xác với từ khoá đang tìm hay không.
    BẮT BUỘC KHỚP CỤM TỪ (PHRASE MATCH): Từ khoá phải xuất hiện liền nhau trong bài viết.
    Tuyệt đối không bẻ từ đơn lẻ tránh cào sai từ khoá theo yêu cầu Master."""
    kw_clean = (keyword or "").strip().lower()
    if not kw_clean:
        return True
    text_lower = (content or "").strip().lower()
    if not text_lower:
        return False

    # 1. Khớp nguyên cụm từ có dấu
    if kw_clean in text_lower:
        return True

    # 2. Khớp nguyên cụm từ không dấu (hỗ trợ gõ tiếng Việt không dấu)
    kw_unaccent = _strip_accents(kw_clean)
    text_unaccent = _strip_accents(text_lower)
    if kw_unaccent and kw_unaccent in text_unaccent:
        return True

    return False


def save_threads_crawl_batch(
    *,
    posts: list[dict],
    keyword: Optional[str],
    id_member: Optional[str],
    post_limit: Optional[int],
    max_age_days: Optional[int],
) -> dict:
    supabase = get_supabase_client()
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()

    limit = post_limit if post_limit and post_limit > 0 else DEFAULT_POST_LIMIT
    limit = min(limit, MAX_POST_LIMIT)
    effective_max_age_days = max_age_days if (max_age_days and max_age_days > 0) else 7
    cutoff = now - timedelta(days=effective_max_age_days)

    # 1 + 2a. Chuẩn hoá, bỏ URL lạ + trùng trong batch
    candidates: dict[str, dict] = {}
    skipped_invalid = 0
    skipped_old = 0
    for raw in posts:
        norm = normalize_threads_post_url(raw.get("post_url"))
        if not norm:
            skipped_invalid += 1
            continue
        url, username, code = norm
        if url in candidates:
            continue

        # 2b-reply. LOẠI BỎ TRIỆT ĐỂ BÌNH LUẬN / COMMENT TRÊN THREADS
        if _is_comment_or_reply(raw):
            skipped_invalid += 1
            continue

        # 2c. Kiểm tra bài viết thực sự chứa từ khoá đã chọn (loại bài gợi ý/trending lệch từ khoá của Threads)
        if keyword and not _content_matches_keyword(raw.get("content"), keyword):
            skipped_invalid += 1
            continue

        # 2d. MASTER REQUIREMENT 2026-11-15: Riêng Threads, chỉ nhận bài viết tiếng Việt.
        # Bỏ qua và không lưu vào DB nếu bài viết là tiếng Anh hoặc tiếng nước khác.
        from app.modules.all_platform.services.threads_language_service import is_vietnamese_content
        if not is_vietnamese_content(raw.get("content") or ""):
            skipped_invalid += 1
            continue

        post_time = _parse_post_time(raw.get("post_time"))
        # 3. Lọc bài cũ: bài không rõ thời gian cũng bỏ khi có giới hạn ngày (không
        # chứng minh được là bài mới) — giống FB bỏ bài không có time.
        if cutoff is not None and (post_time is None or post_time < cutoff):
            skipped_old += 1
            continue

        username_from_payload = (raw.get("author_username") or "").strip().lstrip("@")
        author_username = username_from_payload or username
        images = [str(u) for u in (raw.get("image_urls") or []) if u][:10]

        candidates[url] = {
            "post_url": url,
            "post_code": code,
            "keyword": (keyword or "").strip() or None,
            "author_username": author_username,
            "author_name": (raw.get("author_name") or "").strip() or author_username,
            "author_url": f"https://www.threads.com/@{author_username}",
            "content": raw.get("content") or "",
            "post_time": post_time.isoformat() if post_time else None,
            "crawl_date": now_iso,
            "score": 0,
            "reactions": _as_int(raw.get("reactions")),
            "comments": _as_int(raw.get("comments")),
            "shares": _as_int(raw.get("shares")),
            "media_url": raw.get("media_url") or None,
            "image_urls": images,
            "id_member": id_member or None,
            "created_at": now_iso,
            "updated_at": now_iso,
        }

    # 2b. Bỏ bài đã có trong DB
    existing: set[str] = set()
    urls = list(candidates.keys())
    for i in range(0, len(urls), 100):
        chunk = urls[i : i + 100]
        res = supabase.table(TABLE).select("post_url").in_("post_url", chunk).execute()
        existing.update(r["post_url"] for r in (res.data or []) if r.get("post_url"))

    fresh = [p for url, p in candidates.items() if url not in existing]

    # 4. Ưu tiên bài mới đăng nhất (post_time giảm dần), cùng thời điểm thì ưu tiên tương tác cao
    fresh.sort(key=lambda p: (str(p.get("post_time") or ""), _engagement_score(p)), reverse=True)
    selected = fresh[:limit]

    # Master Mandate 2026-11-04: Khử trùng lặp nội dung bài viết Threads (Content Deduplication)
    from app.modules.all_platform.services.post_deduplication_service import filter_posts_by_unique_content
    selected, skipped_content_dups = filter_posts_by_unique_content(supabase, TABLE, selected)
    if skipped_content_dups > 0:
        logger.info(f'[DEDUPE-THREADS] Đã loại bỏ {skipped_content_dups} bài viết Threads do trùng nội dung content!')

    inserted_urls: list[str] = []
    if selected:
        # ignore_duplicates: 2 lần cào song song cùng tìm ra 1 bài -> lần sau bỏ qua
        # êm (ON CONFLICT DO NOTHING) thay vì lỗi cả batch vì UNIQUE(post_url).
        res = (
            supabase.table(TABLE)
            .upsert(selected, on_conflict="post_url", ignore_duplicates=True)
            .execute()
        )
        inserted_urls = [r["post_url"] for r in (res.data or []) if r.get("post_url")]
        inserted_rows = [
            {
                "id": r.get("id"),
                "content": r.get("content"),
                "post_url": r.get("post_url"),
                "author_name": r.get("author_name") or r.get("author_username"),
                "author_username": r.get("author_username"),
                "post_time": r.get("post_time"),
                "reactions": r.get("reactions") or 0,
                "comments": r.get("comments") or 0,
                "shares": r.get("shares") or 0,
            }
            for r in (res.data or [])
            if r.get("id")
        ]
    else:
        inserted_rows = []

    if inserted_rows:
        from app.modules.all_platform.services.crawl_exclude_service import (
            auto_reject_if_competitor,
            auto_reject_if_duplicate_of_rejected,
            auto_reject_if_excluded,
        )
        from app.modules.all_platform.services.crawl_exclude_source_service import (
            auto_reject_if_source_excluded,
        )

        for row in inserted_rows:
            try:
                auto_reject_if_excluded(
                    row.get("id"), "threads", row.get("content") or "", keyword or ""
                )
            except Exception as exc:
                logger.warning("[THREADS-EXT] auto_reject_if_excluded lỗi cho post_id=%s: %s", row.get("id"), exc)
            try:
                if row.get("author_username"):
                    auto_reject_if_source_excluded(row.get("id"), "threads", "author", row.get("author_username"))
            except Exception as exc:
                logger.warning("[THREADS-EXT] auto_reject_if_source_excluded lỗi cho post_id=%s: %s", row.get("id"), exc)
            try:
                auto_reject_if_competitor(row.get("id"), "threads", row.get("content") or "")
            except Exception as exc:
                logger.warning("[THREADS-EXT] auto_reject_if_competitor lỗi cho post_id=%s: %s", row.get("id"), exc)
            try:
                auto_reject_if_duplicate_of_rejected(row.get("id"), "threads", "threads_posts", row.get("content") or "")
            except Exception as exc:
                logger.warning("[THREADS-EXT] auto_reject_if_duplicate_of_rejected lỗi cho post_id=%s: %s", row.get("id"), exc)

    logger.info(
        "[THREADS-EXT] keyword=%r | nhận=%d | URL lạ=%d | cũ=%d | đã có=%d | mới=%d | lưu=%d (limit=%d)",
        keyword, len(posts), skipped_invalid, skipped_old, len(existing), len(fresh), len(inserted_urls), limit,
    )

    return {
        "success": True,
        "count": len(inserted_urls),
        "post_urls": inserted_urls,
        "received": len(posts),
        "skipped_invalid": skipped_invalid,
        "skipped_old": skipped_old,
        "skipped_existing": len(existing),
        # Noi bo - khong tra ve qua HTTP (router pop() ra truoc khi tra response cho
        # extension), dung de cham diem "tiem nang seeding" (LLM) chay nen sau khi luu.
        "_inserted_rows": inserted_rows,
    }
