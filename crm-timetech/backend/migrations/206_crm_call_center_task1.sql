-- Lead 360 + Call Center - Task 1: trang thai Call Center, ghi nhan cuoc goi, khai thac nhu cau.
--
-- CHI THEM (ADD COLUMN / CREATE TABLE IF NOT EXISTS), moi cot moi co gia tri mac dinh, KHONG
-- DROP / doi kieu / doi ten cot cu, chay 2 lan khong loi, tuong thich code cu dang chay:
--   * 10 trang thai Call Center TACH RIENG voi crm_leads.status (MQL/SQL/Nuoi duong/Khong dat chuan).
--     Cac cot cc_* khong nam trong danh sach cot cua trigger trg_crm_normalize_lead_status_122
--     (BEFORE INSERT OR UPDATE OF status, converted_deal_id) -> cap nhat cc_* khong bao gio kich hoat
--     rang buoc "SQL phai co deal" va KHONG tu doi MQL/SQL.
--   * crm_lead_calls: moi dong = 1 cuoc goi (ghi nhan thu cong; chua co tong dai). Chong dem trung
--     bang UNIQUE (instance, idempotency_key) va UNIQUE (lead_id, call_no).
--   * crm_cc_settings: cau hinh theo instance (khong hardcode nhan vien/team/chien dich).

-- 1) Trang thai Call Center hien hanh (moi Lead dung 1 trang thai) + co "khong lien he lai"
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_status TEXT NOT NULL DEFAULT 'new';
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_status_at TIMESTAMPTZ;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_call_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_next_call_at TIMESTAMPTZ;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_do_not_contact BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_dnc_cleared_at TIMESTAMPTZ;  -- leader go co 'khong lien he lai': cuoc goi DNC cu hon moc nay khong con tinh
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_discovery JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS source_detail JSONB NOT NULL DEFAULT '{}'::jsonb;
-- "Danh dau Sai so" (khong can ghi cuoc goi): moc + nguoi danh dau. Su kien sau cung (cuoc goi / danh dau) quyet dinh trang thai.
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_wrong_marked_at TIMESTAMPTZ;
ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS cc_wrong_marked_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crm_leads_cc_status_check' AND conrelid = 'public.crm_leads'::regclass
  ) THEN
    ALTER TABLE public.crm_leads ADD CONSTRAINT crm_leads_cc_status_check CHECK (cc_status IN (
      'new', 'no_answer', 'callback', 'hot', 'warm', 'cold', 'won', 'no_need', 'wrong_number', 'do_not_contact'
    )) NOT VALID;  -- NOT VALID: khong quet bang luc them (lock ACCESS EXCLUSIVE chi tich tac)
  END IF;
END $$;
ALTER TABLE public.crm_leads VALIDATE CONSTRAINT crm_leads_cc_status_check;  -- quet bang nhung KHONG chan doc/ghi

CREATE INDEX IF NOT EXISTS idx_crm_leads_cc_status ON public.crm_leads (instance, cc_status);
CREATE INDEX IF NOT EXISTS idx_crm_leads_cc_next_call ON public.crm_leads (instance, cc_next_call_at)
  WHERE cc_next_call_at IS NOT NULL;

COMMENT ON COLUMN public.crm_leads.cc_status IS
  'Trang thai Call Center (10 gia tri) - TACH RIENG voi status MQL/SQL/nuoi duong; khong tu doi status.';
COMMENT ON COLUMN public.crm_leads.cc_do_not_contact IS
  'true = khach yeu cau khong lien he lai: backend chan ghi cuoc goi/nhan tin moi.';

-- 2) Nhat ky cuoc goi (ghi nhan thu cong)
CREATE TABLE IF NOT EXISTS public.crm_lead_calls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  instance TEXT NOT NULL DEFAULT 'markee',
  lead_id UUID NOT NULL REFERENCES public.crm_leads(id) ON DELETE CASCADE,
  call_no INTEGER NOT NULL,
  called_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),     -- gio SERVER luc bam luu lan dau
  started_at TIMESTAMPTZ,                           -- luc nhan vien bam nut Goi (Task 4: canh bao mem "chua ghi nhan sau 5 phut")
  caller_id UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
  channel TEXT NOT NULL DEFAULT 'manual',           -- manual | (tong dai: them sau qua CallProvider)
  result TEXT NOT NULL,                             -- cung bo ma voi cc_status (tru 'new')
  note TEXT,
  callback_at TIMESTAMPTZ,                          -- hen goi lai
  discovery JSONB NOT NULL DEFAULT '{}'::jsonb,     -- cong ty / linh vuc / nhu cau / mong muon
  idempotency_key TEXT,
  edited_at TIMESTAMPTZ,
  edited_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Bang co the da duoc tao boi ban nhap truoc cua migration nay -> dam bao cot started_at luon co (chay lai an toan)
ALTER TABLE public.crm_lead_calls ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'crm_lead_calls_result_check' AND conrelid = 'public.crm_lead_calls'::regclass
  ) THEN
    ALTER TABLE public.crm_lead_calls ADD CONSTRAINT crm_lead_calls_result_check CHECK (result IN (
      'no_answer', 'callback', 'hot', 'warm', 'cold', 'won', 'no_need', 'wrong_number', 'do_not_contact'
    ));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_lead_calls_idem
  ON public.crm_lead_calls (instance, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_lead_calls_lead_callno
  ON public.crm_lead_calls (lead_id, call_no);
CREATE INDEX IF NOT EXISTS idx_crm_lead_calls_lead_time
  ON public.crm_lead_calls (lead_id, called_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_lead_calls_caller
  ON public.crm_lead_calls (lead_id, caller_id);

ALTER TABLE public.crm_lead_calls ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='crm_lead_calls' AND policyname='crm_lead_calls_authenticated_read') THEN
    CREATE POLICY crm_lead_calls_authenticated_read ON public.crm_lead_calls
      FOR SELECT TO authenticated USING (true);
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='crm_lead_calls' AND policyname='crm_lead_calls_service_write') THEN
    CREATE POLICY crm_lead_calls_service_write ON public.crm_lead_calls
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

COMMENT ON TABLE public.crm_lead_calls IS
  'Nhat ky cuoc goi Call Center cua Lead (ghi nhan thu cong). Sua sau cua so call_edit_window_minutes (mac dinh 1440 = 24h) chi truong nhom/leader/admin va co ghi crm_lead_activity_log.';

-- 3) Cau hinh Call Center theo instance (key/value) - doc qua service, co gia tri mac dinh trong code
CREATE TABLE IF NOT EXISTS public.crm_cc_settings (
  instance TEXT NOT NULL DEFAULT 'markee',
  key TEXT NOT NULL,
  value JSONB NOT NULL DEFAULT 'null'::jsonb,
  updated_by UUID REFERENCES public.app_users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (instance, key)
);

ALTER TABLE public.crm_cc_settings ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='crm_cc_settings' AND policyname='crm_cc_settings_authenticated_read') THEN
    CREATE POLICY crm_cc_settings_authenticated_read ON public.crm_cc_settings
      FOR SELECT TO authenticated USING (true);
  END IF;
END $$;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='crm_cc_settings' AND policyname='crm_cc_settings_service_write') THEN
    CREATE POLICY crm_cc_settings_service_write ON public.crm_cc_settings
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

COMMENT ON TABLE public.crm_cc_settings IS
  'Cau hinh Call Center (moi khoa deu co mac dinh trong code): call_center_team_ids (rong), call_edit_window_minutes (1440), call_note_min_length (10), call_note_required_results, call_callback_required_results, need_options, message_adapter (dry_run | zalo; mac dinh dry_run), zalo_account_id, zalo_allowlist_only (true), zalo_allowlist ([]), zalo_max_per_minute (5), zalo_max_per_hour (60), ...';

-- Yeu cau PostgREST/Supabase nap lai schema de thay cot/bang moi ngay (khong anh huong du lieu)
NOTIFY pgrst, 'reload schema';
