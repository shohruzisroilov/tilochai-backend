import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { deleteRoom } from '../services/livekitService.js';
import { getIO } from '../services/socketService.js';
import { prisma } from '../db/prisma.js';
import { validateBody, validateParams, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { bankSessionMinutes } from '../services/sessionAccounting.js';
import { submitCredibleReport } from '../services/reportService.js';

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
       CASE WHEN s.user_a_id = ${userId}::uuid THEN COALESCE(NULLIF(ub.display_name, ''), NULLIF(ub.username, ''), 'Speaking Partner') ELSE COALESCE(NULLIF(ua.display_name, ''), NULLIF(ua.username, ''), 'Speaking Partner') END AS partner_name,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.avatar_url    ELSE ua.avatar_url    END AS partner_avatar_url,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.native_lang   ELSE ua.native_lang   END AS partner_native_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.learning_lang ELSE ua.learning_lang END AS partner_learning_lang,
       CASE WHEN s.user_a_id = ${userId}::uuid THEN ub.level         ELSE ua.level         END AS partner_level,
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

  const session = await prisma.session.update({
    where: { id },
    data: { status: 'ended', endedAt: new Date() },
  });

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
});

router.post('/session/:id/report', writeLimiter, validateParams(idParamSchema), validateBody(reportBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const body = (req.body as any) || {};
  const reason = typeof body.reason === 'string' ? body.reason : 'other';

  const partnerId = await getPartnerId(id, userId);
  if (!partnerId) {
    return res.status(404).json({ error: 'Session not found' });
  }

  await submitCredibleReport({
    reporterId: userId,
    reportedId: partnerId,
    reason,
    sessionId: id,
    onAutoBan: (bannedId) => {
      const io = getIO();
      if (io) {
        for (const s of io.sockets.sockets.values()) {
          if ((s as any).userId === bannedId) {
            s.emit('banned', {});
            s.disconnect(true);
          }
        }
      }
    },
  });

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
