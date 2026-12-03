-- Waitlist for the phone apps. Filled from the "Notify me" buttons in the comeback email.
-- Run in the Supabase SQL editor BEFORE sending the email.

CREATE TABLE IF NOT EXISTS app_waitlist (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform   TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  email      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, platform)
);

-- Only the server (service role) touches this table.
ALTER TABLE app_waitlist ENABLE ROW LEVEL SECURITY;
