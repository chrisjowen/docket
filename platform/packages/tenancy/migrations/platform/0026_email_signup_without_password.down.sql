-- Reverses 0026_email_signup_without_password: a sign-up's link carries the
-- password hash and name again. Pending sign-up links made without them are
-- dropped, since that schema requires a hash on each; their owners sign up
-- again.
DELETE FROM platform.email_tokens WHERE purpose = 'verify';
ALTER TABLE platform.email_tokens
  ADD COLUMN password_hash text CHECK (password_hash LIKE 'scrypt$%'),
  ADD COLUMN name text CHECK (length(name) <= 200),
  ADD CONSTRAINT email_tokens_check CHECK ((purpose = 'verify') = (password_hash IS NOT NULL));
