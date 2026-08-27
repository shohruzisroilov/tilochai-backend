-- Questions written by the model for this specific test.
--
-- The bank draws from a fixed pool, so however well it is shuffled, a heavy user
-- eventually meets every card. Generating the questions per test removes that ceiling.
--
-- They have to be stored rather than recomposed: a seed can rebuild a draw from a
-- fixed pool, but it cannot rebuild something a model wrote. Rows without this column
-- populated fall back to composing from set_id, so tests created before this change —
-- and any test where generation failed — still work.

ALTER TABLE ielts_tests ADD COLUMN IF NOT EXISTS questions JSONB;
ALTER TABLE cefr_tests  ADD COLUMN IF NOT EXISTS questions JSONB;
