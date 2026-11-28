import { prisma } from '../db/prisma.js';
import {
  deliver,
  escapeHtml,
  formatTime,
  getLevelLabel,
  isBotReady,
  MAX_UNANSWERED_PINGS,
  pick,
  tashkentNow,
  TZ,
} from './notificationService.js';
import appConfig from '../config/env.js';

// Respectful notification schedule (Tashkent Time)
// Morning blasts (10 AM) are intentionally omitted to avoid annoying new subscribers.
const HOUR_INACTIVE = 17;       // 17:00 - Gentle nudge for inactive learners (once a week max)
const HOUR_WEEKLY = 18;         // 18:00 - Sunday weekly recap for actively practicing users
const HOUR_EVENING_PEAK = 20;   // 20:00 - Evening peak speaking window (silent, strict 3-day cooldown)
const HOUR_STREAK = 21;         // 21:00 - Streak protection for users with active streak >= 2 days

function displayName(row: { display_name?: string | null; username?: string | null }): string {
  return escapeHtml(row.display_name || (row.username ? `@${row.username}` : 'there'));
}

/* ─────────────────────────────────────────────────────────
 * 1. EVENING SPEAKING NUDGE (20:00)
 * Gentle, silent notification with a strict 3-day global cooldown.
 * Only targets users active within the last 7 days who haven't practiced today.
 * ───────────────────────────────────────────────────────── */
const EVENING_PEAK_TEMPLATES = [
  ({ name, levelName }: { name: string; levelName: string }) =>
    `👥 <b>Speaking Club &amp; partners are live now!</b>\n\n` +
    `Hey ${name}, join a Group Room or find a 1-on-1 partner (<b>${levelName}</b>) for a quick 5-minute chat! 🎙`,

  ({ name }: { name: string; levelName: string }) =>
    `🎙 <b>20:00 Speaking Club is open!</b>\n\n` +
    `Jump into a small English Group Room or 1-on-1 talk tonight, ${name}. Consistent practice works best! 🚀`,

  ({ name }: { name: string; levelName: string }) =>
    `🇬🇧 <b>5-minute English practice</b>\n\n` +
    `Hey ${name}, drop into a friendly Group Room or 1-on-1 talk before calling it a day! 💬`,
];

async function sendEveningPeak() {
  // Global cooldown: user must not have received any engagement ping in the last 2 days.
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; level: number }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username, u.level
    FROM users u
    WHERE u.telegram_id IS NOT NULL
      AND u.bot_blocked = false
      AND u.reminders_enabled = true
      AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
      AND (u.notif_count_date IS NULL OR u.notif_count_date < (now() AT TIME ZONE ${TZ})::date - interval '2 days')
      AND EXISTS (
        SELECT 1 FROM sessions s
        WHERE (s.user_a_id = u.id OR s.user_b_id = u.id)
          AND s.status = 'ended'
          AND s.ended_at > now() - interval '7 days'
      )
      AND NOT EXISTS (
        SELECT 1 FROM sessions s2
        WHERE (s2.user_a_id = u.id OR s2.user_b_id = u.id)
          AND (s2.started_at AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date
      )
    LIMIT 60
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(EVENING_PEAK_TEMPLATES)({
      name: displayName(row),
      levelName: getLevelLabel(row.level),
    });
    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '🎙 Practice Now',
      silent: true,
    })) {
      sent++;
      await prisma.$executeRaw`
        UPDATE users SET
           notif_count_date = (now() AT TIME ZONE ${TZ})::date,
           notif_count = 1
         WHERE id = ${row.id}::uuid
      `.catch(() => {});
    }
  }
  if (sent > 0) console.log(`[engagement] evening peak pings sent: ${sent}`);
}

/* ─────────────────────────────────────────────────────────
 * 2. STREAK PROTECTION NOTIFICATIONS (21:00)
 * Only for learners who genuinely built an active streak (>= 2 days).
 * ───────────────────────────────────────────────────────── */
const STREAK_TEMPLATES = [
  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `🔥 <b>Keep your ${streak}-day streak alive!</b>\n\n` +
    `Hey ${name}, only <b>${hoursLeft}h left</b> today! Practice for just 3 minutes to keep your streak going 🎙`,

  ({ name, streak }: { name: string; streak: number; hoursLeft: number }) =>
    `⚡️ <b>Don't lose your ${streak}-day streak!</b>\n\n` +
    `${streak} days in a row is great dedication, ${name}. Have a quick chat before midnight to protect it! 👇`,

  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `⏳ <b>${hoursLeft}h left: save your ${streak}-day streak!</b>\n\n` +
    `One short 3-minute talk protects your progress, ${name}. Don't break the chain! 🚀`,
];

async function sendStreakReminders(hour: number) {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; streak: number }>>`
    WITH days AS (
       SELECT DISTINCT u.id AS user_id, (s.ended_at AT TIME ZONE ${TZ})::date AS d
       FROM users u
       JOIN sessions s ON (s.user_a_id = u.id OR s.user_b_id = u.id)
       WHERE s.status = 'ended' AND s.ended_at IS NOT NULL
         AND s.ended_at > now() - interval '60 days'
         AND u.telegram_id IS NOT NULL
         AND u.bot_blocked = false
         AND u.reminders_enabled = true
         AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
         AND (u.last_streak_notified_at IS NULL
              OR u.last_streak_notified_at < now() - interval '20 hours')
         AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
     ),
     grouped AS (
       SELECT user_id, d,
              d - (row_number() OVER (PARTITION BY user_id ORDER BY d))::int AS grp
     ),
     runs AS (
       SELECT user_id, count(*)::int AS len, max(d) AS last_day
       FROM grouped GROUP BY user_id, grp
     )
     SELECT u.id, u.telegram_id, u.display_name, u.username, r.len AS streak
     FROM runs r
     JOIN users u ON u.id = r.user_id
     CROSS JOIN (SELECT (now() AT TIME ZONE ${TZ})::date AS today) t
     WHERE r.last_day = t.today - 1
       AND r.len >= 2
     LIMIT 60
  `;

  if (!rows.length) {
    return;
  }

  const url = appConfig.miniAppUrl;
  const hoursLeft = Math.max(1, 24 - hour);

  let sent = 0;
  for (const row of rows) {
    const text = pick(STREAK_TEMPLATES)({
      name: displayName(row),
      streak: row.streak,
      hoursLeft,
    });

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      url,
      buttonText: '🔥 Keep Streak',
      silent: false,
    })) {
      sent++;
      await prisma.$executeRaw`
        UPDATE users SET
           last_streak_notified_at = now(),
           notif_count_date = (now() AT TIME ZONE ${TZ})::date,
           notif_count = 1
         WHERE id = ${row.id}::uuid
      `.catch(() => {});
    }
  }
  if (sent > 0) console.log(`[engagement] streak reminders sent: ${sent}/${rows.length}`);
}

/* ─────────────────────────────────────────────────────────
 * 3. INACTIVE RE-ENGAGEMENT NOTIFICATIONS (17:00)
 * Low pressure, polite, silent, once every 7 days max.
 * ───────────────────────────────────────────────────────── */
const INACTIVE_TEMPLATES = [
  ({ name }: { name: string; days: number }) =>
    `👋 <b>Ready to practice again, ${name}?</b>\n\n` +
    `Even 3 minutes of speaking keeps your English fresh. Your free daily minutes are waiting! 🎙`,

  ({ name }: { name: string; days: number }) =>
    `☕️ <b>Quick English break?</b>\n\n` +
    `Hey ${name}, jump into a friendly 5-minute conversation whenever you're free today. Happy learning!`,
];

async function sendInactiveNudges() {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; days: number }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username,
       EXTRACT(DAY FROM now() - max(s.ended_at))::int AS days
     FROM users u
     JOIN sessions s ON (s.user_a_id = u.id OR s.user_b_id = u.id)
     WHERE s.status = 'ended' AND s.ended_at IS NOT NULL
       AND u.telegram_id IS NOT NULL
       AND u.bot_blocked = false
       AND u.reminders_enabled = true
       AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
       AND (u.notif_count_date IS NULL OR u.notif_count_date < (now() AT TIME ZONE ${TZ})::date - interval '3 days')
       AND (u.last_inactive_notified_at IS NULL
            OR u.last_inactive_notified_at < now() - interval '7 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING max(s.ended_at) < now() - interval '4 days'
        AND max(s.ended_at) > now() - interval '14 days'
     LIMIT 50
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(INACTIVE_TEMPLATES)({ name: displayName(row), days: row.days });

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '🎙 Practice Now',
      silent: true,
    })) {
      sent++;
      await prisma.$executeRaw`
        UPDATE users SET
           last_inactive_notified_at = now(),
           notif_count_date = (now() AT TIME ZONE ${TZ})::date,
           notif_count = 1
         WHERE id = ${row.id}::uuid
      `.catch(() => {});
    }
  }
  if (sent > 0) console.log(`[engagement] inactivity nudges sent: ${sent}`);
}

/* ─────────────────────────────────────────────────────────
 * 4. WEEKLY PROGRESS SUMMARY (Sunday 18:00)
 * Only for actively engaged users (at least 2 sessions & 10+ mins).
 * ───────────────────────────────────────────────────────── */
async function sendWeeklySummary() {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; sessions: number; minutes: number }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username,
       COUNT(DISTINCT s.id)::int AS sessions,
       COALESCE(SUM(
         LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, 60)
       ), 0)::int AS minutes
     FROM users u
     JOIN sessions s ON (s.user_a_id = u.id OR s.user_b_id = u.id)
     WHERE s.status = 'ended' AND s.ended_at IS NOT NULL
       AND s.started_at IS NOT NULL
       AND s.ended_at > now() - interval '7 days'
       AND u.telegram_id IS NOT NULL
       AND u.bot_blocked = false
       AND u.reminders_enabled = true
       AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
       AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
       AND (u.last_weekly_at IS NULL
            OR u.last_weekly_at < now() - interval '6 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING COUNT(DISTINCT s.id) >= 2
        AND COALESCE(SUM(LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, 60)), 0)::int >= 10
     ORDER BY minutes DESC, sessions DESC
     LIMIT 50
  `;

  let sent = 0;
  const rankedRows = rows.map((row, i) => ({ ...row, rank: i + 1 }));

  for (const row of rankedRows) {
    const text =
      `📊 <b>Your Weekly Speaking Recap</b>\n\n` +
      `Great progress this week, <b>${displayName(row)}</b>:\n\n` +
      `🎙 Sessions: <b>${row.sessions}</b>\n` +
      `⏱ Practice time: <b>${formatTime(row.minutes)}</b>\n` +
      (row.rank <= 10 ? `🏆 Rank: <b>#${row.rank}</b>\n\n` : `\n`) +
      `Keep up the great momentum! 🚀`;

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '📊 Open App',
      silent: true,
    })) {
      sent++;
      await prisma.$executeRaw`
        UPDATE users SET
           last_weekly_at = now(),
           notif_count_date = (now() AT TIME ZONE ${TZ})::date,
           notif_count = 1
         WHERE id = ${row.id}::uuid
      `.catch(() => {});
    }
  }
  if (sent > 0) console.log(`[engagement] weekly summaries sent: ${sent}`);
}

let _running = false;

async function tick() {
  if (_running || !isBotReady()) return;
  _running = true;
  try {
    const { hour, weekday } = tashkentNow();

    if (hour === HOUR_INACTIVE) await sendInactiveNudges();
    if (hour === HOUR_WEEKLY && weekday === 'Sun') await sendWeeklySummary();
    if (hour === HOUR_EVENING_PEAK) await sendEveningPeak();
    if (hour === HOUR_STREAK) await sendStreakReminders(hour);
  } catch (err) {
    console.error('[engagement] tick error:', err);
  } finally {
    _running = false;
  }
}

export function startEngagementScheduler() {
  const interval = setInterval(() => { tick().catch(console.error); }, 15 * 60 * 1000);
  interval.unref();
  console.log('Engagement scheduler started with subscriber-friendly anti-spam protections');
  return interval;
}
