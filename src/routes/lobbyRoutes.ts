import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler, validateBody, validateParams } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { prisma } from '../db/prisma.js';
import {
  emitToUser,
  getLobbySocketState,
  isUserInSession,
  isUserSocketOnline,
  tryPairWaitingPartner,
} from '../services/socketService.js';
import { createFriendRoomCode } from './friendRoutes.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { tashkentToday, dateToString } from '../utils/timezone.js';
import { isPremiumActive } from './authRoutes.js';

const LOBBY_CONNECT_COOLDOWN_MS = 60_000;
const lobbyConnectCooldowns = new Map<string, number>();

export function hasAvailableDailyQuota(
  user: {
    isPremium?: boolean | null;
    premiumUntil?: Date | string | null;
    dailyMinutes?: number | null;
    dailyResetAt?: Date | string | null;
    bonusMinutes?: number | null;
  },
  dailyLimit: number,
  todayStr: string
): boolean {
  if (isPremiumActive(user) || dailyLimit <= 0) return true;
  const resetStr = dateToString(user.dailyResetAt) || '';
  const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
  const bonus = user.bonusMinutes || 0;
  return Math.max(0, dailyLimit - usedToday) + bonus > 0;
}

const lobbyRoutes = Router();
lobbyRoutes.use(authenticate);

const targetParam = z.object({ targetUserId: z.string().uuid() });
const blockedParam = z.object({ blockedUserId: z.string().uuid() });

// GET /lobby — live waiting learners ("Ready to talk now") and online partners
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
      good_count: number;
      bad_count: number;
    }>
  >`
    SELECT
      u.id, u.display_name, u.username, u.avatar_url, u.level, u.gender, u.bio,
      COALESCE(u.is_premium, false) AS is_premium,
      (SELECT COUNT(*)::int FROM sessions s WHERE (s.user_a_id = u.id OR s.user_b_id = u.id) AND s.status = 'ended' AND s.kind <> 'ai') AS talks_count,
      -- 👍 = score >= 4, 👎 = score < 4 (ilovadagi yaxshi/yomon tugmalari). Foiz o'rniga sonlar
      -- ko'rsatiladi: "85%" ikki bahoda ham, yuz bahoda ham bir xil ko'rinardi.
      (SELECT COUNT(*)::int FROM ratings r WHERE r.rated_id = u.id AND r.score >= 4) AS good_count,
      (SELECT COUNT(*)::int FROM ratings r WHERE r.rated_id = u.id AND r.score < 4) AS bad_count
    FROM users u
    WHERE u.id = ANY(${allIds}::uuid[])
      AND u.is_banned = false
  `;

  const byId = new Map<string, any>();
  for (const r of rows) {
    const good = Number(r.good_count || 0);
    const bad = Number(r.bad_count || 0);
    byId.set(r.id, {
      id: r.id,
      displayName: r.display_name || r.username || 'Speaking Partner',
      avatarUrl: r.avatar_url,
      level: r.level || 1,
      gender: r.gender,
      // Shown on the partner preview sheet (design-reference/2._home_lobby).
      bio: r.bio || null,
      isPremium: Boolean(r.is_premium),
      talksCount: Number(r.talks_count || 0),
      goodCount: good,
      badCount: bad,
      // Eski mijozlar uchun (yangi ilova goodCount/badCount ni ko'rsatadi).
      positivePct: good + bad > 0 ? Math.round((good / (good + bad)) * 100) : null,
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

  const target = await prisma.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, isBanned: true },
  });
  if (!target || target.isBanned) {
    return res.status(404).json({ error: 'Partner not available' });
  }

  const caller = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      displayName: true,
      username: true,
      avatarUrl: true,
      level: true,
      isPremium: true,
      premiumUntil: true,
      dailyMinutes: true,
      dailyResetAt: true,
      bonusMinutes: true,
    },
  });
  if (!caller) return res.status(401).json({ error: 'Unauthorized' });

  const dailyLimit = getSettingIntSync('daily_free_minutes');
  if (!hasAvailableDailyQuota(caller, dailyLimit, tashkentToday())) {
    return res.status(403).json({ error: 'Daily free limit reached', dailyLimitReached: true });
  }

  if (isUserInSession(targetUserId)) {
    return res.status(409).json({ error: 'Partner is already in a call', busy: true });
  }

  const now = Date.now();
  const cooldownKey = `${userId}:${targetUserId}`;
  const lastConnectAt = lobbyConnectCooldowns.get(cooldownKey) || 0;
  if (now - lastConnectAt < LOBBY_CONNECT_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((LOBBY_CONNECT_COOLDOWN_MS - (now - lastConnectAt)) / 1000));
    return res.status(429).json({
      error: `Please wait ${waitSec}s before calling again`,
      waitSec,
    });
  }

  const paired = await tryPairWaitingPartner(userId, targetUserId);
  if (paired) {
    return res.json({ mode: 'paired' });
  }

  if (!isUserSocketOnline(targetUserId)) {
    return res.status(409).json({ error: 'Partner is offline right now', offline: true });
  }

  if (lobbyConnectCooldowns.size > 500) {
    for (const [k, ts] of lobbyConnectCooldowns) {
      if (now - ts >= LOBBY_CONNECT_COOLDOWN_MS) lobbyConnectCooldowns.delete(k);
    }
  }
  lobbyConnectCooldowns.set(cooldownKey, now);

  const roomCode = createFriendRoomCode();
  emitToUser(targetUserId, 'friend_call_invite', {
    roomCode,
    from: {
      id: userId,
      displayName: caller.displayName || caller.username || 'Speaking Partner',
      avatarUrl: caller.avatarUrl || null,
      level: caller.level || 1,
    },
  });

  return res.json({ mode: 'ringing', roomCode });
}));

// GET /blocks — list users blocked by current user (bounded)
lobbyRoutes.get('/blocks', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;

  const rows = await prisma.block.findMany({
    where: { blockerId: userId },
    include: {
      blocked: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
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

const eventBody = z.object({
  event: z.enum([
    'auth_ok',
    'onboarding_complete',
    'lobby_call_tap',
    'match_start',
    'match_found',
    'call_connected',
    'call_ended',
    'limit_hit',
    'premium_view',
    'premium_paid',
    'referral_completed',
  ]),
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

let eventBucketDate = tashkentToday();
const funnelCounts = new Map<string, number>();

export function getFunnelEventsToday(): Record<string, number> {
  const today = tashkentToday();
  if (today !== eventBucketDate) {
    eventBucketDate = today;
    funnelCounts.clear();
  }
  return Object.fromEntries(funnelCounts.entries());
}

// POST /events — lightweight non-blocking product funnel analytics (persisted to DB)
lobbyRoutes.post('/events', writeLimiter, validateBody(eventBody), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { event, meta } = req.body as z.infer<typeof eventBody>;
  const today = tashkentToday();
  if (today !== eventBucketDate) {
    eventBucketDate = today;
    funnelCounts.clear();
  }
  funnelCounts.set(event, (funnelCounts.get(event) || 0) + 1);
  prisma.$executeRaw`
    INSERT INTO analytics_events (user_id, event, meta)
    VALUES (${userId}::uuid, ${event}, ${meta ? JSON.stringify(meta) : null}::jsonb)
  `.catch(() => {});
  return res.json({ ok: true });
}));

export default lobbyRoutes;
