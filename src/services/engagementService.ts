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
import appConfig from '../config/env.js';
import { getSpeakingHourInfo, speakingHourStart } from './speakingHour.js';

// Respectful notification schedule (Tashkent Time)
// Morning blasts (10 AM) are intentionally omitted to avoid annoying new subscribers.
const HOUR_INACTIVE = 17;       // 17:00 - Gentle nudge for inactive learners (once a week max)
const HOUR_WEEKLY = 18;         // 18:00 - Sunday weekly recap for actively practicing users
// Speaking Hour e'loni soati admin sozlamasidan olinadi (prime_time_hour, default 20) — speakingHour.ts.
const HOUR_STREAK = 21;         // 21:00 - Streak protection for users with active streak >= 2 days
const HOUR_FIRST_TALK = 19;     // 19:00 - One nudge for people who signed up but never talked

function displayName(row: { display_name?: string | null; username?: string | null }): string {
  return escapeHtml(row.display_name || (row.username ? `@${row.username}` : 'friend'));
}

/* ─────────────────────────────────────────────────────────
 * 1. SPEAKING HOUR ANNOUNCEMENT (prime_time_hour, default 20:00)
 * Ilgari bu "evening peak" edi: 20:00 da, 2 kunlik cooldown bilan, faqat oxirgi 7 kunda
 * gaplashganlarga. 2026-12-11 dan (strategiya hisoboti, egasi tasdiqlagan) bu kunlik Speaking
 * Hour e'loni: hamma bitta soatda yig'ilsin, aks holda navbat bo'sh qoladi va odam ketadi.
 *
 * Spam'dan himoya saqlanadi:
 *   - kuniga ko'pi bilan bitta engagement xabari (notif_count_date bugun bo'lsa yuborilmaydi);
 *   - unanswered_pings: javobsiz xabarlar MAX_UNANSWERED_PINGS ga yetsa to'xtaydi;
 *   - /mute (reminders_enabled), bloklangan va ban qilinganlar chiqariladi;
 *   - bugun allaqachon gaplashganlar chiqariladi;
 *   - faqat oxirgi 14 kunda gaplashgan yoki 14 kun ichida ro'yxatdan o'tganlar.
 * Soat boshlanishidan ~15 daqiqa oldin yuboriladi (tick har 15 daqiqada, shuning uchun
 * [boshlanish−15, boshlanish+30) oynasidagi birinchi tick).
 * ───────────────────────────────────────────────────────── */
const SPEAKING_HOUR_TEMPLATES = [
  ({ name, time, topic, q }: { name: string; time: string; topic: string; q: string }) =>
    `🎙 <b>Speaking Hour starts at ${time}</b>\n\n` +
    `${name}, people come together for one hour to speak English.\n\n` +
    `Today's topic: <b>${topic}</b>\n• ${q}`,

  ({ name, time, topic, q }: { name: string; time: string; topic: string; q: string }) =>
    `⏰ <b>${time} — Speaking Hour</b>\n\n` +
    `Hi ${name}! This is the best time to find a partner fast.\n\n` +
    `Topic: <b>${topic}</b>\n• ${q}`,

  ({ name, time, topic, q }: { name: string; time: string; topic: string; q: string }) =>
    `👋 <b>Join Speaking Hour at ${time}</b>\n\n` +
    `${name}, one short talk today is enough. Mistakes are OK — everyone is practising.\n\n` +
    `Topic: <b>${topic}</b>\n• ${q}`,
];

async function sendSpeakingHour() {
  const info = getSpeakingHourInfo();
  const time = `${String(info.hour).padStart(2, '0')}:00`;
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; level: number }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username, u.level
    FROM users u
    WHERE u.telegram_id IS NOT NULL
      AND u.has_onboarded = true
      AND u.bot_blocked = false
      AND u.is_banned = false
      AND u.reminders_enabled = true
      AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
      AND (u.notif_count_date IS NULL OR u.notif_count_date < (now() AT TIME ZONE ${TZ})::date)
      AND (
        u.created_at > now() - interval '14 days'
        OR EXISTS (
          SELECT 1 FROM sessions s
          WHERE (s.user_a_id = u.id OR s.user_b_id = u.id)
            AND s.status = 'ended'
            AND s.ended_at > now() - interval '14 days'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM sessions s2
        WHERE (s2.user_a_id = u.id OR s2.user_b_id = u.id)
          AND ((s2.started_at AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date
      )
    LIMIT 500
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(SPEAKING_HOUR_TEMPLATES)({
      name: displayName(row),
      time,
      topic: escapeHtml(info.topic.title),
      q: escapeHtml(info.topic.questions[0]),
    });
    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '🎙 Join Speaking Hour',
      silent: false,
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
  if (sent > 0) console.log(`[engagement] speaking hour announcements sent: ${sent}`);
}

/** Toshkent vaqti bo'yicha kun boshidan o'tgan daqiqalar. */
function tashkentMinuteOfDay(): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date());
  const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value || '0', 10);
  return get('hour') * 60 + get('minute');
}

/* ─────────────────────────────────────────────────────────
 * 2. STREAK PROTECTION NOTIFICATIONS (21:00)
 * Only for learners who genuinely built an active streak (>= 2 days).
 * ───────────────────────────────────────────────────────── */
const STREAK_TEMPLATES = [
  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `🔥 <b>${streak} days in a row!</b>\n\n` +
    `${name}, ${hoursLeft} hours left today. A 3-minute talk keeps your streak.`,

  ({ name, streak }: { name: string; streak: number; hoursLeft: number }) =>
    `⚡️ <b>Don’t lose your ${streak}-day streak</b>\n\n` +
    `${name}, one short talk before midnight and you keep going.`,

  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `⏳ <b>${hoursLeft} hours left. Keep your streak!</b>\n\n` +
    `${name}, you have spoken ${streak} days in a row. One more talk today and you are safe.`,
];

async function sendStreakReminders(hour: number) {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; streak: number }>>`
    WITH days AS (
       SELECT DISTINCT u.id AS user_id, ((s.ended_at AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})::date AS d
       FROM users u
       JOIN sessions s ON (s.user_a_id = u.id OR s.user_b_id = u.id)
       WHERE s.status = 'ended' AND s.ended_at IS NOT NULL
         AND s.ended_at > now() - interval '60 days'
         AND u.telegram_id IS NOT NULL
         AND u.bot_blocked = false
         AND u.is_banned = false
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
      buttonText: '🔥 Keep my streak',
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
    `👋 <b>${name}, we miss you!</b>\n\n` +
    `Even 3 minutes keeps your English alive. Your free minutes are waiting.`,

  ({ name }: { name: string; days: number }) =>
    `☕️ <b>A short English break?</b>\n\n` +
    `${name}, one short talk today is better than none. Join when you are free.`,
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
       AND u.is_banned = false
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
      buttonText: '🎙 Start speaking',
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
 * BIRINCHI SUHBAT ESLATMASI (har kuni 19:00)
 *
 * Boshqa hamma eslatma kamida bitta tugagan suhbatni talab qiladi, shuning uchun reklamadan
 * kelib, birinchi suhbatni qilmay ketgan odam hech qachon qaytarilmasdi (docs/dizayn/audit.md).
 * Ro'yxatdan o'tganiga 20 soat – 7 kun bo'lgan, hali birorta suhbati yo'q
 * odamga BIR marta yoziladi. last_inactive_notified_at belgi sifatida ishlatiladi: u
 * to'ldirilgach bu eslatma qaytmaydi, oddiy "qaytib keling" eslatmasi esa 7 kunlik
 * oralig'ini saqlaydi. Matn inglizcha va juda sodda: bu odamlar ilovani hali tanimaydi.
 * ───────────────────────────────────────────────────────── */
const FIRST_TALK_TEMPLATES: Array<(p: { name: string }) => string> = [
  ({ name }) =>
    `Hi ${name}! 👋\n\nThe first talk is the hardest. After that, it gets easy. ` +
    `Try 5 minutes with someone at your level today.`,
  ({ name }) =>
    `${name}, 15 free minutes are waiting for you today 🎙\n\n` +
    `Mistakes are OK. Everyone on Tiloch is learning. One tap and we find you a partner.`,
];

async function sendFirstTalkNudges() {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username
      FROM users u
     WHERE u.telegram_id IS NOT NULL
       AND u.bot_blocked = false
       AND u.is_banned = false
       AND u.reminders_enabled = true
       AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
       AND u.last_inactive_notified_at IS NULL
       AND u.created_at < now() - interval '20 hours'
       AND u.created_at > now() - interval '7 days'
       AND NOT EXISTS (
         SELECT 1 FROM sessions s
          WHERE (s.user_a_id = u.id OR s.user_b_id = u.id) AND s.status = 'ended'
       )
     ORDER BY u.created_at
     LIMIT 100
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(FIRST_TALK_TEMPLATES)({ name: displayName(row) });
    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '🎙 Start speaking',
      silent: false,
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
  if (sent > 0) console.log(`[engagement] first-talk nudges sent: ${sent}`);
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
       AND u.is_banned = false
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
      `📊 <b>Your week</b>\n\n` +
      `Great job, <b>${displayName(row)}</b>!\n\n` +
      `🎙 Talks: <b>${row.sessions}</b>\n` +
      `⏱ Time: <b>${formatTime(row.minutes)}</b>\n` +
      (row.rank <= 10 ? `🏆 Place: <b>${row.rank}</b>\n\n` : `\n`) +
      `Keep going. Every talk counts.`;

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '📊 Open Tiloch',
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
    {
      const start = speakingHourStart() * 60;
      const m = tashkentMinuteOfDay();
      const sinceWindow = (m - (start - 15) + 24 * 60) % (24 * 60);
      if (sinceWindow < 45) await sendSpeakingHour();
    }
    if (hour === HOUR_STREAK) await sendStreakReminders(hour);
    if (hour === HOUR_FIRST_TALK) await sendFirstTalkNudges();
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
