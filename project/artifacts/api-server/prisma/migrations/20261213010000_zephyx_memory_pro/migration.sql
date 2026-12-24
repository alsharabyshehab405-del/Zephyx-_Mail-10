BEGIN;
CREATE TABLE IF NOT EXISTS zephyx_contacts (
  id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(150) NOT NULL, email varchar(254) NOT NULL, phone varchar(40) NOT NULL DEFAULT '',
  CONSTRAINT zephyx_contact_email UNIQUE(user_id,email)
);
CREATE TABLE IF NOT EXISTS zephyx_folder_parents (
  child_id text PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
  parent_id text NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  CONSTRAINT zephyx_distinct_parent CHECK (child_id <> parent_id)
);
CREATE INDEX IF NOT EXISTS zephyx_parent_idx ON zephyx_folder_parents(parent_id);
CREATE TABLE IF NOT EXISTS zephyx_memory_settings (
 user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false, preflight boolean NOT NULL DEFAULT false,
 hours integer NOT NULL DEFAULT 0 CHECK(hours IN (0,24,48,72,168)),
 locale text NOT NULL, utc_offset integer NOT NULL, revision text NOT NULL,
 consent_at timestamptz, reminders_from timestamptz, lease_until timestamptz,
 last_run timestamptz, last_error boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS zephyx_memory_scan (
 user_id text NOT NULL REFERENCES zephyx_memory_settings(user_id) ON DELETE CASCADE,
 email_id text NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
 retry_at timestamptz, PRIMARY KEY(user_id,email_id)
);
CREATE TABLE IF NOT EXISTS zephyx_memory_items (
 id text PRIMARY KEY, user_id text NOT NULL REFERENCES zephyx_memory_settings(user_id) ON DELETE CASCADE,
 email_id text NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
 kind text NOT NULL, title text NOT NULL, quote text NOT NULL, due timestamptz,
 proof_id text REFERENCES emails(id) ON DELETE CASCADE, proof text,
 done boolean NOT NULL DEFAULT false, manual boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS zephyx_memory_user ON zephyx_memory_items(user_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS zephyx_memory_dismissed (
 user_id text NOT NULL REFERENCES zephyx_memory_settings(user_id) ON DELETE CASCADE,
 email_id text NOT NULL REFERENCES emails(id) ON DELETE CASCADE, PRIMARY KEY(user_id,email_id)
);
CREATE OR REPLACE VIEW zephyx_memory_late AS
 SELECT s.user_id, s.id, s.subject, coalesce(s.sent_at,s.created_at) AS sent
 FROM emails s JOIN zephyx_memory_settings p ON p.user_id=s.user_id
 WHERE p.hours>0 AND s.folder='sent' AND s.status='sent' AND NOT s.is_draft
 AND coalesce(s.sent_at,s.created_at)>=p.reminders_from
 AND coalesce(s.sent_at,s.created_at)<=now()-make_interval(hours=>p.hours)
 AND NOT EXISTS (SELECT 1 FROM zephyx_memory_dismissed d WHERE d.user_id=s.user_id AND d.email_id=s.id)
 AND NOT EXISTS (
 SELECT 1 FROM emails r WHERE r.user_id=s.user_id AND r.account_id IS NOT DISTINCT FROM s.account_id
 AND r.folder IN ('inbox','archive','starred') AND r.status='sent' AND NOT r.is_draft
 AND coalesce(r.sent_at,r.created_at)>coalesce(s.sent_at,s.created_at)
 AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.to_addresses || coalesce(s.cc_addresses,'[]'::jsonb)) a
             WHERE lower(a->>'email')=lower(r.from_email))
 AND (r.reply_to_id=s.id OR r.thread_id=s.id OR nullif(s.thread_id,'')=r.thread_id
 OR nullif(s.gmail_thread_id,'')=r.gmail_thread_id OR nullif(s.message_id,'')=r.in_reply_to
 OR (nullif(s.message_id,'') IS NOT NULL AND r."references" ? s.message_id)));
COMMIT;
