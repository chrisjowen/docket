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
