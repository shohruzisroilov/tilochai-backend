import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { sanitizeUser, isPremiumActive } from './authRoutes.js';
import {
  generateReferralCode,
  buildReferralLink,
  DAYS_PER_REFERRAL,
  MINUTES_PER_REFERRAL,
} from '../services/referralService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { prisma } from '../db/prisma.js';
import { validateBody } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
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

/** Exported for the in-call partner card (sessionRoutes), which shows the partner streak. */
export async function getUserStreak(userId: string) {
  try {
    const rows = await prisma.$queryRaw<Array<{ day: string; today: string }>>`
      SELECT DISTINCT
             to_char((s.ended_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day,
             to_char((now() AT TIME ZONE 'Asia/Tashkent'), 'YYYY-MM-DD') AS today
       FROM sessions s
       WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
         AND s.status = 'ended'
         AND s.ended_at IS NOT NULL
         AND (s.minutes_counted = true OR EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) >= 30)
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

    const [statsRows, recentSessionsRows, streakInfo] = await Promise.all([
      prisma.$queryRaw<Array<{
        total_sessions: number;
        total_minutes: number;
        unique_partners: number;
        avg_rating: number;
        rating_count: number;
      }>>`
        WITH sess AS (
          SELECT
            COUNT(*)::int AS total_sessions,
            COALESCE(SUM(LEAST(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60, 60)), 0)::int AS total_minutes,
            COUNT(DISTINCT CASE
              WHEN kind = 'human' THEN (CASE WHEN user_a_id = ${userId}::uuid THEN user_b_id ELSE user_a_id END)
              ELSE NULL
            END)::int AS unique_partners
          FROM sessions
          WHERE (user_a_id = ${userId}::uuid OR user_b_id = ${userId}::uuid)
            AND status = 'ended'
        ),
        rat AS (
          SELECT
            COALESCE(AVG(score), 0)::numeric(3,1) AS avg_rating,
            COUNT(*)::int AS rating_count,
            COUNT(*) FILTER (WHERE score >= 4)::int AS good_count,
            COUNT(*) FILTER (WHERE score < 4)::int AS bad_count
          FROM ratings
          WHERE rated_id = ${userId}::uuid
        )
        SELECT sess.total_sessions, sess.total_minutes, sess.unique_partners, rat.avg_rating, rat.rating_count,
               rat.good_count, rat.bad_count
        FROM sess, rat
      `.catch((e: any) => {
        console.warn('[User] /me stats query failed:', e?.message);
        return [] as any[];
      }),
      prisma.$queryRaw<Array<any>>`
        SELECT
           s.id, s.status, s.started_at, s.ended_at, s.kind,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END AS partner_id,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(NULLIF(ub.display_name, ''), NULLIF(ub.username, ''), 'Speaking Partner') ELSE COALESCE(NULLIF(ua.display_name, ''), NULLIF(ua.username, ''), 'Speaking Partner') END AS partner_name,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.avatar_url   ELSE ua.avatar_url   END AS partner_avatar_url,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.native_lang  ELSE ua.native_lang  END AS partner_native_lang,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.learning_lang ELSE ua.learning_lang END AS partner_learning_lang,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(ub.is_premium, false) ELSE COALESCE(ua.is_premium, false) END AS partner_is_premium,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.level ELSE ua.level END AS partner_level,
           CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.gender ELSE ua.gender END AS partner_gender,
           (SELECT COUNT(*) FROM ratings rg WHERE rg.rated_id = (CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END) AND rg.score >= 4)::int AS partner_good_count,
           (SELECT COUNT(*) FROM ratings rb WHERE rb.rated_id = (CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END) AND rb.score < 4)::int AS partner_bad_count,
           (SELECT r.score FROM ratings r WHERE r.session_id = s.id AND r.rater_id = ${userId}::uuid LIMIT 1)::int AS my_rating,
           (
             SELECT f.status
             FROM friendships f
             WHERE (
               (f.requester_id = ${userId}::uuid AND f.addressee_id = (CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END))
               OR (f.addressee_id = ${userId}::uuid AND f.requester_id = (CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END))
             )
             AND f.status IN ('accepted', 'pending')
             LIMIT 1
           ) AS friendship_status,
           -- Length of the talk for "Recent sessions" (Profile) and call history; null-safe.
           COALESCE(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)), 0)::int AS duration_seconds
         FROM sessions s
         LEFT JOIN users ua ON ua.id = s.user_a_id
         LEFT JOIN users ub ON ub.id = s.user_b_id
         WHERE (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
           AND s.status = 'ended'
           AND s.kind <> 'ai'
         ORDER BY s.ended_at DESC
         LIMIT 10
      `.catch((e: any) => {
        console.warn('[User] /me recentSessions query failed:', e?.message);
        return [] as Array<any>;
      }),
      getUserStreak(userId),
    ]);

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
    return res.status(500).json({ error: 'Failed to load user profile' }); // ichki xato matni faqat logda;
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

    const link = await buildReferralLink(code);

    const todayStr = tashkentToday();
    const resetStr = dateToString(user.dailyResetAt) || '';
    const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
    const bonusMinutes = user.bonusMinutes || 0;
    const dailyFreeMinutes = getSettingIntSync('daily_free_minutes');
    const premiumActive = isPremiumActive(user);
    const isUnlimited = premiumActive || dailyFreeMinutes <= 0;
    const availableMinutes = isUnlimited
      ? Infinity
      : Math.max(0, dailyFreeMinutes - usedToday) + bonusMinutes;

    // Last few friends who joined with this link (design-reference/11._invite "+15m credited" list).
    // Names are shortened to "First L." — the inviter only needs to recognise them.
    const recentRows = await prisma.referral.findMany({
      where: { referrerId: userId },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: { createdAt: true, referred: { select: { displayName: true, username: true } } },
    }).catch(() => [] as Array<{ createdAt: Date | null; referred: { displayName: string | null; username: string | null } }>);
    const recentReferrals = recentRows.map((r) => {
      const raw = (r.referred?.displayName || r.referred?.username || 'Friend').trim();
      const [first, second] = raw.split(/\s+/);
      return {
        name: second ? `${first} ${second[0].toUpperCase()}.` : first,
        joinedAt: r.createdAt,
        minutes: MINUTES_PER_REFERRAL,
      };
    });

    return res.json({
      referralCode: code,
      recentReferrals,
      referralLink: link,
      referralCount: user.referralCount || 0,
      bonusMinutes,
      availableMinutes,
      dailyFreeMinutes,
      minutesPerReferral: MINUTES_PER_REFERRAL,
      daysPerReferral: DAYS_PER_REFERRAL,
      isPremium: premiumActive,
      premiumUntil: user.premiumUntil || null,
    });
  } catch (err: any) {
    console.error('[User] /invite error:', err);
    return res.status(500).json({ error: 'Failed to load invite info' }); // ichki xato matni faqat logda;
  }
});

const VALID_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_SAVED_QUESTIONS_PER_USER = 200;

export function isValidAvatarUrl(val: string): boolean {
  if (typeof val !== 'string' || !val) return false;
  if (val.startsWith('https://')) {
    if (val.length > 500) return false;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:' && parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }
  if (val.length <= 180_000 && VALID_DATA_IMAGE_RE.test(val)) return true;
  return false;
}

const updateMeSchema = z.object({
  nativeLang: z.string().optional(),
  learningLang: z.string().optional(),
  level: z.number().int().min(1).max(6).optional(),
  gender: z.string().nullable().optional(),
  bio: z.string().max(80).nullable().optional(),
  avatarUrl: z.string().max(180_000).nullable().optional(),
});

router.put('/me', writeLimiter, validateBody(updateMeSchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const body = req.body as any;
    const { nativeLang, learningLang, level } = body;

    const hasGender = Object.prototype.hasOwnProperty.call(body, 'gender');
    const gender = hasGender && body.gender !== '' ? (body.gender ?? null) : null;
    const hasBio = Object.prototype.hasOwnProperty.call(body, 'bio');
    const bio = hasBio ? (typeof body.bio === 'string' && body.bio.trim() ? body.bio.trim().slice(0, 80) : null) : undefined;
    const hasAvatarUrl = Object.prototype.hasOwnProperty.call(body, 'avatarUrl');
    const rawAvatarUrl = hasAvatarUrl && typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : null;
    const avatarUrl = hasAvatarUrl ? (rawAvatarUrl || null) : undefined;

    const errors: string[] = [];
    if (nativeLang && !VALID_LANGS.includes(nativeLang)) errors.push('Invalid nativeLang');
    if (learningLang && !VALID_LANGS.includes(learningLang)) errors.push('Invalid learningLang');
    if (level && !VALID_LEVELS.includes(Number(level))) errors.push('level must be between 1 and 6');
    if (hasGender && gender !== null && !VALID_GENDERS.includes(gender)) errors.push('Invalid gender');
    if (hasAvatarUrl && avatarUrl != null && !isValidAvatarUrl(avatarUrl)) {
      errors.push('Invalid avatarUrl');
    }
    if (nativeLang && learningLang && nativeLang === learningLang) {
      errors.push('nativeLang and learningLang must be different');
    }

    if (errors.length) {
      return res.status(400).json({ error: errors.join('; ') });
    }

    // Also enforce nativeLang !== learningLang when only one language is updated.
    if ((nativeLang && !learningLang) || (!nativeLang && learningLang)) {
      const existing = await prisma.user.findUnique({
        where: { id: userId },
        select: { nativeLang: true, learningLang: true },
      });
      if (!existing) {
        return res.status(404).json({ error: 'User not found' });
      }
      const nextNative = nativeLang ?? existing.nativeLang;
      const nextLearning = learningLang ?? existing.learningLang;
      if (nextNative === nextLearning) {
        return res.status(400).json({ error: 'nativeLang and learningLang must be different' });
      }
    }

    const updateData: any = {
      hasOnboarded: true,
    };
    if (nativeLang) updateData.nativeLang = nativeLang;
    if (learningLang) updateData.learningLang = learningLang;
    if (level) updateData.level = Number(level);
    if (hasGender) updateData.gender = gender;
    if (hasBio) updateData.bio = bio;
    if (hasAvatarUrl) updateData.avatarUrl = avatarUrl;

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
    });

    return res.json({ user: sanitizeUser(updatedUser) });
  } catch (err: any) {
    console.error('[User] PUT /me error:', err);
    return res.status(500).json({ error: 'Failed to update profile' }); // ichki xato matni faqat logda;
  }
});

const updateNotificationsSchema = z.object({
  matchPingsEnabled: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
});

router.put('/me/notifications', writeLimiter, validateBody(updateNotificationsSchema), async (req: Request, res: Response) => {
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
    return res.status(500).json({ error: 'Failed to update notifications' }); // ichki xato matni faqat logda;
  }
});

router.get('/me/ratings', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50) : 20;
    const rawOffset = Number(req.query.offset);
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

    const rows = await prisma.$queryRaw<Array<{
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
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ${limit + 1}
       OFFSET ${offset}
    `;

    const hasMore = rows.length > limit;
    const ratings = hasMore ? rows.slice(0, limit) : rows;
    return res.json({ ratings, pagination: { limit, offset, hasMore } });
  } catch (err: any) {
    console.error('[User] GET /me/ratings error:', err);
    return res.status(500).json({ error: 'Failed to load ratings' }); // ichki xato matni faqat logda;
  }
});

// ─── Saved IELTS Speaking Questions ─────────────────────────────────────────
const saveQuestionSchema = z.object({
  part: z.number().int().min(1).max(3),
  topicId: z.string().trim().min(1).max(80),
  index: z.number().int().min(0).max(500).optional().default(0),
  topicTitle: z.string().trim().min(1).max(160),
  text: z.string().trim().min(1).max(2000),
});

function serializeSavedQuestion(row: {
  part: number;
  topicId: string;
  questionIndex: number;
  topicTitle: string;
  text: string;
  createdAt: Date;
}) {
  return {
    id: `${row.part}:${row.topicId}:${row.questionIndex}`,
    part: row.part,
    topicId: row.topicId,
    index: row.questionIndex,
    topicTitle: row.topicTitle,
    text: row.text,
    question: row.text,
    savedAt: row.createdAt.toISOString(),
  };
}

router.get('/saved-questions', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const rows = await prisma.savedQuestion.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: MAX_SAVED_QUESTIONS_PER_USER,
    });
    return res.json({ questions: rows.map(serializeSavedQuestion) });
  } catch (err: any) {
    console.error('[User] GET /saved-questions error:', err);
    return res.status(500).json({ error: 'Failed to load saved questions' });
  }
});

router.post('/saved-questions', writeLimiter, validateBody(saveQuestionSchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const { part, topicId, index, topicTitle, text } = req.body as z.infer<typeof saveQuestionSchema>;

    const existing = await prisma.savedQuestion.findUnique({
      where: {
        userId_part_topicId_questionIndex: {
          userId,
          part,
          topicId,
          questionIndex: index,
        },
      },
    });

    if (!existing) {
      const count = await prisma.savedQuestion.count({ where: { userId } });
      if (count >= MAX_SAVED_QUESTIONS_PER_USER) {
        return res.status(400).json({ error: `You can save up to ${MAX_SAVED_QUESTIONS_PER_USER} questions` });
      }
    }

    const saved = await prisma.savedQuestion.upsert({
      where: {
        userId_part_topicId_questionIndex: {
          userId,
          part,
          topicId,
          questionIndex: index,
        },
      },
      create: {
        userId,
        part,
        topicId,
        questionIndex: index,
        topicTitle,
        text,
      },
      update: {
        topicTitle,
        text,
      },
    });

    return res.json({ question: serializeSavedQuestion(saved) });
  } catch (err: any) {
    console.error('[User] POST /saved-questions error:', err);
    return res.status(500).json({ error: 'Failed to save question' });
  }
});

const deleteSavedQuestionSchema = z.object({
  part: z.coerce.number().int().min(1).max(3),
  topicId: z.string().trim().min(1).max(80),
  index: z.coerce.number().int().min(0).max(500).optional().default(0),
});

router.delete('/saved-questions', writeLimiter, async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const parsed = deleteSavedQuestionSchema.safeParse({
      part: req.query.part ?? req.body?.part,
      topicId: req.query.topicId ?? req.body?.topicId,
      index: req.query.index ?? req.body?.index,
    });
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid question identifier', details: parsed.error.errors });
    }
    const { part, topicId, index } = parsed.data;

    await prisma.savedQuestion.deleteMany({
      where: {
        userId,
        part,
        topicId,
        questionIndex: index,
      },
    });

    return res.json({ success: true });
  } catch (err: any) {
    console.error('[User] DELETE /saved-questions error:', err);
    return res.status(500).json({ error: 'Failed to remove saved question' });
  }
});

export { router as userRoutes };
