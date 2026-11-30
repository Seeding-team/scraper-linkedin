-- Migration 242: Mo rong whitelist action_type cua post_evaluation_history de ho tro tu
-- dong gan 'khong-phu-hop' cho bai MOI cao tu 1 NGUON (nhom/tac gia/kenh) da bi loai tru
-- (xem crawl_exclude_source_service.auto_reject_if_source_excluded(), hook o
-- post_ingest_service.py va 5 service ingest khac - Phuong an 4, 241_crawl_exclude_sources.sql).
--
-- CHECK constraint truoc (migration 240) chi cho phep
-- ('manual', 'batch_reject', 'undo', 'auto_contact_signal', 'auto_exclude_keyword',
-- 'auto_exclude_low_score', 'auto_exclude_null_score_backlog') - insert 'auto_exclude_source'
-- se bi chan neu khong noi rong truoc (phat hien qua test tich hop thuc te voi
-- Postgres+PostgREST, khong phai doc code suy doan).

ALTER TABLE public.post_evaluation_history
    DROP CONSTRAINT IF EXISTS post_evaluation_history_action_type_check,
    ADD CONSTRAINT post_evaluation_history_action_type_check CHECK (
        action_type IN (
            'manual', 'batch_reject', 'undo', 'auto_contact_signal', 'auto_exclude_keyword',
            'auto_exclude_low_score', 'auto_exclude_null_score_backlog', 'auto_exclude_source'
        )
    );
