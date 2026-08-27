-- What an AI practice session leaves behind.
--
-- Two things were missing. The session ended with nothing to show for it, and the
-- partner met the user fresh every single time — no name, no history, no memory of
-- what they had talked about the day before.
--
-- `summary` is a couple of sentences written at the end of a session and read back
-- into the prompt at the start of the next one. The metrics columns are what the end
-- screen reports and what makes progress visible across sessions.

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS summary TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS turn_count INT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS words_spoken INT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS avg_wpm INT;

CREATE INDEX IF NOT EXISTS idx_sessions_ai_recent
  ON sessions (user_a_id, ended_at DESC)
  WHERE kind = 'ai' AND summary IS NOT NULL;
