"""Service handling Crawl Exclude Sources (blacklist nhóm/trang/tác giả/kênh) & Proposals.

Phương án 4 (tiếp nối `crawl_exclude_service.py` - Phương án 1, chặn theo TỪ KHÓA): thay vì
chỉ chặn bài rác theo nội dung, module này chặn NGAY TỪ NGUỒN PHÁT SINH khi nguồn đó (nhóm
Facebook/LinkedIn, tác giả Facebook/Threads định danh chắc chắn, hoặc kênh YouTube) đã có đủ
bài bị đánh giá thủ công "khong-phu-hop" - cùng khuôn `crawl_exclude_keywords`/
`crawl_keyword_proposals`, chỉ đổi đối tượng loại trừ.

QUAN TRỌNG - "author" chỉ dùng khi định danh CHẮC CHẮN: Facebook `author_post.url_profile`
có thể là URL profile thật (chắc chắn đúng người) HOẶC khóa fallback dạng
`__name__<tên>` khi bài không có URL tác giả (xem `post_ingest_service.py` mục "Resolve or
create authors") - fallback này CHỈ gộp theo TÊN, dễ nhầm 2 người trùng tên, nên KHÔNG bao
giờ dùng làm `source_id` loại trừ ở đây (xem `_is_reliable_author_post` bên dưới).
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from app.core.supabase_client import execute_supabase_query, get_supabase_client

logger = logging.getLogger(__name__)

EXCLUDE_SOURCE_COLUMNS = (
    "id, platform, source_type, source_id, source_label, status, created_by, created_at, updated_at"
)
SOURCE_PROPOSAL_COLUMNS = (
    "id, platform, source_type, source_id, source_label, reason, source_post_id, status, "
    "proposed_by, reviewed_by, reviewed_at, created_at, updated_at"
)

_MIN_OCCURRENCES = 2  # bài "khong-phu-hop" khác nhau cùng 1 nguồn, trong _LOOKBACK_DAYS gần nhất
_LOOKBACK_DAYS = 30

_POST_TABLE_BY_PLATFORM = {
    "facebook": "facebook_posts",
    "linkedin": "linkedin_posts",
    "threads": "threads_posts",
    "youtube": "youtube_posts",
}

# ── Cache TTL 60s cho danh sách nguồn loại trừ (giống crawl_exclude_service) ────────────
_SOURCES_CACHE_TTL_SECONDS = 60.0
_SOURCES_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def clear_exclude_sources_cache() -> None:
    _SOURCES_CACHE.clear()


def list_exclude_sources(
    platform: Optional[str] = None,
    source_type: Optional[str] = None,
    status: Optional[str] = "active",
) -> list[dict[str, Any]]:
    """Lấy danh sách nguồn loại trừ (có cache TTL 60s)."""
    cache_key = f"{platform or 'all'}:{source_type or 'all'}:{status or 'all'}"
    now = time.monotonic()
    cached = _SOURCES_CACHE.get(cache_key)
    if cached and cached[0] > now:
        return cached[1]

    supabase = get_supabase_client()
    query = supabase.table("crawl_exclude_sources").select(EXCLUDE_SOURCE_COLUMNS)
    if status:
        query = query.eq("status", status)
    if platform:
        query = query.eq("platform", platform)
    if source_type:
        query = query.eq("source_type", source_type)

    res = execute_supabase_query(lambda: query.order("created_at", desc=True).execute())
    data = res.data or []

    _SOURCES_CACHE[cache_key] = (now + _SOURCES_CACHE_TTL_SECONDS, data)
    return data


def is_source_excluded(platform: str, source_type: str, source_id: str) -> bool:
    if not source_id:
        return False
    active = list_exclude_sources(platform=platform, source_type=source_type, status="active")
    return any(str(row.get("source_id")) == str(source_id) for row in active)


def create_exclude_source(payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    """Thêm 1 nguồn loại trừ mới (Admin/Leader)."""
    platform = str(payload.get("platform") or "").strip()
    source_type = str(payload.get("source_type") or "").strip()
    source_id = str(payload.get("source_id") or "").strip()
    if not platform or source_type not in ("group", "author", "channel") or not source_id:
        raise ValueError("platform, source_type (group/author/channel) và source_id là bắt buộc.")

    supabase = get_supabase_client()
    data = {
        "platform": platform,
        "source_type": source_type,
        "source_id": source_id,
        "source_label": payload.get("source_label"),
        "status": payload.get("status") or "active",
        "created_by": user.get("id"),
    }

    res = execute_supabase_query(
        lambda: supabase.table("crawl_exclude_sources")
        .upsert(data, on_conflict="platform,source_type,source_id")
        .execute()
    )
    clear_exclude_sources_cache()
    return res.data[0] if res.data else {}


def delete_exclude_source(source_row_id: str, user: dict[str, Any]) -> dict[str, Any]:
    """Xóa 1 nguồn loại trừ (chỉ Admin)."""
    del user
    supabase = get_supabase_client()
    res = execute_supabase_query(
        lambda: supabase.table("crawl_exclude_sources").delete().eq("id", source_row_id).execute()
    )
    clear_exclude_sources_cache()
    return {"deleted": len(res.data) if res.data else 1}


# ── Source Proposals (Đề xuất loại trừ nguồn) ───────────────────────────────────────────


def create_source_proposal(payload: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
    platform = str(payload.get("platform") or "").strip()
    source_type = str(payload.get("source_type") or "").strip()
    source_id = str(payload.get("source_id") or "").strip()
    if not platform or source_type not in ("group", "author", "channel") or not source_id:
        raise ValueError("platform, source_type (group/author/channel) và source_id là bắt buộc.")

    supabase = get_supabase_client()
    data = {
        "platform": platform,
        "source_type": source_type,
        "source_id": source_id,
        "source_label": payload.get("source_label"),
        "reason": payload.get("reason"),
        "source_post_id": payload.get("source_post_id"),
        "status": "pending",
        "proposed_by": user.get("id"),
    }
    res = execute_supabase_query(
        lambda: supabase.table("crawl_source_proposals").insert(data).execute()
    )
    return res.data[0] if res.data else {}


def list_source_proposals(status: Optional[str] = "pending") -> list[dict[str, Any]]:
    supabase = get_supabase_client()
    query = supabase.table("crawl_source_proposals").select(
        f"{SOURCE_PROPOSAL_COLUMNS}, app_users!proposed_by(name, email)"
    )
    if status:
        query = query.eq("status", status)

    res = execute_supabase_query(lambda: query.order("created_at", desc=True).execute())
    rows = res.data or []
    for r in rows:
        proposer = r.pop("app_users", None) or {}
        r["proposer_name"] = proposer.get("name") or proposer.get("email") or "Hệ thống (tự động)"
        # Backfill hiển thị cho đề xuất cũ tạo TRƯỚC khi có _fetch_group_name() (source_label
        # lưu NULL) - tra tên nhóm ngay lúc list, không sửa dữ liệu gốc trong DB.
        if r.get("source_type") == "group" and not r.get("source_label"):
            r["source_label"] = _fetch_group_name(r.get("platform"), r.get("source_id"))
    return rows


def approve_source_proposal(proposal_id: str, user: dict[str, Any]) -> dict[str, Any]:
    supabase = get_supabase_client()
    user_id = user.get("id")
    now_iso = datetime.now(timezone.utc).isoformat()

    prop_res = execute_supabase_query(
        lambda: supabase.table("crawl_source_proposals")
        .select("*")
        .eq("id", proposal_id)
        .maybe_single()
        .execute()
    )
    proposal = prop_res.data if prop_res else None
    if not proposal:
        raise ValueError("Không tìm thấy đề xuất.")

    execute_supabase_query(
        lambda: supabase.table("crawl_source_proposals")
        .update({"status": "approved", "reviewed_by": user_id, "reviewed_at": now_iso, "updated_at": now_iso})
        .eq("id", proposal_id)
        .execute()
    )

    source_label = proposal.get("source_label")
    if proposal.get("source_type") == "group" and not source_label:
        # Đề xuất cũ tạo TRƯỚC khi có _fetch_group_name() (source_label lưu NULL) - tra lại
        # tên nhóm ngay lúc duyệt để danh sách "Đang hoạt động" không hiện UUID thô.
        source_label = _fetch_group_name(proposal.get("platform"), proposal.get("source_id"))

    created_source = create_exclude_source(
        {
            "platform": proposal.get("platform"),
            "source_type": proposal.get("source_type"),
            "source_id": proposal.get("source_id"),
            "source_label": source_label,
            "status": "active",
        },
        user,
    )

    return {"proposal_id": proposal_id, "status": "approved", "created_source": created_source}


def reject_source_proposal(proposal_id: str, reason: Optional[str], user: dict[str, Any]) -> dict[str, Any]:
    supabase = get_supabase_client()
    user_id = user.get("id")
    now_iso = datetime.now(timezone.utc).isoformat()

    res = execute_supabase_query(
        lambda: supabase.table("crawl_source_proposals")
        .update(
            {
                "status": "rejected",
                "reason": reason or "Không phù hợp",
                "reviewed_by": user_id,
                "reviewed_at": now_iso,
                "updated_at": now_iso,
            }
        )
        .eq("id", proposal_id)
        .execute()
    )
    return res.data[0] if res.data else {"id": proposal_id, "status": "rejected"}


def bulk_approve_source_proposals(proposal_ids: list[str], user: dict[str, Any]) -> dict[str, Any]:
    if not proposal_ids:
        return {"approved_count": 0, "message": "Danh sách rỗng."}

    approved, failed = [], []
    for pid in proposal_ids:
        try:
            approved.append(approve_source_proposal(pid, user))
        except Exception as exc:
            failed.append({"id": pid, "error": str(exc)})

    return {"approved_count": len(approved), "failed_count": len(failed), "failed": failed}


# ── Tự động loại trừ bài MỚI cào từ nguồn đã bị chặn (hook ở tầng ingest) ───────────────


def auto_reject_if_source_excluded(
    post_id: str,
    platform: str,
    source_type: str,
    source_id: Optional[str],
) -> Optional[dict[str, Any]]:
    """Tự động gắn 'khong-phu-hop' cho bài MỚI CÀO nếu nguồn (nhóm/tác giả/kênh) của nó
    đang bị loại trừ - gọi ngay sau khi insert bài thành công ở tầng ingest, cùng vị trí
    với `crawl_exclude_service.auto_reject_if_excluded()` (từ khóa)."""
    if not source_id or not is_source_excluded(platform, source_type, source_id):
        return None

    from app.modules.all_platform.services.crawl_exclude_service import _apply_auto_not_suitable
    from app.modules.all_platform.services.post_evaluation_service import get_review

    review = get_review(post_id, platform)
    return _apply_auto_not_suitable(
        post_id,
        platform,
        review,
        reason=f"Tự động loại trừ do nguồn ({source_type}={source_id}) đã bị chặn.",
        action_type="auto_exclude_source",
        log_extra={"source_type": source_type, "source_id": source_id},
    )


# ── Tự động đề xuất loại trừ NGUỒN khi đủ bài "khong-phu-hop" (hook ở post_evaluation) ──


def _already_covered(platform: str, source_type: str, source_id: str) -> bool:
    if is_source_excluded(platform, source_type, source_id):
        return True

    supabase = get_supabase_client()
    try:
        rows = execute_supabase_query(
            lambda: supabase.table("crawl_source_proposals")
            .select("platform, source_type, source_id, status")
            .in_("status", ["pending", "approved"])
            .eq("platform", platform)
            .eq("source_type", source_type)
            .eq("source_id", source_id)
            .execute()
        ).data or []
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc crawl_source_proposals: %s", exc)
        return False
    return len(rows) > 0


def _count_rejected_posts_from_source(
    platform: str,
    table: str,
    source_column: str,
    source_id: str,
) -> int:
    """Đếm số bài KHÁC NHAU từ đúng nguồn này đang có `evaluation_code='khong-phu-hop'`
    trong `_LOOKBACK_DAYS` ngày gần nhất. Không có JOIN SQL thật qua PostgREST nên lấy
    riêng 2 danh sách id rồi giao nhau bằng Python (cùng kỹ thuật với
    `post_call_result_service._get_suitable_post_ids`)."""
    supabase = get_supabase_client()
    since_iso = (datetime.now(timezone.utc) - timedelta(days=_LOOKBACK_DAYS)).isoformat()

    try:
        source_post_rows = execute_supabase_query(
            lambda: supabase.table(table).select("id").eq(source_column, source_id).execute()
        ).data or []
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc bài theo nguồn ở bảng %s: %s", table, exc)
        return 0
    source_post_ids = {str(r["id"]) for r in source_post_rows if r.get("id")}
    if not source_post_ids:
        return 0

    try:
        rejected_rows = execute_supabase_query(
            lambda: supabase.table("post_quick_review")
            .select("post_id")
            .eq("platform", platform)
            .eq("evaluation_code", "khong-phu-hop")
            .gte("evaluated_at", since_iso)
            .execute()
        ).data or []
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc post_quick_review platform=%s: %s", platform, exc)
        return 0
    rejected_ids = {str(r["post_id"]) for r in rejected_rows if r.get("post_id")}

    return len(source_post_ids & rejected_ids)


def _is_reliable_author_post(author_post_id: Optional[str]) -> tuple[bool, Optional[str]]:
    """True + tên hiển thị nếu `author_post_id` có `url_profile` là URL thật (đáng tin cậy
    để loại trừ theo tác giả) - False nếu url_profile là khóa fallback `__name__<tên>`
    (gộp theo tên, có thể nhầm 2 người trùng tên - xem docstring module)."""
    if not author_post_id:
        return False, None
    supabase = get_supabase_client()
    try:
        res = execute_supabase_query(
            lambda: supabase.table("author_post")
            .select("name, url_profile")
            .eq("id", author_post_id)
            .maybe_single()
            .execute()
        )
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc author_post id=%s: %s", author_post_id, exc)
        return False, None
    row = res.data if res else None
    if not row:
        return False, None
    url_profile = str(row.get("url_profile") or "")
    if not url_profile or url_profile.startswith("__name__"):
        return False, None
    return True, row.get("name")


_GROUP_TABLE_BY_PLATFORM = {
    "facebook": "facebook_groups",
    "linkedin": "linkedin_groups",
}


def _fetch_group_name(platform: str, group_id: Optional[str]) -> Optional[str]:
    """Tên nhóm (facebook_groups/linkedin_groups.group_name) dùng làm source_label khi đề
    xuất loại trừ nhóm - để UI hiện tên nhóm dễ nhận biết thay vì UUID thô."""
    table = _GROUP_TABLE_BY_PLATFORM.get(platform)
    if not table or not group_id:
        return None
    supabase = get_supabase_client()
    try:
        res = execute_supabase_query(
            lambda: supabase.table(table).select("group_name").eq("id", group_id).maybe_single().execute()
        )
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc tên nhóm %s id=%s: %s", table, group_id, exc)
        return None
    row = res.data if res else None
    return row.get("group_name") if row else None


def _resolve_source_candidates(post_id: str, platform: str) -> list[dict[str, Any]]:
    """Lấy danh sách (source_type, source_id, source_label, post_table, source_column) ứng
    viên loại trừ cho 1 bài - CHỈ gồm nguồn định danh CHẮC CHẮN (bỏ qua Facebook author
    fallback theo tên)."""
    table = _POST_TABLE_BY_PLATFORM.get(platform)
    if not table:
        return []

    supabase = get_supabase_client()
    select_cols = {
        "facebook": "group_id, id_author",
        "linkedin": "id_group",
        "threads": "author_username",
        "youtube": "channel_id",
    }.get(platform)
    if not select_cols:
        return []

    try:
        res = execute_supabase_query(
            lambda: supabase.table(table).select(select_cols).eq("id", post_id).maybe_single().execute()
        )
    except Exception as exc:
        logger.warning("crawl_exclude_source: lỗi đọc nguồn post_id=%s platform=%s: %s", post_id, platform, exc)
        return []
    row = res.data if res else None
    if not row:
        return []

    candidates: list[dict[str, Any]] = []

    if platform == "facebook":
        if row.get("group_id"):
            candidates.append(
                {"source_type": "group", "source_id": str(row["group_id"]),
                 "source_label": _fetch_group_name("facebook", row["group_id"]),
                 "table": table, "source_column": "group_id"}
            )
        if row.get("id_author"):
            reliable, name = _is_reliable_author_post(row["id_author"])
            if reliable:
                candidates.append(
                    {"source_type": "author", "source_id": str(row["id_author"]), "source_label": name,
                     "table": table, "source_column": "id_author"}
                )
    elif platform == "linkedin":
        if row.get("id_group"):
            candidates.append(
                {"source_type": "group", "source_id": str(row["id_group"]),
                 "source_label": _fetch_group_name("linkedin", row["id_group"]),
                 "table": table, "source_column": "id_group"}
            )
    elif platform == "threads":
        if row.get("author_username"):
            candidates.append(
                {"source_type": "author", "source_id": str(row["author_username"]),
                 "source_label": row["author_username"], "table": table, "source_column": "author_username"}
            )
    elif platform == "youtube":
        if row.get("channel_id"):
            candidates.append(
                {"source_type": "channel", "source_id": str(row["channel_id"]), "source_label": None,
                 "table": table, "source_column": "channel_id"}
            )

    return candidates


def maybe_auto_propose_source_exclusion(post_id: str, platform: str) -> list[dict[str, Any]]:
    """Gọi NGAY SAU KHI 1 bài được gắn tay 'khong-phu-hop' (update_evaluation/batch_reject).

    Với mỗi nguồn định danh chắc chắn của bài đó (nhóm/tác giả/kênh), nếu nguồn đó đã có
    >= `_MIN_OCCURRENCES` bài khác nhau bị 'khong-phu-hop' trong `_LOOKBACK_DAYS` ngày gần
    nhất thì tự tạo 1 đề xuất loại trừ nguồn (status='pending', vẫn cần Admin/Leader duyệt).
    Không bao giờ raise - mọi lỗi chỉ log warning.
    """
    created: list[dict[str, Any]] = []
    try:
        candidates = _resolve_source_candidates(post_id, platform)
        for cand in candidates:
            source_type = cand["source_type"]
            source_id = cand["source_id"]
            if _already_covered(platform, source_type, source_id):
                continue

            occurrences = _count_rejected_posts_from_source(
                platform, cand["table"], cand["source_column"], source_id
            )
            if occurrences < _MIN_OCCURRENCES:
                continue

            proposal = create_source_proposal(
                {
                    "platform": platform,
                    "source_type": source_type,
                    "source_id": source_id,
                    "source_label": cand.get("source_label"),
                    "reason": (
                        f"Tự động đề xuất: nguồn này có {occurrences} bài đã bị đánh giá "
                        f"'Chưa phù hợp' trong {_LOOKBACK_DAYS} ngày gần nhất."
                    ),
                    "source_post_id": post_id,
                },
                {"id": None},
            )
            logger.info(
                "crawl_exclude_source: tạo đề xuất platform=%s source_type=%s source_id=%s occurrences=%s post_id=%s",
                platform,
                source_type,
                source_id,
                occurrences,
                post_id,
            )
            created.append(proposal)
        return created
    except Exception as exc:
        logger.warning(
            "crawl_exclude_source: lỗi khi tự đề xuất loại trừ nguồn post_id=%s platform=%s: %s",
            post_id,
            platform,
            exc,
        )
        return created
