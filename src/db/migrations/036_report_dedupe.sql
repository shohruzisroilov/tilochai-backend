-- One report per (reporter, reported, session).
--
-- Without this a single user could call POST /session/:id/report repeatedly and
-- push a partner past the 3-report auto-ban threshold on their own.
-- Re-reporting the same person from a *different* session stays allowed.

-- Collapse any existing duplicates down to the earliest row before adding the index.
DELETE FROM reports r
USING reports keep
WHERE r.reporter_id IS NOT NULL
  AND r.reported_id IS NOT NULL
  AND r.session_id  IS NOT NULL
  AND keep.reporter_id = r.reporter_id
  AND keep.reported_id = r.reported_id
  AND keep.session_id  = r.session_id
  AND (keep.created_at, keep.id) < (r.created_at, r.id);

CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_reported_session_key
  ON reports (reporter_id, reported_id, session_id)
  WHERE reporter_id IS NOT NULL
    AND reported_id IS NOT NULL
    AND session_id IS NOT NULL;

-- Auto-ban now counts DISTINCT reporters, which this index serves.
CREATE INDEX IF NOT EXISTS idx_reports_reported_created
  ON reports (reported_id, created_at DESC);
