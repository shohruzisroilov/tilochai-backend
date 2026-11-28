import { prisma } from '../db/prisma.js';
import { MAX_COUNTED_MINUTES, MIN_COUNTED_SECONDS } from './sessionDuration.js';
import { getSettingIntSync } from './settingsService.js';

/**
 * Banks a finished session's minutes against each participant's daily allowance.
 *
 * There are four ways a session ends — the user presses End, their socket stays gone
 * past the grace period, the stale sweeper closes one nobody shut down, and the daily
 * limit sweeper cuts one short — and the accrual has to be identical in all of them.
 * Two of the four used to skip it entirely, so a session closed by a sweeper was free:
 * the minutes never reached `daily_minutes` and the cap they had just hit was reset by
 * the next sunrise having never been charged.
 *
 * `minutes_counted` is the idempotency key. It is set in the same statement that adds
 * the minutes, so two paths racing to close the same session can only bill it once.
 */
export async function bankSessionMinutes(sessionIds: string[]): Promise<number> {
  const ids = sessionIds.filter(Boolean);
  if (!ids.length) return 0;

  const dailyLimit = Math.max(getSettingIntSync('daily_free_minutes'), 0);

  // One statement, so the read of minutes_counted and the write cannot interleave.
  //
  // The duration rule mirrors countedMinutes() exactly: under MIN_COUNTED_SECONDS is a
  // mis-click and counts for nothing, otherwise whole minutes rounded down with a floor
  // of 1, capped at MAX_COUNTED_MINUTES so a session left open by a dropped client
  // cannot lock someone out for the day.
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    WITH billable AS (
      UPDATE sessions s
         SET minutes_counted = true
       WHERE s.id = ANY(${ids}::uuid[])
         AND s.status = 'ended'
         AND COALESCE(s.minutes_counted, false) = false
         AND s.started_at IS NOT NULL
         AND s.ended_at IS NOT NULL
         AND EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) >= ${MIN_COUNTED_SECONDS}
      RETURNING
        s.id,
        s.user_a_id,
        s.user_b_id,
        LEAST(
          GREATEST(FLOOR(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60), 1),
          ${MAX_COUNTED_MINUTES}
        )::int AS minutes
    ),
    participants AS (
      SELECT unnest(ARRAY[user_a_id, user_b_id]) AS user_id, minutes
        FROM billable
    ),
    totals AS (
      SELECT user_id, SUM(minutes)::int AS minutes
        FROM participants
       WHERE user_id IS NOT NULL
       GROUP BY user_id
    ),
    applied AS (
      UPDATE users u
         SET daily_minutes = CASE
               WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
                 THEN t.minutes
               ELSE COALESCE(u.daily_minutes, 0) + t.minutes
             END,
             bonus_minutes = CASE
               WHEN ${dailyLimit} <= 0 THEN COALESCE(u.bonus_minutes, 0)
               ELSE GREATEST(
                 0,
                 COALESCE(u.bonus_minutes, 0) - GREATEST(
                   0,
                   (CASE WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(u.daily_minutes, 0) END + t.minutes)
                   - GREATEST(${dailyLimit}, CASE WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(u.daily_minutes, 0) END)
                 )
               )
             END,
             daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
        FROM totals t
       WHERE u.id = t.user_id
      RETURNING u.id
    )
    SELECT id FROM billable
  `;

  return rows.length;
}

/**
 * Banks finished Group Room participant minutes against each user's daily allowance.
 * Solo waiting time (billing_started_at IS NULL) is never billed.
 */
export async function bankGroupParticipantMinutes(participantIds: string[]): Promise<number> {
  const ids = participantIds.filter(Boolean);
  if (!ids.length) return 0;

  const dailyLimit = Math.max(getSettingIntSync('daily_free_minutes'), 0);

  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    WITH billable AS (
      UPDATE group_room_participants p
         SET minutes_counted = true
       WHERE p.id = ANY(${ids}::uuid[])
         AND p.status IN ('left', 'kicked')
         AND COALESCE(p.minutes_counted, false) = false
         AND p.billing_started_at IS NOT NULL
         AND p.left_at IS NOT NULL
         AND EXTRACT(EPOCH FROM (p.left_at - p.billing_started_at)) >= ${MIN_COUNTED_SECONDS}
      RETURNING
        p.id,
        p.user_id,
        LEAST(
          GREATEST(FLOOR(EXTRACT(EPOCH FROM (p.left_at - p.billing_started_at)) / 60), 1),
          ${MAX_COUNTED_MINUTES}
        )::int AS minutes
    ),
    totals AS (
      SELECT user_id, SUM(minutes)::int AS minutes
        FROM billable
       GROUP BY user_id
    ),
    applied AS (
      UPDATE users u
         SET daily_minutes = CASE
               WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
                 THEN t.minutes
               ELSE COALESCE(u.daily_minutes, 0) + t.minutes
             END,
             bonus_minutes = CASE
               WHEN ${dailyLimit} <= 0 THEN COALESCE(u.bonus_minutes, 0)
               ELSE GREATEST(
                 0,
                 COALESCE(u.bonus_minutes, 0) - GREATEST(
                   0,
                   (CASE WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(u.daily_minutes, 0) END + t.minutes)
                   - GREATEST(${dailyLimit}, CASE WHEN u.daily_reset_at IS DISTINCT FROM (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(u.daily_minutes, 0) END)
                 )
               )
             END,
             daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
        FROM totals t
       WHERE u.id = t.user_id
      RETURNING u.id
    )
    SELECT id FROM billable
  `;

  return rows.length;
}
