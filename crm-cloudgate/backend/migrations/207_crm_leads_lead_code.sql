-- Ma Lead rieng (LD0001, LD0152...): ngan, so thu tu lien tuc theo thu tu tao, RIENG voi ma lien he (LHxxxxxx).
-- Luc tao Lead DB tu sinh (DEFAULT tu sequence). TOAN BO Lead dang co (chua co ma) duoc danh so bu theo
-- created_at, id. Chay lai nhieu lan khong loi, khong danh so lai Lead da co ma.
-- Luu y: 1 DB dung chung nhieu workspace (instance) nen so thu tu chung toan DB; moi workspace co the thay so nhay coc.
CREATE SEQUENCE IF NOT EXISTS public.crm_lead_code_seq;

-- LD + toi thieu 4 so; tu dai ra khi qua 9999 (lpad() se CAT bot ky tu, nen khong dung truc tiep).
CREATE OR REPLACE FUNCTION public.fn_crm_lead_code(n BIGINT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT 'LD' || CASE WHEN n < 10000 THEN lpad(n::text, 4, '0') ELSE n::text END
$$;

ALTER TABLE public.crm_leads ADD COLUMN IF NOT EXISTS lead_code TEXT;

-- 1) Backfill Lead cu (chua co ma) theo created_at, id.
DO $$
DECLARE
  base BIGINT;
BEGIN
  SELECT COALESCE(MAX(NULLIF(regexp_replace(lead_code, '\D', '', 'g'), '')::BIGINT), 0) INTO base
  FROM public.crm_leads WHERE lead_code IS NOT NULL;

  UPDATE public.crm_leads l
  SET lead_code = public.fn_crm_lead_code(base + x.rn)
  FROM (
    SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn
    FROM public.crm_leads WHERE lead_code IS NULL
  ) x
  WHERE l.id = x.id;

  -- Dua sequence len tren so lon nhat de Lead moi khong trung (khong ha sequence neu da cao hon).
  PERFORM setval('public.crm_lead_code_seq', GREATEST(
    (SELECT last_value FROM public.crm_lead_code_seq),
    (SELECT COALESCE(MAX(NULLIF(regexp_replace(lead_code, '\D', '', 'g'), '')::BIGINT), 0) FROM public.crm_leads),
    1));
END $$;

-- 2) Tu day Lead moi tu nhan ma.
ALTER TABLE public.crm_leads
  ALTER COLUMN lead_code SET DEFAULT public.fn_crm_lead_code(nextval('public.crm_lead_code_seq'));

-- 3) Dien bu Lead duoc tao trong luc dang chay buoc 1 (chua kip co default) - neu co.
UPDATE public.crm_leads SET lead_code = public.fn_crm_lead_code(nextval('public.crm_lead_code_seq'))
WHERE lead_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS crm_leads_lead_code_unique
  ON public.crm_leads (lead_code) WHERE lead_code IS NOT NULL;
