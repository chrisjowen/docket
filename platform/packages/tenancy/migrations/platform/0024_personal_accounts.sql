-- Personal accounts (quick start): each person may have one account of their
-- own, made on their first sign-in with a docket called Me, which the bare MCP
-- address (/mcp) reaches after OAuth. `personal_of` names that person; it is
-- null for every other account. One live personal account per person: a
-- deleted one frees the place for a new one. A personal account is not counted
-- against the accounts one person may own (DOCKET_ACCOUNTS_PER_PERSON).
ALTER TABLE platform.orgs ADD COLUMN personal_of text REFERENCES platform.users (id) ON DELETE SET NULL;

CREATE UNIQUE INDEX orgs_personal_of ON platform.orgs (personal_of) WHERE personal_of IS NOT NULL AND status <> 'deleted';
