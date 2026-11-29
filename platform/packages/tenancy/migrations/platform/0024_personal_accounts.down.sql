-- Reverses 0024_personal_accounts: every account is an ordinary one again.
DROP INDEX IF EXISTS platform.orgs_personal_of;
ALTER TABLE platform.orgs DROP COLUMN IF EXISTS personal_of;
