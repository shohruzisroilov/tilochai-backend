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
const HOUR_FIRST_TALK = 19;     // 19:00 - One nudge for people who signed up but never talked

function displayName(row: { display_name?: string | null; username?: string | null }): string {
  return escapeHtml(row.display_name || (row.username ? `@${row.username}` : "do'stim"));
}

/* ─────────────────────────────────────────────────────────
 * 1. EVENING SPEAKING NUDGE (20:00)
 * Gentle, silent notification with a strict 3-day global cooldown.
 * Only targets users active within the last 7 days who haven't practiced today.
 * ───────────────────────────────────────────────────────── */
const EVENING_PEAK_TEMPLATES = [
  ({ name }: { name: string; levelName: string }) =>
    `🎙 <b>Hozir odamlar ingliz tilida gaplashyapti</b>\n\n` +
    `${name}, 5 daqiqalik suhbat kuningizni o'zgartirishi mumkin. Qo'shilasizmi?`,

  ({ name }: { name: string; levelName: string }) =>
    `💬 <b>Bugun kechqurun qisqa suhbat?</b>\n\n` +
    `${name}, bitta qisqa suhbat soatlab o'qishdan foydaliroq. Hozir sinab ko'ring.`,

  ({ name }: { name: string; levelName: string }) =>
    `👋 <b>5 daqiqa jonli ingliz tili</b>\n\n` +
    `Salom, ${name}! Har kuni ozgina gapiring — borgan sari osonlashadi.`,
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
      buttonText: '🎙 Gapirishni boshlash',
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
    `🔥 <b>${streak} kun ketma-ket!</b>\n\n` +
    `${name}, bugun ${hoursLeft} soat qoldi. 3 daqiqalik suhbat ketma-ketlikni saqlab qoladi.`,

  ({ name, streak }: { name: string; streak: number; hoursLeft: number }) =>
    `⚡️ <b>${streak} kunlik ketma-ketlikni uzmang</b>\n\n` +
    `${name}, yarim tungacha bitta qisqa suhbat qiling — va davom etasiz.`,

  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `⏳ <b>${hoursLeft} soat qoldi — ketma-ketlikni saqlang</b>\n\n` +
    `${name}, ${streak} kundan beri gapiryapsiz. Yana bitta suhbat qiling — hammasi joyida bo'ladi.`,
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
      buttonText: '🔥 Ketma-ketlikni saqlash',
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
    `👋 <b>${name}, ingliz tilida gapirishni sog'inmadingizmi?</b>\n\n` +
    `3 daqiqa ham ko'nikmangizni saqlab turadi. Bepul daqiqalaringiz kutyapti.`,

  ({ name }: { name: string; days: number }) =>
    `☕️ <b>Ingliz tilida qisqa tanaffus?</b>\n\n` +
    `${name}, bugun bitta qisqa suhbat ham hech narsadan yaxshi. Bo'sh bo'lganingizda qo'shiling.`,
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
      buttonText: '🎙 Gapirishni boshlash',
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
 * oralig'ini saqlaydi. Matn o'zbekcha: bu odamlar ilovani hali tanimaydi.
 * ───────────────────────────────────────────────────────── */
const FIRST_TALK_TEMPLATES: Array<(p: { name: string }) => string> = [
  ({ name }) =>
    `Salom, ${name}! 👋\n\nBirinchi suhbat eng qiyini — keyin oson bo'ladi. ` +
    `Darajangizdagi sherik bilan 5 daqiqa gaplashib ko'ring.\n\n` +
    `<i>Your first talk is the hardest. Try 5 minutes today.</i>`,
  ({ name }) =>
    `${name}, bugun 15 daqiqangiz bepul turibdi 🎙\n\n` +
    `Xato qilish mumkin — Tiloch'da hamma mashq qilyapti. Bir bosishda sherik topamiz.\n\n` +
    `<i>15 free minutes are waiting for you today.</i>`,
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
      buttonText: '🎙 Gapirishni boshlash',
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
      `📊 <b>Haftalik natijangiz</b>\n\n` +
      `Zo'r, <b>${displayName(row)}</b>!\n\n` +
      `🎙 Suhbatlar: <b>${row.sessions}</b>\n` +
      `⏱ Vaqt: <b>${formatTime(row.minutes)}</b>\n` +
      (row.rank <= 10 ? `🏆 O'rin: <b>${row.rank}</b>\n\n` : `\n`) +
      `Davom eting — har bir suhbat muhim.`;

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '📊 Ilovani ochish',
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
