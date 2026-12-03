CREATE TABLE zephyx_auto_renew (
  id uuid PRIMARY KEY,
  customer_id text NOT NULL REFERENCES users(id),
  plan_id uuid NOT NULL REFERENCES zephyx_plans(id),
  session_id text UNIQUE,
  subscription_id text UNIQUE,
  stripe_customer text,
  state text NOT NULL DEFAULT 'pending'
);
CREATE UNIQUE INDEX zephyx_auto_renew_current ON zephyx_auto_renew(customer_id)
  WHERE state NOT IN ('expired','canceled','incomplete_expired');
ALTER TABLE zephyx_invoices ADD COLUMN recurring_invoice_id text UNIQUE;
