-- Reverses 0023_ai_tier_grandfathering: every account takes the server's
-- AI tier again. The $20 caps it wrote stay, as caps of the accounts' own.
ALTER TABLE platform.ai_caps DROP COLUMN IF EXISTS tier;
