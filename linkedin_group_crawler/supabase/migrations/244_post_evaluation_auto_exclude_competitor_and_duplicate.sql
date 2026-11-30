-- Migration 244: Mo rong whitelist action_type cua post_evaluation_history de ho tro 2 co
-- che tu dong gan 'khong-phu-hop' moi (Phuong an 2 va 3, tiep noi Phuong an 1/4 da lam o
-- 234/241/242):
--   - 'auto_exclude_competitor': phat hien nhanh (regex, khong ton API AI) bai dang chao
--     moi dich vu / tim khach cua doi thu ngay luc cao, dung chung heuristic
--     is_obvious_competitor_seller() voi "Loc sach bai doi thu" + lead_score_service.py,
--     nhung CHI GAN NHAN (khong xoa) va chay duoc tren CA 6 diem ingest (bao gom YouTube
--     va nhanh LinkedIn khong qua Extension - 2 noi truoc gio chua co buoc loc doi thu nao).
--   - 'auto_exclude_duplicate_content': noi dung (chuan hoa) trung voi 1 bai KHAC da tung
--     bi danh gia 'khong-phu-hop' trong cung platform (xem crawl_exclude_service.
--     auto_reject_if_duplicate_of_rejected()) - bat truong hop bai rac dang lai voi URL
--     moi ma filter_posts_by_unique_content() (chi so khop voi noi dung dang co trong bang,
--     khong phan biet da danh gia hay chua, va gioi han quet 1500 dong gan nhat) co the bo lot.
--
-- CHECK constraint truoc (migration 242) chi cho phep
-- ('manual', 'batch_reject', 'undo', 'auto_contact_signal', 'auto_exclude_keyword',
-- 'auto_exclude_low_score', 'auto_exclude_null_score_backlog', 'auto_exclude_source').

ALTER TABLE public.post_evaluation_history
    DROP CONSTRAINT IF EXISTS post_evaluation_history_action_type_check,
    ADD CONSTRAINT post_evaluation_history_action_type_check CHECK (
        action_type IN (
            'manual', 'batch_reject', 'undo', 'auto_contact_signal', 'auto_exclude_keyword',
            'auto_exclude_low_score', 'auto_exclude_null_score_backlog', 'auto_exclude_source',
            'auto_exclude_competitor', 'auto_exclude_duplicate_content'
        )
    );
