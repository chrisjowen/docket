-- Accounts made before the free AI allowance keep what they had: each one
-- without a cap of its own gets the old default of $20 a month written down,
-- and every one of them keeps the whole model list and the background AI
-- (tier 'full'), whatever DOCKET_AI_TIER and DOCKET_AI_MONTHLY_USD say. A
-- cap an owner already set stays as it is. An account made later has no
-- tier of its own (null) and gets the server's.
ALTER TABLE platform.ai_caps ADD COLUMN tier text CHECK (tier IN ('free', 'full'));

INSERT INTO platform.ai_caps (org_id, monthly_usd)
SELECT id, 20 FROM platform.orgs
ON CONFLICT (org_id) DO NOTHING;

UPDATE platform.ai_caps SET tier = 'full';
