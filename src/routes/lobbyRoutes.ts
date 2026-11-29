import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler, validateParams } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { prisma } from '../db/prisma.js';
import {
  emitToUser,
  getLobbySocketState,
  isUserSocketOnline,
  tryPairWaitingPartner,
} from '../services/socketService.js';
import { createFriendRoomCode } from './friendRoutes.js';

const lobbyRoutes = Router();
lobbyRoutes.use(authenticate);

const targetParam = z.object({ targetUserId: z.string().uuid() });
const blockedParam = z.object({ blockedUserId: z.string().uuid() });

// GET /lobby — live waiting learners ("Ready to talk now") and online peers
lobbyRoutes.get('/lobby', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { waitingIds, onlineIds } = getLobbySocketState(userId);

  const [blocks, friendships] = await Promise.all([
    prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.friendship.findMany({
      where: {
        status: 'accepted',
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    }),
  ]);

  const blockedSet = new Set(
    blocks.map((b) => (b.blockerId === userId ? b.blockedId : b.blockerId))
  );
  const friendSet = new Set(
    friendships.map((f) => (f.requesterId === userId ? f.addresseeId : f.requesterId))
  );

  const cleanWaiting = waitingIds.filter((id) => !blockedSet.has(id)).slice(0, 12);
  const cleanOnline = onlineIds
    .filter((id) => !blockedSet.has(id))
    .sort((a, b) => Number(friendSet.has(b)) - Number(friendSet.has(a)))
    .slice(0, 20);

  const allIds = [...new Set([...cleanWaiting, ...cleanOnline])];
  if (allIds.length === 0) {
    return res.json({ readyNow: [], onlinePartners: [] });
  }

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      display_name: string | null;
      username: string | null;
      avatar_url: string | null;
      level: number;
      gender: string | null;
      bio: string | null;
      is_premium: boolean;
      talks_count: number;
      avg_rating: number;
    }>
  >`
    SELECT
      u.id, u.display_name, u.username, u.avatar_url, u.level, u.gender, u.bio,
      COALESCE(u.is_premium, false) AS is_premium,
      (SELECT COUNT(*)::int FROM sessions s WHERE (s.user_a_id = u.id OR s.user_b_id = u.id) AND s.status = 'ended' AND s.kind <> 'ai') AS talks_count,
      (SELECT COALESCE(AVG(r.score), 0)::float FROM ratings r WHERE r.rated_id = u.id) AS avg_rating
    FROM users u
    WHERE u.id = ANY(${allIds}::uuid[])
      AND u.is_banned = false
  `;

  const byId = new Map<string, any>();
  for (const r of rows) {
    const avg = Number(r.avg_rating || 0);
    byId.set(r.id, {
      id: r.id,
      displayName: r.display_name || r.username || 'Speaking Partner',
      avatarUrl: r.avatar_url,
      level: r.level || 1,
      gender: r.gender,
      bio: r.bio,
      isPremium: Boolean(r.is_premium),
      talksCount: Number(r.talks_count || 0),
      positivePct: avg > 0 ? Math.round((avg / 5) * 100) : null,
      isFriend: friendSet.has(r.id),
    });
  }

  return res.json({
    readyNow: cleanWaiting.map((id) => byId.get(id)).filter(Boolean),
    onlinePartners: cleanOnline.map((id) => byId.get(id)).filter(Boolean),
  });
}));

// POST /lobby/connect/:targetUserId — pair with waiting user or ring online partner in-app
lobbyRoutes.post('/lobby/connect/:targetUserId', writeLimiter, validateParams(targetParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { targetUserId } = req.params as { targetUserId: string };
  if (targetUserId === userId) return res.status(400).json({ error: 'Cannot call yourself' });

  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: targetUserId },
        { blockerId: targetUserId, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  if (blocked) return res.status(403).json({ error: 'Cannot connect with this user' });

  // If the target is waiting in queue ("Ready to talk now"), pair immediately!
  const paired = await tryPairWaitingPartner(userId, targetUserId);
  if (paired) {
    return res.json({ mode: 'paired' });
  }

  if (!isUserSocketOnline(targetUserId)) {
    return res.status(409).json({ error: 'Partner is offline right now', offline: true });
  }

  const caller = await prisma.user.findUnique({
    where: { id: userId },
    select: { displayName: true, username: true, avatarUrl: true, level: true },
  });
  const roomCode = createFriendRoomCode();
  emitToUser(targetUserId, 'friend_call_invite', {
    roomCode,
    from: {
      id: userId,
      displayName: caller?.displayName || caller?.username || 'Speaking Partner',
      avatarUrl: caller?.avatarUrl || null,
      level: caller?.level || 1,
    },
  });

  return res.json({ mode: 'ringing', roomCode });
}));

// GET /blocks — list users blocked by current user
lobbyRoutes.get('/blocks', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const rows = await prisma.block.findMany({
    where: { blockerId: userId },
    include: {
      blocked: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  return res.json({
    blocked: rows.map((r) => ({
      userId: r.blocked.id,
      displayName: r.blocked.displayName || r.blocked.username || 'User',
      avatarUrl: r.blocked.avatarUrl,
      level: r.blocked.level,
      createdAt: r.createdAt,
    })),
  });
}));

// DELETE /blocks/:blockedUserId — unblock a user
lobbyRoutes.delete('/blocks/:blockedUserId', validateParams(blockedParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { blockedUserId } = req.params as { blockedUserId: string };
  await prisma.block.deleteMany({
    where: { blockerId: userId, blockedId: blockedUserId },
  });
  return res.json({ ok: true });
}));

export default lobbyRoutes;
