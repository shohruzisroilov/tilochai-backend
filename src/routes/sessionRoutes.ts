import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { deleteRoom } from '../services/livekitService.js';
import { getIO } from '../services/socketService.js';
import { prisma } from '../db/prisma.js';
import { validateBody, validateParams } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { countedMinutes } from '../services/sessionDuration.js';

const REPORT_REASONS = ['inappropriate', 'harassment', 'spam', 'fake', 'other'];

/** How many *different* people must report a user within 24h before an auto-ban. */
const AUTO_BAN_DISTINCT_REPORTERS = 3;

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

router.get('/session/:id', validateParams(idParamSchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const rows = await prisma.$queryRaw<Array<any>>`
    SELECT
       s.*,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.display_name  ELSE ua.display_name  END AS partner_name,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.avatar_url    ELSE ua.avatar_url    END AS partner_avatar_url,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.native_lang   ELSE ua.native_lang   END AS partner_native_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.learning_lang ELSE ua.learning_lang END AS partner_learning_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.level         ELSE ua.level         END AS partner_level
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

  const messages = await prisma.$queryRaw<Array<any>>`
    SELECT m.id, m.content, m.sent_at,
            CASE WHEN m.sender_id = ${userId}::uuid THEN true ELSE false END AS is_own
     FROM messages m
     WHERE m.session_id = ${id}::uuid
     ORDER BY m.sent_at ASC
  `;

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
      partnerAvatarUrl: session.partner_avatar_url,
      partnerNativeLang: session.partner_native_lang,
      partnerLearningLang: session.partner_learning_lang,
      partnerLevel: session.partner_level,
    },
    messages,
  });
});

router.post('/session/:id/end', validateParams(idParamSchema), async (req: Request, res: Response) => {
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

  const session = await prisma.session.update({
    where: { id },
    data: { status: 'ended', endedAt: new Date() },
  });

  const partnerIds = [session.userAId, session.userBId].filter((x): x is string => Boolean(x));
  await prisma.user.updateMany({
    where: { id: { in: partnerIds } },
    data: { isOnline: false, lastSeen: new Date() },
  });

  const durSec = session.endedAt && session.startedAt
    ? Math.floor((session.endedAt.getTime() - session.startedAt.getTime()) / 1000)
    : 0;

  const minutesToAdd = countedMinutes(durSec);

  if (minutesToAdd > 0) {
    await prisma.$executeRaw`
      UPDATE users SET
         daily_minutes = CASE
           WHEN daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN ${minutesToAdd}
           ELSE daily_minutes + ${minutesToAdd}
         END,
         daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
       WHERE id = ANY(${partnerIds}::uuid[])
    `;
    await prisma.session.update({
      where: { id },
      data: { minutesCounted: true },
    }).catch(() => {});
  }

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
});

const reportBodySchema = z.object({
  reason: z.string().optional(),
});

router.post('/session/:id/report', writeLimiter, validateParams(idParamSchema), validateBody(reportBodySchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const body = (req.body as any) || {};
  const reason = REPORT_REASONS.includes(body.reason) ? body.reason : 'other';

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

  // Count DISTINCT reporters, not rows: the threshold is meant to represent
  // "several different people flagged this user", not "one person clicked N times".
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<Array<{ reporters: number }>>`
    SELECT COUNT(DISTINCT reporter_id)::int AS reporters
      FROM reports
     WHERE reported_id = ${partnerId}::uuid
       AND reporter_id IS NOT NULL
       AND created_at >= ${dayAgo}
  `;
  const distinctReporters = rows[0]?.reporters ?? 0;

  if (distinctReporters >= AUTO_BAN_DISTINCT_REPORTERS) {
    await prisma.user.update({
      where: { id: partnerId },
      data: { isBanned: true },
    });
    console.log(
      `[Auto-Ban] User ${partnerId} auto-banned after ${distinctReporters} distinct reporters in 24h`
    );
  }

  return res.json({ success: true, blocked: true });
});

router.post('/session/:id/block', writeLimiter, validateParams(idParamSchema), async (req: Request, res: Response) => {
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

  return res.json({ success: true, blocked: true });
});

const rateBodySchema = z.object({
  score: z.number().int().min(1).max(5),
});

router.post('/session/:id/rate', writeLimiter, validateParams(idParamSchema), validateBody(rateBodySchema), async (req: Request, res: Response) => {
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
});

export { router as sessionRoutes };
