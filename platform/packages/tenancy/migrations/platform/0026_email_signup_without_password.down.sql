-- Reverses 0026_email_signup_without_password: a sign-up's link carries the
-- password hash and name again. Pending sign-up links made without them are
-- dropped, since that schema requires a hash on each; their owners sign up
-- again. Email sign-ins still without a password (cleared by 0026 and not yet
-- reset) get one nothing matches, so they stay unusable until a reset.
DELETE FROM platform.email_tokens WHERE purpose = 'verify';
ALTER TABLE platform.email_tokens
  ADD COLUMN password_hash text CHECK (password_hash LIKE 'scrypt$%'),
  ADD COLUMN name text CHECK (length(name) <= 200),
  ADD CONSTRAINT email_tokens_check CHECK ((purpose = 'verify') = (password_hash IS NOT NULL));
UPDATE platform.email_signins SET hash = 'scrypt$cleared' WHERE hash IS NULL;
ALTER TABLE platform.email_signins ALTER COLUMN hash SET NOT NULL;
