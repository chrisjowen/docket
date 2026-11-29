-- Reverses 0025_email_signins: self-service email sign-in goes away. Users it
-- made stay, with their memberships, but can no longer sign in this way.
DROP TABLE IF EXISTS platform.email_tokens;
DROP TABLE IF EXISTS platform.email_signins;
