-- At most one active mock test per user.
--
-- The quota flow reads the remaining count, then creates a test. Two concurrent
-- POST /tests requests both passed the check and both created a test, which is how a
-- user could exceed the free trial. A partial unique index makes the second insert
-- fail at the database instead of relying on application-level timing.

DELETE FROM ielts_tests t
USING ielts_tests keep
WHERE t.status = 'active'
  AND keep.status = 'active'
  AND keep.user_id = t.user_id
  AND (keep.started_at, keep.id) > (t.started_at, t.id);

CREATE UNIQUE INDEX IF NOT EXISTS ielts_tests_one_active_per_user
  ON ielts_tests (user_id)
  WHERE status = 'active';

DELETE FROM cefr_tests t
USING cefr_tests keep
WHERE t.status = 'active'
  AND keep.status = 'active'
  AND keep.user_id = t.user_id
  AND (keep.started_at, keep.id) > (t.started_at, t.id);

CREATE UNIQUE INDEX IF NOT EXISTS cefr_tests_one_active_per_user
  ON cefr_tests (user_id)
  WHERE status = 'active';
