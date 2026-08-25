import { prisma } from '../db/prisma.js';
import {
  deliver,
  escapeHtml,
  formatTime,
  isBotReady,
  MAX_UNANSWERED_PINGS,
  pick,
  tashkentNow,
  TZ,
} from './notificationService.js';
import { getSettingInt } from './settingsService.js';
import appConfig from '../config/env.js';

const HOUR_INACTIVE = 18;
const HOUR_WEEKLY = 17;
const HOUR_STREAK = 21;

function displayName(row: { display_name?: string | null; username?: string | null }): string {
  return escapeHtml(row.display_name || row.username || 'there');
}

const INACTIVE_TEMPLATES = [
  ({ name, days }: { name: string; days: number }) =>
    `You have not spoken English for <b>${days} days</b>.\n\n` +
    `Hi <b>${name}</b>! Five minutes today is enough to start again`,
  ({ name, days }: { name: string; days: number }) =>
    `<b>${days} days</b> without a single talk.\n\n` +
    `<b>${name}</b>, speak for five minutes today and get back on track`,
  ({ name, days }: { name: string; days: number }) =>
    `<b>${name}</b>, do you still want to speak English freely?\n\n` +
    `Your last talk was <b>${days} days ago</b>. One minute today is better than none`,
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
       AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
       AND (u.last_inactive_notified_at IS NULL
            OR u.last_inactive_notified_at < now() - interval '6 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING max(s.ended_at) < now() - interval '3 days'
        AND max(s.ended_at) > now() - interval '30 days'
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(INACTIVE_TEMPLATES)({ name: displayName(row), days: row.days });

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text)) {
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
  console.log(`[engagement] inactivity nudges sent: ${sent}`);
}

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
            OR u.last_weekly_at < now() - interval '5 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING COUNT(DISTINCT s.id) > 0
     ORDER BY minutes DESC, sessions DESC
  `;

  let sent = 0;
  const rankedRows = rows.map((row, i) => ({ ...row, rank: i + 1 }));

  for (const row of rankedRows) {
    const ahead = rankedRows[row.rank - 2];
    const gap = ahead ? ahead.minutes - row.minutes : 0;

    const chase = !ahead
      ? `You are <b>#1</b> this week!\n` +
        `Somebody wants your place. Do not give it`
      : gap > 0
        ? `<b>#${row.rank - 1}</b> has <b>${formatTime(ahead.minutes)}</b>.\n` +
          `Only <b>${formatTime(gap)}</b> more and you pass them!\n\n` +
          `Start now`
        : `<b>#${row.rank - 1}</b> is very close to you.\n` +
          `One talk today and you pass them`;

    const text =
      `<b>Your week</b>\n\n` +
      `<b>${row.sessions}</b> ${row.sessions === 1 ? 'talk' : 'talks'}\n` +
      `<b>${formatTime(row.minutes)}</b> of speaking\n` +
      `You are number <b>#${row.rank}</b>\n\n` +
      `${chase}`;

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text)) {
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
  console.log(`[engagement] weekly summaries sent: ${sent}`);
}

const PRIME_TEMPLATES = [
  ({ name, hours }: { name: string; hours: string }) =>
    `<b>Speaking prime time is on.</b>\n\n` +
    `Hi <b>${name}</b>! Everyone practises at ${hours}. This is the best hour to find a partner.\n\n` +
    `Even one minute counts`,
  ({ name, hours }: { name: string; hours: string }) =>
    `<b>${name}</b>, prime time has started.\n\n` +
    `${hours} every day — that is when people are here.\n\n` +
    `Open the app and speak`,
  ({ name, hours }: { name: string; hours: string }) =>
    `<b>${name}</b>, prime time is running now (${hours}).\n\n` +
    `Join the queue and speak English for five minutes`,
];

function primeHours(start: number): number[] {
  return [start, (start + 1) % 24];
}

function fmtHours(hours: number[]): string {
  return hours.map((h) => `${String(h).padStart(2, '0')}:00`).join(' & ');
}

async function sendPrimeTimePing(hours: number[]) {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username
     FROM users u
     JOIN sessions s ON (s.user_a_id = u.id OR s.user_b_id = u.id)
     WHERE s.status = 'ended' AND s.ended_at IS NOT NULL
       AND u.telegram_id IS NOT NULL
       AND u.bot_blocked = false
       AND u.reminders_enabled = true
       AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
       AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
       AND (u.last_primetime_at IS NULL
            OR u.last_primetime_at < now() - interval '20 hours')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING max(s.ended_at) > now() - interval '14 days'
  `;

  if (rows.length < 2) {
    console.log(`[engagement] prime time skipped — only ${rows.length} candidate(s)`);
    return;
  }

  const url = appConfig.miniAppUrl;

  let sent = 0;
  for (const row of rows) {
    const text = pick(PRIME_TEMPLATES)({ name: displayName(row), hours: fmtHours(hours) });

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, { url })) {
      sent++;
      await prisma.$executeRaw`
        UPDATE users SET
           last_primetime_at = now(),
           notif_count_date = (now() AT TIME ZONE ${TZ})::date,
           notif_count = 1
         WHERE id = ${row.id}::uuid
      `.catch(() => {});
    }
  }
  console.log(`[engagement] prime time pings sent: ${sent}/${rows.length}`);
}

const STREAK_TEMPLATES = [
  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `Your <b>${streak}-day streak</b> ends tonight.\n\n` +
    `<b>${name}</b>, you have not spoken today. <b>${hoursLeft} hours</b> left\n\n` +
    `One minute keeps it alive`,
  ({ name, streak }: { name: string; streak: number; hoursLeft?: number }) =>
    `<b>${streak} days</b> in a row — and today is still empty.\n\n` +
    `<b>${name}</b>, a short talk is enough to keep the streak`,
  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `<b>${name}</b>, do not break your <b>${streak}-day</b> streak.\n\n` +
    `You have <b>${hoursLeft} hours</b> until midnight. Speak for one minute`,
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
       FROM days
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
  `;

  if (!rows.length) {
    console.log('[engagement] streak reminders skipped — no streaks at risk');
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

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, { url })) {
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
  console.log(`[engagement] streak reminders sent: ${sent}/${rows.length}`);
}

let _running = false;

async function tick() {
  if (_running || !isBotReady()) return;
  _running = true;
  try {
    const { hour, weekday } = tashkentNow();

    const hourPrime = await getSettingInt('prime_time_hour', { min: 0, max: 23 });
    const hours = primeHours(hourPrime);
    if (hours.includes(hour)) await sendPrimeTimePing(hours);

    if (hour === HOUR_INACTIVE) await sendInactiveNudges();
    if (hour === HOUR_WEEKLY && weekday === 'Sun') await sendWeeklySummary();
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
  console.log('Engagement scheduler started');
  return interval;
}
