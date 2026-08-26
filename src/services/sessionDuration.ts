/**
 * One rule for "how many minutes did this session count for", shared by the daily
 * limit accrual and the profile statistics.
 *
 * These used to disagree: /me capped each session at 60 minutes
 * (`LEAST(..., 60)`), while the daily-limit accrual took the raw duration. A session
 * left open by a dropped client could therefore add hours to a user's daily total and
 * lock them out for the day, while their profile still showed 60 minutes.
 */

/** Sessions shorter than this are treated as a mis-click and count for nothing. */
export const MIN_COUNTED_SECONDS = 30;

/** Upper bound per session. Matches the LEAST(..., 60) in the stats queries. */
export const MAX_COUNTED_MINUTES = 60;

/** SQL fragment for the same rule, for use inside raw queries. */
export const COUNTED_MINUTES_SQL = `LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, ${MAX_COUNTED_MINUTES})`;

/**
 * Minutes to bill for a session of `durationSeconds`.
 * Returns 0 when the session was too short to count.
 */
export function countedMinutes(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds < MIN_COUNTED_SECONDS) {
    return 0;
  }
  const minutes = Math.max(Math.floor(durationSeconds / 60), 1);
  return Math.min(minutes, MAX_COUNTED_MINUTES);
}
