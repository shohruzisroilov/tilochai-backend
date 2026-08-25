-- Engagement notifications.
-- Per-user daily cap for "partner is searching" pings (last_notified_at only
-- gave a cooldown, not a daily ceiling), plus dedupe guards for the new
-- re-engagement jobs (streak reminder, inactivity nudge, weekly summary).
ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_count INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_count_date DATE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_streak_notified_at   TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_inactive_notified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_weekly_at            TIMESTAMPTZ;
