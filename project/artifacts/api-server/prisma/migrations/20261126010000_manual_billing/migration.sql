CREATE TABLE IF NOT EXISTS zephyx_invoices (
 id uuid PRIMARY KEY,
 customer_id text NOT NULL REFERENCES users(id),
 issued_by text NOT NULL REFERENCES users(id),
 description text NOT NULL,
 currency text NOT NULL CHECK (currency IN ('USD','SAR','YER')),
 amount_minor integer NOT NULL CHECK (amount_minor > 0),
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
 created_at timestamptz NOT NULL DEFAULT now(),
 settled_at timestamptz,
 settled_by text REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS zephyx_invoices_customer_date ON zephyx_invoices(customer_id, created_at DESC);
