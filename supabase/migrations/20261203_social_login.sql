-- Sign in with Apple / Google for the mobile apps.
-- Run in the Supabase SQL editor BEFORE deploying the matching server code.

-- Apple's stable user id ("sub"). Apple only shares the email on first sign-in,
-- so later sign-ins are matched by this id.
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_user_id TEXT;

-- Needed to revoke the Apple login when the user deletes their account (Apple requirement).
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_refresh_token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple_user_id
  ON users (apple_user_id)
  WHERE apple_user_id IS NOT NULL;

-- Web OAuth already writes this column; make sure it exists.
ALTER TABLE users ADD COLUMN IF NOT EXISTS oauth_provider TEXT;
