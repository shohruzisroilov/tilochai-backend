-- Fix inflated session durations.
-- Sessions that were left in 'active' state and later auto-closed by the
-- stale-session sweeper recorded ended_at = close time, far away from
-- started_at — producing durations of many hours/days. The app's real
-- conversations are short, so any ended session longer than 60 minutes is
-- treated as abandoned and its ended_at is reset to a nominal 30 minutes
-- after it started. Idempotent: once fixed, rows no longer match the filter.
UPDATE sessions
SET ended_at = started_at + interval '30 minutes'
WHERE status = 'ended'
  AND started_at IS NOT NULL
  AND ended_at IS NOT NULL
  AND ended_at - started_at > interval '60 minutes';
