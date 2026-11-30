-- Blacklist nguồn (nhóm/trang/tác giả/kênh) cho tính năng "bài không phù hợp thì chặn
-- bớt bài rác xuất hiện lại" (Phương án 4, tiếp nối 215_post_evaluation_and_crawl_keywords.sql
-- + 234_post_evaluation_auto_exclude_keyword.sql — Phương án 1, chặn theo TỪ KHÓA).
--
-- Cùng khuôn crawl_exclude_keywords/crawl_keyword_proposals, chỉ đổi đối tượng từ "từ khóa"
-- sang "nguồn": source_type = 'group' (facebook_groups.id / linkedin_groups.id),
-- 'author' (author_post.id, CHỈ khi định danh chắc chắn qua url_profile thật — không dùng
-- cho author_post.url_profile dạng fallback '__name__<ten>' vì có thể gộp nhầm 2 người
-- trùng tên, xem keyword_auto_propose_service.py/crawl_exclude_source_service.py),
-- 'channel' (youtube_posts.channel_id). Threads dùng source_type='author' với
-- source_id=author_username (định danh trực tiếp, không qua bảng author_post riêng).
--
-- Chỉ THÊM bảng mới, không đụng vào bảng/dữ liệu cũ nào — an toàn để áp trên DB dùng
-- chung dev + production.

CREATE TABLE IF NOT EXISTS public.crawl_exclude_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('group', 'author', 'channel')),
    source_id TEXT NOT NULL,
    source_label TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT crawl_exclude_sources_unique UNIQUE (platform, source_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_crawl_exclude_sources_status ON public.crawl_exclude_sources (status);
CREATE INDEX IF NOT EXISTS idx_crawl_exclude_sources_lookup ON public.crawl_exclude_sources (platform, source_type, source_id);

CREATE TABLE IF NOT EXISTS public.crawl_source_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    platform TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('group', 'author', 'channel')),
    source_id TEXT NOT NULL,
    source_label TEXT,
    reason TEXT,
    source_post_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    proposed_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
    reviewed_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crawl_source_proposals_status ON public.crawl_source_proposals (status);
CREATE INDEX IF NOT EXISTS idx_crawl_source_proposals_proposed_by ON public.crawl_source_proposals (proposed_by);

-- Row Level Security (RLS)
ALTER TABLE public.crawl_exclude_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crawl_exclude_sources_read_all ON public.crawl_exclude_sources;
CREATE POLICY crawl_exclude_sources_read_all ON public.crawl_exclude_sources
    FOR SELECT TO authenticated, anon USING (true);

ALTER TABLE public.crawl_source_proposals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS crawl_source_proposals_read_all ON public.crawl_source_proposals;
CREATE POLICY crawl_source_proposals_read_all ON public.crawl_source_proposals
    FOR SELECT TO authenticated, anon USING (true);

-- DB self-host grants (giống 215_post_evaluation_and_crawl_keywords.sql)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT ALL ON public.crawl_exclude_sources TO service_role;
        GRANT ALL ON public.crawl_source_proposals TO service_role;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        GRANT SELECT ON public.crawl_exclude_sources TO authenticated;
        GRANT SELECT ON public.crawl_source_proposals TO authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        GRANT SELECT ON public.crawl_exclude_sources TO anon;
        GRANT SELECT ON public.crawl_source_proposals TO anon;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
