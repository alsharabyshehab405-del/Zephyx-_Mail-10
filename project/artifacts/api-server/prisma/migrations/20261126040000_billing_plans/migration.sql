BEGIN;
CREATE TABLE IF NOT EXISTS zephyx_plans (
 id uuid PRIMARY KEY, name text NOT NULL, currency text NOT NULL,
 amount_minor integer NOT NULL CHECK(amount_minor>0), months integer NOT NULL CHECK(months IN (1,12)),
 created_by text NOT NULL REFERENCES users(id), available boolean NOT NULL DEFAULT true
);
ALTER TABLE zephyx_invoices ADD COLUMN IF NOT EXISTS plan_id uuid REFERENCES zephyx_plans(id);
CREATE UNIQUE INDEX IF NOT EXISTS zephyx_one_pending_plan ON zephyx_invoices(customer_id)
 WHERE plan_id IS NOT NULL AND status='open';
CREATE TABLE IF NOT EXISTS zephyx_invoice_events (
 event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 invoice_id uuid NOT NULL REFERENCES zephyx_invoices(id), actor text REFERENCES users(id),
 status text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION zephyx_record_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
   INSERT INTO zephyx_invoice_events(invoice_id,actor,status)
   VALUES(NEW.id, COALESCE(NEW.settled_by,NEW.issued_by), NEW.status);
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS zephyx_invoice_event ON zephyx_invoices;
CREATE TRIGGER zephyx_invoice_event AFTER INSERT OR UPDATE OF status ON zephyx_invoices
 FOR EACH ROW EXECUTE FUNCTION zephyx_record_event();
COMMIT;
