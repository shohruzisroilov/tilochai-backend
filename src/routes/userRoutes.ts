import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { sanitizeUser } from './authRoutes.js';
import {
  generateReferralCode,
  buildReferralLink,
  DAYS_PER_REFERRAL,
  MINUTES_PER_REFERRAL,
  getWeeklyTopReferrers,
  getUserWeeklyReferralStats,
} from '../services/referralService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import { tashkentToday, dateToString } from '../utils/timezone.js';

const VALID_LANGS = ['uz', 'ru', 'en'];
const VALID_LEVELS = [1, 2, 3, 4, 5, 6];
const VALID_GENDERS = ['male', 'female'];

/** Adds `days` to a YYYY-MM-DD string without going through a Date's local timezone. */
function shiftDayString(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return shifted.toISOString().slice(0, 10);
}

async function getUserStreak(userId: string) {
  try {
    const rows = await prisma.$queryRaw<Array<{ day: string; today: string }>>`
      SELECT day, to_char((now() AT TIME ZONE 'Asia/Tashkent'), 'YYYY-MM-DD') AS today
      FROM (
        SELECT DISTINCT
               to_char((s.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day
         FROM sessions s
         WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
           AND s.status = 'ended'
           AND s.ended_at IS NOT NULL
           AND (s.minutes_counted = true OR EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) >= 30)
        UNION
        SELECT DISTINCT
               to_char((gp.left_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day
         FROM group_room_participants gp
         WHERE gp.user_id = ${userId}::uuid
           AND gp.status IN ('left', 'kicked')
           AND gp.left_at IS NOT NULL
           AND gp.billing_started_at IS NOT NULL
           AND (gp.minutes_counted = true OR EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) >= 30)
      ) combined
      ORDER BY day DESC
      LIMIT 180
    `;

    const daysSet = new Set(rows.map((r) => r.day));

    const todayStr =
      rows[0]?.today ?? tashkentToday();

    const hasPracticedToday = daysSet.has(todayStr);

    let streak = 0;
    let checkStr = hasPracticedToday ? todayStr : shiftDayString(todayStr, -1);

    while (daysSet.has(checkStr)) {
      streak++;
      checkStr = shiftDayString(checkStr, -1);
    }

    // Calculate longest historical streak
    const sortedDays = Array.from(daysSet).sort();
    let longestStreak = 0;
    let currentRun = 0;
    let prevDay: string | null = null;

    for (const d of sortedDays) {
      if (prevDay && shiftDayString(prevDay, 1) === d) {
        currentRun++;
      } else {
        currentRun = 1;
      }
      if (currentRun > longestStreak) {
        longestStreak = currentRun;
      }
      prevDay = d;
    }

    longestStreak = Math.max(longestStreak, streak);

    return { streakCount: streak, longestStreak, hasPracticedToday };
  } catch (e) {
    return { streakCount: 0, longestStreak: 0, hasPracticedToday: false };
  }
}

const router = Router();
router.use(authenticate);

router.get('/me', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let statsRows: any[] = [];
    try {
      statsRows = await prisma.$queryRaw<Array<{
        total_sessions: number;
        total_minutes: number;
        unique_partners: number;
        avg_rating: number;
        rating_count: number;
      }>>`
        SELECT
           (
             (
               SELECT COUNT(DISTINCT s.id)::int
               FROM sessions s
               WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
                 AND s.status = 'ended'
             )
             +
             (
               SELECT COUNT(DISTINCT gp.id)::int
               FROM group_room_participants gp
               WHERE gp.user_id = ${userId}::uuid
                 AND gp.status IN ('left', 'kicked')
                 AND gp.billing_started_at IS NOT NULL
                 AND gp.left_at IS NOT NULL
                 AND EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) >= 30
             )
           ) AS total_sessions,
           (
             (
               SELECT COALESCE(SUM(
                 LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, 60)
               ), 0)::int
               FROM sessions s
               WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
                 AND s.status = 'ended'
             )
             +
             (
               SELECT COALESCE(SUM(
                 LEAST(EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) / 60, 60)
               ), 0)::int
               FROM group_room_participants gp
               WHERE gp.user_id = ${userId}::uuid
                 AND gp.status IN ('left', 'kicked')
                 AND gp.billing_started_at IS NOT NULL
                 AND gp.left_at IS NOT NULL
                 AND EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) >= 30
             )
           ) AS total_minutes,
           (
             SELECT COUNT(DISTINCT CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END)::int
             FROM sessions s
             WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
               AND s.status = 'ended'
               AND s.kind = 'human'
           ) AS unique_partners,
           (
             SELECT COALESCE(AVG(score), 0)::numeric(3,1)
             FROM ratings
             WHERE rated_id = ${userId}::uuid
           ) AS avg_rating,
           (
             SELECT COUNT(*)::int
             FROM ratings
             WHERE rated_id = ${userId}::uuid
           ) AS rating_count
      `;
    } catch (e: any) {
      console.warn('[User] /me stats query failed:', e?.message);
    }

    let recentSessionsRows: Array<any> = [];
    try {
      recentSessionsRows = await prisma.$queryRaw<Array<any>>`
        SELECT * FROM (
          SELECT
             s.id, s.status, s.started_at, s.ended_at, s.kind,
             CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(NULLIF(ub.display_name, ''), NULLIF(ub.username, ''), 'Speaking Partner') ELSE COALESCE(NULLIF(ua.display_name, ''), NULLIF(ua.username, ''), 'Speaking Partner') END AS partner_name,
             CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.avatar_url   ELSE ua.avatar_url   END AS partner_avatar_url,
             CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.native_lang  ELSE ua.native_lang  END AS partner_native_lang,
             CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.learning_lang ELSE ua.learning_lang END AS partner_learning_lang,
             CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(ub.is_premium, false) ELSE COALESCE(ua.is_premium, false) END AS partner_is_premium
           FROM sessions s
           LEFT JOIN users ua ON ua.id = s.user_a_id
           LEFT JOIN users ub ON ub.id = s.user_b_id
           WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
             AND s.status = 'ended'
             AND s.kind <> 'ai'
          UNION ALL
          SELECT
             gp.id, gp.status, gp.billing_started_at AS started_at, gp.left_at AS ended_at, 'group'::varchar AS kind,
             gr.title AS partner_name,
             NULL::text AS partner_avatar_url,
             'en'::varchar AS partner_native_lang,
             'en'::varchar AS partner_learning_lang,
             false AS partner_is_premium
           FROM group_room_participants gp
           JOIN group_rooms gr ON gr.id = gp.room_id
           WHERE gp.user_id = ${userId}::uuid
             AND gp.status IN ('left', 'kicked')
             AND gp.billing_started_at IS NOT NULL
             AND gp.left_at IS NOT NULL
             AND EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) >= 30
        ) recent
        ORDER BY ended_at DESC
        LIMIT 10
      `;
    } catch (e: any) {
      console.warn('[User] /me recentSessions query failed:', e?.message);
    }

    const streakInfo = await getUserStreak(userId);

    return res.json({
      user: sanitizeUser(user),
      stats: {
        ...(statsRows[0] || { total_sessions: 0, total_minutes: 0, avg_rating: 0 }),
        streakCount: streakInfo.streakCount,
        longestStreak: streakInfo.longestStreak,
        hasPracticedToday: streakInfo.hasPracticedToday,
      },
      recentSessions: recentSessionsRows,
    });
  } catch (err: any) {
    console.error('[User] /me error:', err);
    return res.status(500).json({ error: 'Failed to load user profile', message: err?.message });
  }
});

const activityQuerySchema = z.object({
  range: z.enum(['week', 'month', 'all']).optional(),
});

router.get('/stats/activity', validateQuery(activityQuerySchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const query = req.query as { range?: 'week' | 'month' | 'all' };
    const range = query.range || 'week';

    const minutesExpr = Prisma.raw(`LEAST(EXTRACT(EPOCH FROM (a.ended_at - a.started_at)) / 60, 60)`);
    const activitySubquery = Prisma.raw(`
      (
        SELECT s.id, s.started_at, s.ended_at
          FROM sessions s
         WHERE (s.user_a_id = $1::uuid OR s.user_b_id = $1::uuid)
           AND s.status = 'ended'
           AND s.ended_at IS NOT NULL
           AND s.started_at IS NOT NULL
        UNION ALL
        SELECT gp.id, gp.billing_started_at AS started_at, gp.left_at AS ended_at
          FROM group_room_participants gp
         WHERE gp.user_id = $1::uuid
           AND gp.status IN ('left', 'kicked')
           AND gp.billing_started_at IS NOT NULL
           AND gp.left_at IS NOT NULL
           AND EXTRACT(EPOCH FROM (gp.left_at - gp.billing_started_at)) >= 30
      )
    `);

    if (range === 'all') {
      const rows = await prisma.$queryRaw<Array<{ key: string; minutes: number; sessions: number }>>`
        WITH bounds AS (
           SELECT
             date_trunc('month', COALESCE(
               MIN(((a.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')),
               (now() AT TIME ZONE 'Asia/Tashkent')
             )) AS start_m,
             date_trunc('month', (now() AT TIME ZONE 'Asia/Tashkent')) AS end_m
           FROM ${activitySubquery} a
         )
         SELECT to_char(d.month, 'YYYY-MM') AS key,
           COALESCE(SUM(${minutesExpr}), 0)::int AS minutes,
           COUNT(a.id)::int AS sessions
         FROM bounds b,
           generate_series(b.start_m, b.end_m, interval '1 month') AS d(month)
         LEFT JOIN ${activitySubquery} a
           ON date_trunc('month', ((a.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')) = d.month
         GROUP BY d.month
         ORDER BY d.month
      `;
      return res.json({ range, granularity: 'month', buckets: rows });
    }

    const days = range === 'month' ? 30 : 7;
    const rows = await prisma.$queryRaw<Array<{ key: string; minutes: number; sessions: number }>>`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS key,
         COALESCE(SUM(${minutesExpr}), 0)::int AS minutes,
         COUNT(a.id)::int AS sessions
       FROM generate_series(
         (now() AT TIME ZONE 'Asia/Tashkent')::date - (${days}::int - 1) * interval '1 day',
         (now() AT TIME ZONE 'Asia/Tashkent')::date,
         interval '1 day'
       ) AS d(day)
       LEFT JOIN ${activitySubquery} a
         ON ((a.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')::date = d.day::date
       GROUP BY d.day
       ORDER BY d.day
    `;
    return res.json({ range, granularity: 'day', buckets: rows });
  } catch (err: any) {
    console.error('[User] /stats/activity error:', err);
    return res.status(500).json({ error: 'Failed to load activity', message: err?.message });
  }
});

router.get('/invite', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { referralCode: true, referralCount: true, isPremium: true, premiumUntil: true, bonusMinutes: true, dailyMinutes: true, dailyResetAt: true },
    });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let code = user.referralCode;
    if (!code) {
      code = generateReferralCode();
      await prisma.user.update({
        where: { id: userId },
        data: { referralCode: code },
      }).catch(() => {});
    }

    const [link, weeklyTop, weeklyMe] = await Promise.all([
      buildReferralLink(code),
      getWeeklyTopReferrers(3),
      getUserWeeklyReferralStats(userId),
    ]);

    const todayStr = tashkentToday();
    const resetStr = dateToString(user.dailyResetAt) || '';
    const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
    const bonusMinutes = user.bonusMinutes || 0;
    const dailyFreeMinutes = getSettingIntSync('daily_free_minutes');
    const isUnlimited = Boolean(user.isPremium) || dailyFreeMinutes <= 0;
    const availableMinutes = isUnlimited
      ? Infinity
      : Math.max(0, dailyFreeMinutes - usedToday) + bonusMinutes;

    return res.json({
      referralCode: code,
      referralLink: link,
      referralCount: user.referralCount || 0,
      bonusMinutes,
      availableMinutes,
      dailyFreeMinutes,
      minutesPerReferral: MINUTES_PER_REFERRAL,
      daysPerReferral: DAYS_PER_REFERRAL,
      isPremium: user.isPremium || false,
      premiumUntil: user.premiumUntil || null,
      weeklyTop: weeklyTop.map((u) => ({
        id: u.id,
        name: u.display_name || u.username || 'Anonymous',
        count: u.weekly_count,
      })),
      weeklyCount: weeklyMe.count,
      weeklyRank: weeklyMe.rank,
    });
  } catch (err: any) {
    console.error('[User] /invite error:', err);
    return res.status(500).json({ error: 'Failed to load invite info', message: err?.message });
  }
});

const updateMeSchema = z.object({
  nativeLang: z.string().optional(),
  learningLang: z.string().optional(),
  level: z.number().int().min(1).max(6).optional(),
  gender: z.string().nullable().optional(),
});

router.put('/me', validateBody(updateMeSchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const body = req.body as any;
    const { nativeLang, learningLang, level } = body;

    const hasGender = Object.prototype.hasOwnProperty.call(body, 'gender');
    const gender = hasGender && body.gender !== '' ? (body.gender ?? null) : null;

    const errors: string[] = [];
    if (nativeLang && !VALID_LANGS.includes(nativeLang)) errors.push('Invalid nativeLang');
    if (learningLang && !VALID_LANGS.includes(learningLang)) errors.push('Invalid learningLang');
    if (level && !VALID_LEVELS.includes(Number(level))) errors.push('level must be between 1 and 6');
    if (hasGender && gender !== null && !VALID_GENDERS.includes(gender)) errors.push('Invalid gender');
    if (nativeLang && learningLang && nativeLang === learningLang) {
      errors.push('nativeLang and learningLang must be different');
    }

    if (errors.length) {
      return res.status(400).json({ error: errors.join('; ') });
    }

    const updateData: any = {
      hasOnboarded: true,
    };
    if (nativeLang) updateData.nativeLang = nativeLang;
    if (learningLang) updateData.learningLang = learningLang;
    if (level) updateData.level = Number(level);
    if (hasGender) updateData.gender = gender;

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
    });

    return res.json({ user: sanitizeUser(updatedUser) });
  } catch (err: any) {
    console.error('[User] PUT /me error:', err);
    return res.status(500).json({ error: 'Failed to update profile', message: err?.message });
  }
});

const updateNotificationsSchema = z.object({
  matchPingsEnabled: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
});

router.put('/me/notifications', validateBody(updateNotificationsSchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const { matchPingsEnabled, remindersEnabled } = req.body as any;

    const updateData: any = {};
    if (typeof matchPingsEnabled === 'boolean') updateData.matchPingsEnabled = matchPingsEnabled;
    if (typeof remindersEnabled === 'boolean') {
      updateData.remindersEnabled = remindersEnabled;
      if (!remindersEnabled) updateData.matchPingsEnabled = false;
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
    });

    return res.json({ user: sanitizeUser(updatedUser) });
  } catch (err: any) {
    console.error('[User] PUT /me/notifications error:', err);
    return res.status(500).json({ error: 'Failed to update notifications', message: err?.message });
  }
});

router.get('/me/ratings', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;

    const ratings = await prisma.$queryRaw<Array<{
      id: string;
      score: number;
      created_at: string;
      rater_name: string | null;
      rater_avatar_url: string | null;
    }>>`
      SELECT
         r.id,
         r.score,
         r.created_at,
         u.display_name AS rater_name,
         u.avatar_url AS rater_avatar_url
       FROM ratings r
       LEFT JOIN users u ON u.id = r.rater_id
       WHERE r.rated_id = ${userId}::uuid
       ORDER BY r.created_at DESC
       LIMIT 50
    `;

    return res.json({ ratings });
  } catch (err: any) {
    console.error('[User] GET /me/ratings error:', err);
    return res.status(500).json({ error: 'Failed to load ratings', message: err?.message });
  }
});

export { router as userRoutes };
