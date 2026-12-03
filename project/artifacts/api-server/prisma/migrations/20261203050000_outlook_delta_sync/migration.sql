ALTER TABLE gmail_connections
  ADD COLUMN outlook_sync_cursor text,
  ADD COLUMN outlook_sync_due_at timestamptz;
CREATE INDEX gmail_connections_sync_due_idx
  ON gmail_connections (provider, sync_status, outlook_sync_due_at);
