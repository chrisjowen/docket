-- Self-service email and password sign-in: anyone may sign up with an email
-- and a password where the operator turns it on (auth.password.selfService),
-- and the email must be confirmed by a link sent to it before it signs in.
-- A sign-up is only its emailed link until that link is followed; then the
-- account is made. A person is the account's own id (the `password` identity
-- under the issuer `email`), never the email itself: as for every other way
-- in, nothing joins it to another user because their emails match. Only a
-- salted scrypt hash of a password is kept, and only a SHA-256 of each
-- emailed link's secret. Same ownership as 0001. Reverted by
-- 0025_email_signins.down.sql.

CREATE TABLE platform.email_signins (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  hash text NOT NULL CHECK (hash LIKE 'scrypt$%'),
  user_id text NOT NULL UNIQUE REFERENCES platform.users (id) ON DELETE CASCADE,
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- An emailed link: confirming a sign-up's email (with the password hash and
-- name that sign-up chose), or setting a new password. Each is used once and
-- expires.
CREATE TABLE platform.email_tokens (
  hash text PRIMARY KEY CHECK (hash ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  password_hash text CHECK (password_hash LIKE 'scrypt$%'),
  name text CHECK (length(name) <= 200),
  -- Where the browser goes once it is followed: an invite link survives confirming an email.
  next text CHECK (length(next) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CHECK ((purpose = 'verify') = (password_hash IS NOT NULL))
);
CREATE INDEX email_tokens_email ON platform.email_tokens (email, purpose);

GRANT SELECT, INSERT, UPDATE, DELETE ON platform.email_signins, platform.email_tokens TO {{app_role}};
