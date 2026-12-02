-- Apple In-App Purchase (StoreKit 2) support for the iOS app.
-- Run in the Supabase SQL editor BEFORE deploying the matching server code
-- (the billing cron and mobile auth select these columns).

-- Which system currently bills this user. 'apple' = App Store subscription.
-- NULL = web (Paystack / Lemon Squeezy) or no subscription.
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_provider TEXT;

-- Stable id for an App Store subscription across renewals/upgrades.
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_original_transaction_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_product_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_environment TEXT;

-- One App Store subscription can only ever unlock one account.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_apple_original_transaction_id
  ON users (apple_original_transaction_id)
  WHERE apple_original_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_billing_provider
  ON users (billing_provider)
  WHERE billing_provider IS NOT NULL;

-- Content reports from the iOS app (App Store guideline 1.2 / AI-generated content).
CREATE TABLE IF NOT EXISTS content_reports (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  chat_id     UUID,
  message_id  UUID,
  reason      TEXT NOT NULL,
  details     TEXT,
  content     TEXT,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_reports_created ON content_reports (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_content_reports_status ON content_reports (status);

ALTER TABLE content_reports ENABLE ROW LEVEL SECURITY;
