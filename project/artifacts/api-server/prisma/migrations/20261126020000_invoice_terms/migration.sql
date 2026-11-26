ALTER TABLE public.zephyx_invoices
  ADD COLUMN IF NOT EXISTS term_months integer NOT NULL DEFAULT 0 CHECK (term_months IN (0,1,12)),
  ADD COLUMN IF NOT EXISTS service_start date,
  ADD COLUMN IF NOT EXISTS due_date date;
