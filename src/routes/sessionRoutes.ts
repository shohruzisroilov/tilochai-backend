import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { deleteRoom } from '../services/livekitService.js';
import { getIO } from '../services/socketService.js';
import { prisma } from '../db/prisma.js';
import { validateBody, validateParams, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { bankSessionMinutes } from '../services/sessionAccounting.js';
import { invalidateBanCache } from '../services/banCache.js';
import { getUserStreak } from './userRoutes.js';

const REPORT_REASONS = ['inappropriate', 'harassment', 'spam', 'fake', 'other'];

/** How many *different credible* people must report a user within 24h to auto-ban. */
const AUTO_BAN_DISTINCT_REPORTERS = 3;

/**
 * A reporter only counts towards the automatic ban if their account is not brand new
 * and has actually been used.
 *
 * The threshold used to count any three distinct reporter ids. Telegram accounts cost
 * nothing, so three throwaways that each got matched with a target once could remove
 * anyone from the product permanently, with no review and no appeal — and the people
 * most worth targeting that way are exactly the ones the women-only filter exists to
 * protect.
 *
 * Neither condition is hard for a real user to satisfy: anybody who has been here for
 * two days and held one conversation passes. Both are awkward for a farm of accounts
 * created to bury one person, because each account has to be aged and used first.
 */
const CREDIBLE_REPORTER_MIN_AGE_HOURS = 48;
const CREDIBLE_REPORTER_MIN_SESSIONS = 1;

async function getPartnerId(sessionId: string, userId: string): Promise<string | null> {
  const session = await prisma.session.findFirst({
    where: {
      id: sessionId,
      OR: [{ userAId: userId }, { userBId: userId }],
    },
    select: { userAId: true, userBId: true },
  });
  if (!session) return null;
  return session.userAId === userId ? session.userBId : session.userAId;
}

const router = Router();
router.use(authenticate);

const idParamSchema = z.object({
  id: z.string().uuid(),
});

router.get('/session/:id', validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT
       s.*,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN s.user_b_id ELSE s.user_a_id END AS partner_id,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(NULLIF(ub.display_name, ''), NULLIF(ub.username, ''), 'Speaking Partner') ELSE COALESCE(NULLIF(ua.display_name, ''), NULLIF(ua.username, ''), 'Speaking Partner') END AS partner_name,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.avatar_url    ELSE ua.avatar_url    END AS partner_avatar_url,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.native_lang   ELSE ua.native_lang   END AS partner_native_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.learning_lang ELSE ua.learning_lang END AS partner_learning_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.level         ELSE ua.level         END AS partner_level,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.gender        ELSE ua.gender        END AS partner_gender,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.bio           ELSE ua.bio           END AS partner_bio,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(ub.is_premium, false) ELSE COALESCE(ua.is_premium, false) END AS partner_is_premium
     FROM sessions s
     -- An AI session has no second person, so an inner join dropped the row and the
     -- endpoint answered 404 for a session that exists. schema.prisma says as much on
     -- Session.kind.
     LEFT JOIN users ua ON ua.id = s.user_a_id
     LEFT JOIN users ub ON ub.id = s.user_b_id
     WHERE s.id = ${id}::uuid
       AND (s.user_a_id = ${userId}::uuid OR s.user_b_id = ${userId}::uuid)
  `;

  if (!rows.length) {
    return res.status(404).json({ error: 'Session not found' });
  }

  const session = rows[0];

  const rawMsgLimit = Number(req.query.limit);
  const msgLimit = Number.isFinite(rawMsgLimit) ? Math.min(Math.max(Math.trunc(rawMsgLimit), 1), 200) : 100;

  const [messagesDesc, partnerStatsRows, partnerStreak] = await Promise.all([
    prisma.$queryRaw<Array<any>>`
      SELECT m.id, m.content, m.sent_at,
              CASE WHEN m.sender_id = ${userId}::uuid THEN true ELSE false END AS is_own
       FROM messages m
       WHERE m.session_id = ${id}::uuid
       ORDER BY m.sent_at DESC
       LIMIT ${msgLimit}
    `,
    session.partner_id
      ? prisma.$queryRaw<Array<{ talks: number; mins: number; avg_r: number; cnt_r: number; good_r: number; bad_r: number }>>`
          WITH sess AS (
            SELECT
              COUNT(*) FILTER (WHERE sp.kind <> 'ai')::int AS talks,
              COALESCE(SUM(CASE WHEN sp.ended_at IS NOT NULL AND sp.started_at IS NOT NULL
                THEN LEAST(EXTRACT(EPOCH FROM (sp.ended_at - sp.started_at)) / 60, 60) ELSE 0 END), 0)::int AS mins
            FROM sessions sp
            WHERE (sp.user_a_id = ${session.partner_id}::uuid OR sp.user_b_id = ${session.partner_id}::uuid)
              AND sp.status = 'ended'
          ),
          rat AS (
            SELECT COALESCE(AVG(r.score), 0)::float AS avg_r, COUNT(*)::int AS cnt_r,
                   COUNT(*) FILTER (WHERE r.score >= 4)::int AS good_r,
                   COUNT(*) FILTER (WHERE r.score < 4)::int AS bad_r
            FROM ratings r
            WHERE r.rated_id = ${session.partner_id}::uuid
          )
          SELECT sess.talks, sess.mins, rat.avg_r, rat.cnt_r, rat.good_r, rat.bad_r FROM sess, rat
        `.catch(() => [] as Array<{ talks: number; mins: number; avg_r: number; cnt_r: number; good_r: number; bad_r: number }>)
      : Promise.resolve([] as Array<{ talks: number; mins: number; avg_r: number; cnt_r: number; good_r: number; bad_r: number }>),
    // The call screen (design-reference/4._voice_call) shows the partner streak next to
    // their ratings and minutes.
    session.partner_id
      ? getUserStreak(session.partner_id).then((r) => r.streakCount).catch(() => 0)
      : Promise.resolve(0),
  ]);

  const messages = messagesDesc.reverse();

  let partnerStats = { talks: 0, hours: 0, minutes: 0, streak: 0, avgRating: 0, ratingCount: 0, goodCount: 0, badCount: 0 };
  if (session.partner_id) {
    const statsRows = partnerStatsRows;
    if (statsRows[0]) {
      partnerStats = {
        talks: Number(statsRows[0].talks || 0),
        hours: Math.round((Number(statsRows[0].mins || 0) / 60) * 10) / 10,
        minutes: Number(statsRows[0].mins || 0),
        streak: Number(partnerStreak || 0),
        avgRating: Number(statsRows[0].avg_r || 0),
        ratingCount: Number(statsRows[0].cnt_r || 0),
        goodCount: Number(statsRows[0].good_r || 0),
        badCount: Number(statsRows[0].bad_r || 0),
      };
    }
  }

  return res.json({
    session: {
      id: session.id,
      status: session.status,
      // Lets the client tell an AI session from one with a person, rather than
      // inferring it from a partner name that is simply absent.
      kind: session.kind,
      startedAt: session.started_at,
      endedAt: session.ended_at,
      roomUrl: session.daily_room_url,
      partnerName: session.partner_name,
      partnerId: session.partner_id || null,
      partnerAvatarUrl: session.partner_avatar_url,
      partnerNativeLang: session.partner_native_lang,
      partnerLearningLang: session.partner_learning_lang,
      partnerLevel: session.partner_level,
      partnerGender: session.partner_gender || null,
      partnerBio: session.partner_bio || null,
      partnerStats,
      partnerIsPremium: Boolean(session.partner_is_premium),
    },
    messages,
  });
}));

router.post('/session/:id/end', validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const activeSession = await prisma.session.findFirst({
    where: {
      id,
      status: 'active',
      OR: [{ userAId: userId }, { userBId: userId }],
    },
  });

  if (!activeSession) {
    return res.status(404).json({ error: 'Active session not found' });
  }

  // Faqat hali 'active' bo'lsa yopiladi. Ikki tomon (yoki tugma va uzilish taymeri) bir
  // vaqtda tugatsa, ikkinchisi ended_at'ni keyinroq vaqtga qayta yozmasin.
  const closed = await prisma.session.updateMany({
    where: { id, status: 'active' },
    data: { status: 'ended', endedAt: new Date() },
  });
  if (closed.count === 0) {
    return res.json({ status: 'ended', sessionId: id });
  }
  const session = { ...activeSession, status: 'ended' };

  const partnerIds = [session.userAId, session.userBId].filter((x): x is string => Boolean(x));
  await prisma.user.updateMany({
    where: { id: { in: partnerIds } },
    data: { isOnline: false, lastSeen: new Date() },
  });

  await bankSessionMinutes([id]).catch((err: any) =>
    console.error('[session-end] minute accrual failed:', err?.message)
  );

  const io = getIO();
  if (io) {
    const partnerId = session.userAId === userId ? session.userBId : session.userAId;
    if (partnerId) {
      const partnerSocket = [...io.sockets.sockets.values()].find((s: any) => s.userId === partnerId);
      if (partnerSocket) {
        partnerSocket.emit('partner_left', {});
      }
    }
  }

  if (session.dailyRoomName) {
    deleteRoom(session.dailyRoomName).catch(console.warn);
  }

  return res.json({ status: 'ended', sessionId: id });
}));

const reportBodySchema = z.object({
  reason: z.string().optional(),
  note: z.string().max(300).optional(),
});

router.post('/session/:id/report', writeLimiter, validateParams(idParamSchema), validateBody(reportBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const body = (req.body as any) || {};
  const reason = REPORT_REASONS.includes(body.reason) ? body.reason : 'other';
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 300) : null;

  const partnerId = await getPartnerId(id, userId);
  if (!partnerId) {
    return res.status(404).json({ error: 'Session not found' });
  }

  // One report per (reporter, reported, session) — enforced by a partial unique index.
  // A repeat call is a no-op rather than an error, so the client flow stays the same.
  await prisma.report
    .create({
      data: {
        reporterId: userId,
        reportedId: partnerId,
        sessionId: id,
        reason,
        note,
      },
    })
    .catch((err: any) => {
      if (err?.code === 'P2002') return null;
      throw err;
    });

  await prisma.block.upsert({
    where: {
      blockerId_blockedId: { blockerId: userId, blockedId: partnerId },
    },
    create: { blockerId: userId, blockedId: partnerId },
    update: {},
  });
  await prisma.friendship.deleteMany({
    where: {
      OR: [
        { requesterId: userId, addresseeId: partnerId },
        { requesterId: partnerId, addresseeId: userId },
      ],
    },
  });

  // Count DISTINCT credible reporters, not rows: the threshold means "several
  // different established people flagged this user", not "one person clicked N times"
  // and not "three accounts made this morning agreed".
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<Array<{ reporters: number }>>`
    SELECT COUNT(DISTINCT r.reporter_id)::int AS reporters
      FROM reports r
      JOIN users ru ON ru.id = r.reporter_id
     WHERE r.reported_id = ${partnerId}::uuid
       AND r.reporter_id IS NOT NULL
       AND r.created_at >= ${dayAgo}
       -- Someone already removed for abuse does not get to remove others.
       AND ru.is_banned = false
       AND ru.created_at <= now() - (${CREDIBLE_REPORTER_MIN_AGE_HOURS}::int * interval '1 hour')
       AND (
         SELECT COUNT(*) FROM sessions s
          WHERE (s.user_a_id = ru.id OR s.user_b_id = ru.id)
            AND s.status = 'ended'
       ) >= ${CREDIBLE_REPORTER_MIN_SESSIONS}
  `;
  const distinctReporters = rows[0]?.reporters ?? 0;

  if (distinctReporters >= AUTO_BAN_DISTINCT_REPORTERS) {
    await prisma.user.update({
      where: { id: partnerId },
      data: { isBanned: true, isOnline: false },
    });
    // authMiddleware caches ban state for 30s; clear it so the suspension is immediate.
    invalidateBanCache(partnerId);

    // Cut the call short too. Without this the person being reported stayed in the
    // room they were reported for until they chose to leave.
    const io = getIO();
    if (io) {
      for (const s of io.sockets.sockets.values()) {
        if ((s as any).userId === partnerId) {
          s.emit('banned', {});
          s.disconnect(true);
        }
      }
    }

    // The reports stay `open` on purpose: an automatic suspension is a holding action,
    // and a moderator still has to look at it in the admin panel.
    console.warn(
      `[Auto-Ban] User ${partnerId} suspended after ${distinctReporters} credible reporters in 24h — pending review`
    );
  }

  return res.json({ success: true, blocked: true });
}));

router.post('/session/:id/block', writeLimiter, validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const partnerId = await getPartnerId(id, userId);
  if (!partnerId) {
    return res.status(404).json({ error: 'Session not found' });
  }

  await prisma.block.upsert({
    where: {
      blockerId_blockedId: { blockerId: userId, blockedId: partnerId },
    },
    create: { blockerId: userId, blockedId: partnerId },
    update: {},
  });
  await prisma.friendship.deleteMany({
    where: {
      OR: [
        { requesterId: userId, addresseeId: partnerId },
        { requesterId: partnerId, addresseeId: userId },
      ],
    },
  });

  return res.json({ success: true, blocked: true });
}));

const rateBodySchema = z.object({
  score: z.number().int().min(1).max(5),
});

router.post('/session/:id/rate', writeLimiter, validateParams(idParamSchema), validateBody(rateBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const { score } = req.body as { score: number };

  const session = await prisma.session.findFirst({
    where: {
      id,
      status: 'ended',
      OR: [{ userAId: userId }, { userBId: userId }],
    },
  });

  if (!session || !session.userAId || !session.userBId) {
    return res.status(404).json({ error: 'Ended session not found' });
  }

  const ratedId = session.userAId === userId ? session.userBId : session.userAId;

  await prisma.rating.upsert({
    where: {
      sessionId_raterId: { sessionId: id, raterId: userId },
    },
    create: {
      sessionId: id,
      raterId: userId,
      ratedId,
      score,
    },
    update: {
      score,
    },
  });

  return res.json({ success: true });
}));

export { router as sessionRoutes };
