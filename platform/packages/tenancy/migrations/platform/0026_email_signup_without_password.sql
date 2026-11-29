-- A sign-up's emailed link no longer carries a password: it opens a page where
-- whoever reads the mailbox chooses one, and only then is the account made.
-- Until now the link carried the password hash (and name) of whoever filled in
-- the sign-up form, so someone who signed up with another person's email got
-- an account with a password of their own choosing once that person followed
-- the link. Every pending sign-up link was made that way, so each is dropped:
-- its owner signs up again. The columns go with them. Same ownership as 0001.
-- Reverted by 0026_email_signup_without_password.down.sql.

DELETE FROM platform.email_tokens WHERE purpose = 'verify' AND used_at IS NULL;
-- Drops the CHECK that a confirmation carries a password hash, with the column.
ALTER TABLE platform.email_tokens DROP COLUMN password_hash, DROP COLUMN name;

-- Every email sign-in made until now was made that way too, so none of their
-- passwords can be trusted to be the owner's: each is cleared (null: no
-- password until its owner sets one by an emailed reset), and everything
-- those people were signed in with goes, as a reset does: sessions, the API
-- tokens they own or made, and their OAuth grants with their connections.
UPDATE platform.sessions s SET revoked_at = now()
  FROM platform.email_signins e WHERE s.user_id = e.user_id AND s.revoked_at IS NULL;
UPDATE platform.api_tokens t SET revoked_at = now(), revoked_by = 'migration:0026'
  FROM platform.email_signins e WHERE (t.owner_id = e.user_id OR t.created_by = e.user_id) AND t.revoked_at IS NULL;
DELETE FROM platform.oauth_store WHERE account_id IN (SELECT user_id FROM platform.email_signins)
  OR grant_id IN (SELECT grant_id FROM platform.oauth_connections WHERE user_id IN (SELECT user_id FROM platform.email_signins));
DELETE FROM platform.oauth_connections WHERE user_id IN (SELECT user_id FROM platform.email_signins);
ALTER TABLE platform.email_signins ALTER COLUMN hash DROP NOT NULL;
UPDATE platform.email_signins SET hash = NULL, updated_at = now();
SELECT pg_notify('docket_token_revoked', 'migration:0026');
