ALTER TABLE "emails" ADD COLUMN "outlook_message_id" TEXT;
-- Replay inbox delta to link existing copies by their stable local ID.
UPDATE "gmail_connections"
SET "outlook_sync_cursor" = NULL, "outlook_sync_due_at" = CURRENT_TIMESTAMP
WHERE "provider" = 'outlook';
