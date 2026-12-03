-- Keep local account IDs, imported messages and credentials intact.
UPDATE gmail_connections
SET external_account_id = 'outlook:v1:' || encode(convert_to(user_id, 'UTF8'), 'hex')
                       || ':' || encode(convert_to(external_account_id, 'UTF8'), 'hex')
WHERE provider = 'outlook'
  AND external_account_id !~ '^outlook:v1:([0-9a-f]{2})+:([0-9a-f]{2})+$';
