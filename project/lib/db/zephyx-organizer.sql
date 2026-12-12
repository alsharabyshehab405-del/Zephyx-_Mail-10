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
COMMIT;
