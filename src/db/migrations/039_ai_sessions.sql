-- Record AI partner sessions alongside human ones.
--
-- AI practice only ever incremented daily_minutes, so it never reached the sessions
-- table: it did not count towards the streak, did not appear in recent sessions, and
-- left no trace in the profile. Half an hour of practice looked like nothing happened.
--
-- `kind` separates the two so queries can include AI practice in a person's own
-- history and streak while keeping it out of partner counts and the leaderboard,
-- which rank practice with real people.

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS kind VARCHAR(8) NOT NULL DEFAULT 'human';

-- user_b_id is null for AI sessions, so anything joining the partner must LEFT JOIN.
CREATE INDEX IF NOT EXISTS idx_sessions_kind_ended
  ON sessions (kind, ended_at DESC)
  WHERE status = 'ended';
