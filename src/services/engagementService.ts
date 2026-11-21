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

// Optimal notification schedule (Tashkent Time)
const HOUR_DAILY_RECHARGE = 10; // 10:00 - Morning free limit refreshed (Endowment effect)
const HOUR_INACTIVE = 17;       // 17:00 - Gentle re-engagement for inactive learners
const HOUR_WEEKLY = 18;         // 18:00 - Sunday weekly accomplishments (Progress & pride)
const HOUR_EVENING_PEAK = 19;   // 19:00 - Evening peak traffic & social proof (FOMO)
const HOUR_STREAK = 21;         // 21:00 - Loss aversion streak emergency protection

function displayName(row: { display_name?: string | null; username?: string | null }): string {
  return escapeHtml(row.display_name || (row.username ? `@${row.username}` : 'doʻstim'));
}

/* ─────────────────────────────────────────────────────────
 * 1. DAILY RECHARGE NOTIFICATIONS (10:00)
 * Psychology: Fresh Opportunity + Habit Trigger + Free Gift
 * ───────────────────────────────────────────────────────── */
const DAILY_RECHARGE_TEMPLATES = [
  ({ name }: { name: string }) =>
    `☀️ <b>Bugungi 15 bepul daqiqangiz tayyor!</b>\n\n` +
    `Xayrli tong, <b>${name}</b>! Kuningizni 5 daqiqalik jonli inglizcha suhbat bilan boshlang ☕️🇬🇧\n\n` +
    `Ertalab gaplashish miyani tezroq ingliz tiliga moslashtiradi. Hoziroq sinab ko'ring!\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,

  ({ name }: { name: string }) =>
    `🎙 <b>Yangi kun — yangi speaking imkoniyati!</b>\n\n` +
    `Salom <b>${name}</b>! Bugungi limitingiz to'liq yangilandi (15 min bepul).\n\n` +
    `O'z darajangizdagi partner bilan jonli gaplashib, tilingizni erkinlashtiring 💬\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,
];

async function sendDailyRecharge() {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username
    FROM users u
    WHERE u.telegram_id IS NOT NULL
      AND u.bot_blocked = false
      AND u.reminders_enabled = true
      AND (u.is_premium = false OR u.is_premium IS NULL)
      AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
      AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
      AND EXISTS (
        SELECT 1 FROM sessions s
        WHERE (s.user_a_id = u.id OR s.user_b_id = u.id)
          AND s.status = 'ended'
          AND s.ended_at > now() - interval '14 days'
      )
      AND NOT EXISTS (
        SELECT 1 FROM sessions s2
        WHERE (s2.user_a_id = u.id OR s2.user_b_id = u.id)
          AND (s2.started_at AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date
      )
    LIMIT 100
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(DAILY_RECHARGE_TEMPLATES)({ name: displayName(row) });
    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '☀️ 15 daqiqani boshlash',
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
  if (sent > 0) console.log(`[engagement] daily recharge pings sent: ${sent}`);
}

/* ─────────────────────────────────────────────────────────
 * 2. EVENING PEAK & SOCIAL PROOF NOTIFICATIONS (19:00)
 * Psychology: Social Proof (Bandwagon) + Community FOMO
 * ───────────────────────────────────────────────────────── */
const EVENING_PEAK_TEMPLATES = [
  ({ name, levelName }: { name: string; levelName: string }) =>
    `👥 <b>Hozir online suhbatdoshlar juda ko'p!</b>\n\n` +
    `Salom <b>${name}</b>! Kechki soatlarda speaking xonalarida qizg'in suhbatlar ketyapti.\n\n` +
    `Aynan sizning darajangizdagi (<b>${levelName}</b>) suhbatdoshlar hozir sizni kutishmoqda. 5 daqiqa gaplashamizmi? 🇬🇧\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,

  ({ name }: { name: string }) =>
    `🔥 <b>Jonli muloqot vaqti keldi!</b>\n\n` +
    `<b>${name}</b>, ish va o'qishdan keyin inglizcha gaplashish — amaliyot qilishning eng zo'r payti!\n\n` +
    `Birgina qo'ng'iroq bilan bugungi speaking maqsadiga yeting 🚀\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,
];

async function sendEveningPeak() {
  const rows = await prisma.$queryRaw<Array<{ id: string; telegram_id: bigint; display_name: string | null; username: string | null; level: number }>>`
    SELECT u.id, u.telegram_id, u.display_name, u.username, u.level
    FROM users u
    WHERE u.telegram_id IS NOT NULL
      AND u.bot_blocked = false
      AND u.reminders_enabled = true
      AND u.unanswered_pings < ${MAX_UNANSWERED_PINGS}
      AND (u.notif_count_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date)
      AND EXISTS (
        SELECT 1 FROM sessions s
        WHERE (s.user_a_id = u.id OR s.user_b_id = u.id)
          AND s.status = 'ended'
          AND s.ended_at > now() - interval '10 days'
      )
      AND NOT EXISTS (
        SELECT 1 FROM sessions s2
        WHERE (s2.user_a_id = u.id OR s2.user_b_id = u.id)
          AND (s2.started_at AT TIME ZONE ${TZ})::date = (now() AT TIME ZONE ${TZ})::date
      )
    LIMIT 100
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(EVENING_PEAK_TEMPLATES)({
      name: displayName(row),
      levelName: getLevelLabel(row.level),
    });
    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '👥 Partner topish (Jonli)',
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
  if (sent > 0) console.log(`[engagement] evening peak pings sent: ${sent}`);
}

/* ─────────────────────────────────────────────────────────
 * 3. STREAK LOSS AVERSION NOTIFICATIONS (21:00)
 * Psychology: Loss Aversion + Ego Preservation + Urgency
 * ───────────────────────────────────────────────────────── */
const STREAK_TEMPLATES = [
  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `🔥 <b>${name}, ${streak} kunlik seriyangiz o'chib qolmasin!</b>\n\n` +
    `Bugun hali inglizcha gaplashmadingiz. Yarim tungacha bor-yo'g'i <b>${hoursLeft} soat</b> qoldi!\n\n` +
    `Ketma-ket <b>${streak} kunlik</b> mehnatingizni yo'qotib qo'ymang. Seriyani saqlab qolish uchun atigi <b>3 daqiqa</b> speaking yetarli 🎙\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,

  ({ name, streak }: { name: string; streak: number }) =>
    `⚡️ <b>Olov so'nish arafasida! (${streak} kun)</b>\n\n` +
    `<b>${name}</b>, siz ketma-ket ${streak} kundan beri amaliyot qilyapsiz. Bu ajoyib intizom!\n\n` +
    `Bugungi kunni bo'sh o'tkazib yubormang. Hozir 1 ta sherik bilan tezda gaplashib oling 👇\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,

  ({ name, streak, hoursLeft }: { name: string; streak: number; hoursLeft: number }) =>
    `⏳ <b>Vaqt kam qoldi: ${streak} kunlik seriya xavf ostida!</b>\n\n` +
    `<b>${name}</b>, yarim tungacha <b>${hoursLeft} soat</b> qoldi. Tilingiz charxlanishi uchun har kungi uzluksizlik eng muhimi!\n\n` +
    `Bitta qisqa suhbat va seriyangiz xavfsiz davom etadi 🚀\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,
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
       AND r.len >= 1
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
      buttonText: '🔥 Seriyani saqlash',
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
 * 4. INACTIVE RE-ENGAGEMENT NOTIFICATIONS (17:00)
 * Psychology: Empathy + Low Barrier to Entry + Fresh Reset
 * ───────────────────────────────────────────────────────── */
const INACTIVE_TEMPLATES = [
  ({ name, days }: { name: string; days: number }) =>
    `👋 <b>${name}, sizni sog'indik!</b>\n\n` +
    `Oxirgi suhbatingizdan beri <b>${days} kun</b> o'tib ketdi. Qiyin mavzular shart emas — bor-yo'g'i 3 daqiqa gaplashish ham tilingiz zanglab qolmasligi uchun kifoya!\n\n` +
    `Bugun 15 bepul daqiqangiz bor. Qaytish uchun eng qulay payt 🎙\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,

  ({ name, days }: { name: string; days: number }) =>
    `💡 <b>Ingliz tilida erkin gapirish maqsadingiz esingizdami?</b>\n\n` +
    `<b>${name}</b>, ${days} kundan beri gaplashmadingiz, lekin xavotir olmang — qayta boshlash juda oson!\n\n` +
    `O'zingizga qulay sherik toping va 5 daqiqa suhbatlashing. Boshlash uchun pastdagi tugmani bosing 👇\n\n` +
    `<i>Bildirishnomalarni sozlash: /mute</i>`,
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
            OR u.last_inactive_notified_at < now() - interval '5 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING max(s.ended_at) < now() - interval '3 days'
        AND max(s.ended_at) > now() - interval '30 days'
     LIMIT 100
  `;

  let sent = 0;
  for (const row of rows) {
    const text = pick(INACTIVE_TEMPLATES)({ name: displayName(row), days: row.days });

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '🎙 Qaytish va gaplashish',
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
 * 5. WEEKLY PROGRESS SUMMARY (Sunday 18:00)
 * Psychology: Accomplishment + Leaderboard Standing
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
            OR u.last_weekly_at < now() - interval '5 days')
     GROUP BY u.id, u.telegram_id, u.display_name, u.username
     HAVING COUNT(DISTINCT s.id) > 0
     ORDER BY minutes DESC, sessions DESC
     LIMIT 100
  `;

  let sent = 0;
  const rankedRows = rows.map((row, i) => ({ ...row, rank: i + 1 }));

  for (const row of rankedRows) {
    const text =
      `📊 <b>Haftalik speaking natijalaringiz</b>\n\n` +
      `Salom <b>${displayName(row)}</b>! Ushbu haftada ajoyib natija ko'rsatdingiz:\n\n` +
      `🎙 Suhbatlar soni: <b>${row.sessions} ta</b>\n` +
      `⏱ Umumiy amaliyot: <b>${formatTime(row.minutes)}</b>\n` +
      `🏆 Haftalik reytingda: <b>#${row.rank}-o'rin</b>\n\n` +
      `Kelasi haftani ham kuchli start bilan boshlang! 🚀\n\n` +
      `<i>Bildirishnomalarni sozlash: /mute</i>`;

    if (await deliver({ id: row.id, telegramId: row.telegram_id }, text, {
      buttonText: '📊 Natijamni koʻrish',
      silent: false,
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

    if (hour === HOUR_DAILY_RECHARGE) await sendDailyRecharge();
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
  console.log('Engagement scheduler started with full marketing & retention suite');
  return interval;
}
