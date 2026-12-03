BEGIN;
CREATE UNIQUE INDEX "emails_account_gmail_message_unique" ON "emails" ("user_id", "account_id", "gmail_message_id");
DROP INDEX "emails_user_gmail_message_unique";
COMMIT;
