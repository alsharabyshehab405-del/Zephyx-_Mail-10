DO $migration$
BEGIN
  ALTER TABLE public.zephyx_invoices ADD COLUMN IF NOT EXISTS stripe_session text;
  CREATE UNIQUE INDEX IF NOT EXISTS zephyx_invoice_stripe_session ON public.zephyx_invoices(stripe_session) WHERE stripe_session IS NOT NULL;
  CREATE TABLE IF NOT EXISTS public.zephyx_stripe_events(event_id text PRIMARY KEY, processed_at timestamptz NOT NULL DEFAULT now());
END;
$migration$;
