import { Router, Request, Response } from 'express';
import { randomBytes } from 'crypto';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { validateBody, validateParams, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { prisma } from '../db/prisma.js';
import { emitToUser, isUserInSession, isUserSocketOnline } from '../services/socketService.js';
import { deliver, escapeHtml } from '../services/notificationService.js';
import { hasAvailableDailyQuota } from './lobbyRoutes.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { tashkentToday } from '../utils/timezone.js';
import appConfig from '../config/env.js';

export const FRIEND_MESSAGE_MAX_LEN = 1000;
export const CALL_INVITE_COOLDOWN_MS = 60_000;
const CHAT_TG_NOTIFY_COOLDOWN_MS = 120_000;
const chatNotifyCooldowns = new Map<string, number>();

export function normalizeFriendMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (!cleaned || cleaned.length > FRIEND_MESSAGE_MAX_LEN) return null;
  return cleaned;
}

export function createFriendRoomCode(): string {
  return `fr_${randomBytes(6).toString('hex')}`;
}

export function canSendCallInvite(
  lastCallPingAt: Date | null | undefined,
  nowMs = Date.now()
): { ok: boolean; waitSec: number } {
  if (!lastCallPingAt) return { ok: true, waitSec: 0 };
  const elapsed = nowMs - lastCallPingAt.getTime();
  if (elapsed >= CALL_INVITE_COOLDOWN_MS) return { ok: true, waitSec: 0 };
  return {
    ok: false,
    waitSec: Math.max(1, Math.ceil((CALL_INVITE_COOLDOWN_MS - elapsed) / 1000)),
  };
}

function buildMiniAppLink(startParam: string): string | undefined {
  const base = appConfig.miniAppUrl;
  if (!base) return undefined;
  return `${base}${base.includes('?') ? '&' : '?'}startapp=${encodeURIComponent(startParam)}`;
}

async function isBlockedBetween(userA: string, userB: string): Promise<boolean> {
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userA, blockedId: userB },
        { blockerId: userB, blockedId: userA },
      ],
    },
    select: { id: true },
  });
  return Boolean(block);
}

async function findAcceptedFriendship(userA: string, userB: string) {
  return prisma.friendship.findFirst({
    where: {
      status: 'accepted',
      OR: [
        { requesterId: userA, addresseeId: userB },
        { requesterId: userB, addresseeId: userA },
      ],
    },
  });
}

const friendRoutes = Router();
friendRoutes.use(authenticate);

const idParam = z.object({ id: z.string().uuid() });
const friendUserParam = z.object({ friendUserId: z.string().uuid() });
const requestBody = z.object({
  partnerId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
}).refine((v) => Boolean(v.partnerId || v.sessionId), {
  message: 'partnerId or sessionId is required',
});
const respondBody = z.object({
  action: z.enum(['accept', 'decline']),
});
const messageBody = z.object({
  body: z.string().min(1).max(FRIEND_MESSAGE_MAX_LEN),
});

// GET /friends — accepted friends (with online + unread) and pending requests
friendRoutes.get('/friends', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;

  const friendships = await prisma.friendship.findMany({
    where: {
      status: { in: ['accepted', 'pending'] },
      OR: [{ requesterId: userId }, { addresseeId: userId }],
    },
    include: {
      requester: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true, isPremium: true, lastSeen: true },
      },
      addressee: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true, isPremium: true, lastSeen: true },
      },
    },
    orderBy: { updatedAt: 'desc' },
  });

  const acceptedPartnerIds: string[] = [];
  const incomingRequests: any[] = [];
  const outgoingRequests: any[] = [];
  const acceptedRows: any[] = [];

  for (const row of friendships) {
    const isRequester = row.requesterId === userId;
    const other = isRequester ? row.addressee : row.requester;
    const displayName = other.displayName || other.username || 'Speaking Partner';

    if (row.status === 'pending') {
      if (isRequester) {
        outgoingRequests.push({
          id: row.id,
          userId: other.id,
          displayName,
          avatarUrl: other.avatarUrl,
          level: other.level,
          isPremium: Boolean(other.isPremium),
          createdAt: row.createdAt,
        });
      } else {
        incomingRequests.push({
          id: row.id,
          userId: other.id,
          displayName,
          avatarUrl: other.avatarUrl,
          level: other.level,
          isPremium: Boolean(other.isPremium),
          createdAt: row.createdAt,
        });
      }
    } else if (row.status === 'accepted') {
      acceptedPartnerIds.push(other.id);
      acceptedRows.push({ row, other, displayName });
    }
  }

  let unreadMap = new Map<string, number>();
  let lastMsgMap = new Map<string, { body: string; createdAt: Date; senderId: string }>();

  if (acceptedPartnerIds.length > 0) {
    const [unreadRows, latestRows] = await Promise.all([
      prisma.friendMessage.groupBy({
        by: ['senderId'],
        where: {
          receiverId: userId,
          isRead: false,
          senderId: { in: acceptedPartnerIds },
        },
        _count: { id: true },
      }),
      prisma.$queryRaw<Array<{ partner_id: string; body: string; created_at: Date; sender_id: string }>>`
        SELECT DISTINCT ON (partner_id)
          partner_id, body, created_at, sender_id
        FROM (
          SELECT
            CASE WHEN sender_id = ${userId}::uuid THEN receiver_id ELSE sender_id END AS partner_id,
            body,
            created_at,
            sender_id
          FROM friend_messages
          WHERE (sender_id = ${userId}::uuid AND receiver_id = ANY(${acceptedPartnerIds}::uuid[]))
             OR (receiver_id = ${userId}::uuid AND sender_id = ANY(${acceptedPartnerIds}::uuid[]))
        ) t
        ORDER BY partner_id, created_at DESC
      `,
    ]);

    for (const u of unreadRows) unreadMap.set(u.senderId, u._count.id);
    for (const m of latestRows) {
      lastMsgMap.set(m.partner_id, { body: m.body, createdAt: m.created_at, senderId: m.sender_id });
    }
  }

  const friends = acceptedRows
    .map(({ row, other, displayName }) => {
      const last = lastMsgMap.get(other.id);
      const unreadCount = unreadMap.get(other.id) || 0;
      const online = isUserSocketOnline(other.id);
      return {
        friendshipId: row.id,
        userId: other.id,
        displayName,
        avatarUrl: other.avatarUrl,
        level: other.level,
        isPremium: Boolean(other.isPremium),
        online,
        // "Last seen 2h ago" for offline friends (design-reference/6._friends_chat).
        lastSeen: online ? null : (other as { lastSeen?: Date | null }).lastSeen ?? null,
        unreadCount,
        lastMessage: last?.body || null,
        lastMessageAt: last?.createdAt || row.updatedAt,
        lastMessageIsMine: last ? last.senderId === userId : false,
      };
    })
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if ((a.unreadCount > 0) !== (b.unreadCount > 0)) return a.unreadCount > 0 ? -1 : 1;
      return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
    });

  const unreadTotal = friends.reduce((sum, f) => sum + f.unreadCount, 0);

  return res.json({
    friends,
    incomingRequests,
    outgoingRequests,
    unreadTotal,
    pendingCount: incomingRequests.length,
  });
}));

// POST /friends/request — send (or auto-accept mutual) friend request to a past partner
friendRoutes.post('/friends/request', writeLimiter, validateBody(requestBody), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  let { partnerId, sessionId } = req.body as { partnerId?: string; sessionId?: string };

  if (!partnerId && sessionId) {
    const sess = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { userAId: true, userBId: true, kind: true, status: true },
    });
    if (!sess || sess.kind === 'ai' || (sess.userAId !== userId && sess.userBId !== userId)) {
      return res.status(404).json({ error: 'Session not found' });
    }
    partnerId = sess.userAId === userId ? (sess.userBId || undefined) : (sess.userAId || undefined);
  }

  if (!partnerId) return res.status(400).json({ error: 'Partner not found' });
  if (partnerId === userId) return res.status(400).json({ error: 'Cannot add yourself' });

  const [me, partner, blocked, sharedSession] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, displayName: true, username: true, avatarUrl: true, level: true },
    }),
    prisma.user.findUnique({
      where: { id: partnerId },
      select: { id: true, telegramId: true, botBlocked: true, remindersEnabled: true, isBanned: true, displayName: true, username: true },
    }),
    isBlockedBetween(userId, partnerId),
    prisma.session.findFirst({
      where: {
        kind: { not: 'ai' },
        status: 'ended',
        OR: [
          { userAId: userId, userBId: partnerId },
          { userAId: partnerId, userBId: userId },
        ],
      },
      select: { id: true },
    }),
  ]);

  if (!partner || partner.isBanned) return res.status(404).json({ error: 'User not found' });
  if (blocked) return res.status(403).json({ error: 'Cannot connect with this user' });
  if (!sharedSession) {
    return res.status(400).json({ error: 'You can add partners after talking together' });
  }

  const existing = await prisma.friendship.findFirst({
    where: {
      OR: [
        { requesterId: userId, addresseeId: partnerId },
        { requesterId: partnerId, addresseeId: userId },
      ],
    },
  });

  if (existing?.status === 'accepted') {
    return res.json({ status: 'accepted', friendship: existing });
  }

  // Mutual match: partner already requested us -> accept immediately!
  if (existing && existing.requesterId === partnerId && existing.status === 'pending') {
    const updated = await prisma.friendship.update({
      where: { id: existing.id },
      data: { status: 'accepted' },
    });
    const myName = me?.displayName || me?.username || 'Your partner';
    emitToUser(partnerId, 'friend_accepted', {
      friendshipId: updated.id,
      userId,
      displayName: myName,
    });
    return res.json({ status: 'accepted', autoAccepted: true, friendship: updated });
  }

  if (existing && existing.requesterId === userId && existing.status === 'pending') {
    return res.json({ status: 'pending', friendship: existing });
  }

  const friendship = existing
    ? await prisma.friendship.update({
        where: { id: existing.id },
        data: { requesterId: userId, addresseeId: partnerId, status: 'pending', sessionId: sessionId || sharedSession.id },
      })
    : await prisma.friendship.create({
        data: {
          requesterId: userId,
          addresseeId: partnerId,
          sessionId: sessionId || sharedSession.id,
          status: 'pending',
        },
      });

  const myName = me?.displayName || me?.username || 'A speaking partner';
  emitToUser(partnerId, 'friend_request', {
    friendshipId: friendship.id,
    from: {
      id: userId,
      displayName: myName,
      avatarUrl: me?.avatarUrl || null,
      level: me?.level || 1,
    },
  });

  if (partner.telegramId && !partner.botBlocked && partner.remindersEnabled !== false) {
    const text =
      `🤝 <b>New friend request!</b>\n\n` +
      `<b>${escapeHtml(myName)}</b> wants to practice English with you again.`;
    deliver(
      { id: partner.id, telegramId: partner.telegramId },
      text,
      {
        url: buildMiniAppLink('friends'),
        buttonText: '👋 View request',
        counts: false,
      }
    ).catch(() => {});
  }

  return res.status(201).json({ status: 'pending', friendship });
}));

// POST /friends/:id/respond — accept or decline incoming request
friendRoutes.post('/friends/:id/respond', writeLimiter, validateParams(idParam), validateBody(respondBody), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const { action } = req.body as { action: 'accept' | 'decline' };

  const friendship = await prisma.friendship.findUnique({ where: { id } });
  if (!friendship || friendship.addresseeId !== userId) {
    return res.status(404).json({ error: 'Friend request not found' });
  }
  if (friendship.status !== 'pending') {
    return res.json({ status: friendship.status, friendship });
  }

  const nextStatus = action === 'accept' ? 'accepted' : 'declined';
  const updated = await prisma.friendship.update({
    where: { id },
    data: { status: nextStatus },
  });

  if (nextStatus === 'accepted') {
    const [me, requester] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { displayName: true, username: true } }),
      prisma.user.findUnique({ where: { id: friendship.requesterId }, select: { id: true, telegramId: true, botBlocked: true, remindersEnabled: true } }),
    ]);
    const myName = me?.displayName || me?.username || 'Your partner';
    emitToUser(friendship.requesterId, 'friend_accepted', {
      friendshipId: updated.id,
      userId,
      displayName: myName,
    });
    if (requester?.telegramId && !requester.botBlocked && requester.remindersEnabled !== false && !isUserSocketOnline(requester.id)) {
      deliver(
        { id: requester.id, telegramId: requester.telegramId },
        `🤝 <b>${escapeHtml(myName)}</b> accepted your friend request!`,
        {
          url: buildMiniAppLink(`friend_${userId}`),
          buttonText: '💬 Say hi',
          counts: false,
        }
      ).catch(() => {});
    }
  }

  return res.json({ status: updated.status, friendship: updated });
}));

// DELETE /friends/:friendUserId — remove friend
friendRoutes.delete('/friends/:friendUserId', writeLimiter, validateParams(friendUserParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { friendUserId } = req.params as { friendUserId: string };

  await prisma.friendship.deleteMany({
    where: {
      OR: [
        { requesterId: userId, addresseeId: friendUserId },
        { requesterId: friendUserId, addresseeId: userId },
      ],
    },
  });

  return res.json({ ok: true });
}));

// GET /friends/:friendUserId/messages — fetch chat history & mark incoming read
friendRoutes.get('/friends/:friendUserId/messages', validateParams(friendUserParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { friendUserId } = req.params as { friendUserId: string };
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;
  const beforeRaw = typeof req.query.before === 'string' ? req.query.before.trim() : '';
  const beforeDate = beforeRaw ? new Date(beforeRaw) : null;
  if (beforeRaw && (!beforeDate || Number.isNaN(beforeDate.getTime()))) {
    return res.status(400).json({ error: 'Invalid before cursor' });
  }

  const friendship = await findAcceptedFriendship(userId, friendUserId);
  if (!friendship) return res.status(403).json({ error: 'Not speaking friends yet' });

  const createdAtFilter = beforeDate ? { lt: beforeDate } : undefined;
  const [, rows] = await Promise.all([
    beforeDate
      ? Promise.resolve(null)
      : prisma.friendMessage.updateMany({
          where: { senderId: friendUserId, receiverId: userId, isRead: false },
          data: { isRead: true },
        }),
    prisma.friendMessage.findMany({
      where: {
        OR: [
          { senderId: userId, receiverId: friendUserId, ...(createdAtFilter ? { createdAt: createdAtFilter } : {}) },
          { senderId: friendUserId, receiverId: userId, ...(createdAtFilter ? { createdAt: createdAtFilter } : {}) },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    }),
  ]);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const oldest = page[page.length - 1];

  return res.json({
    messages: page.reverse(),
    pagination: {
      nextCursor: hasMore && oldest ? oldest.createdAt.toISOString() : null,
      hasMore,
      limit,
    },
  });
}));

// POST /friends/:friendUserId/messages — send message to an accepted speaking friend
friendRoutes.post('/friends/:friendUserId/messages', writeLimiter, validateParams(friendUserParam), validateBody(messageBody), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { friendUserId } = req.params as { friendUserId: string };
  const body = normalizeFriendMessage(req.body?.body);
  if (!body) return res.status(400).json({ error: 'Message cannot be empty' });

  const [friendship, blocked, sender, receiver] = await Promise.all([
    findAcceptedFriendship(userId, friendUserId),
    isBlockedBetween(userId, friendUserId),
    prisma.user.findUnique({ where: { id: userId }, select: { displayName: true, username: true } }),
    prisma.user.findUnique({ where: { id: friendUserId }, select: { id: true, telegramId: true, botBlocked: true, remindersEnabled: true } }),
  ]);

  if (!friendship) return res.status(403).json({ error: 'Not speaking friends yet' });
  if (blocked || !receiver) return res.status(403).json({ error: 'Cannot message this user' });

  const msg = await prisma.friendMessage.create({
    data: { senderId: userId, receiverId: friendUserId, body },
  });

  const senderName = sender?.displayName || sender?.username || 'Speaking Friend';
  const deliveredInApp = emitToUser(friendUserId, 'friend_message', {
    ...msg,
    senderName,
  });

  if (!deliveredInApp && receiver.telegramId && !receiver.botBlocked && receiver.remindersEnabled !== false) {
    const key = `${userId}:${friendUserId}`;
    const now = Date.now();
    if (chatNotifyCooldowns.size > 500) {
      for (const [k, ts] of chatNotifyCooldowns) {
        if (now - ts > CHAT_TG_NOTIFY_COOLDOWN_MS) chatNotifyCooldowns.delete(k);
      }
    }
    const lastSent = chatNotifyCooldowns.get(key) || 0;
    if (now - lastSent > CHAT_TG_NOTIFY_COOLDOWN_MS) {
      chatNotifyCooldowns.set(key, now);
      const preview = body.length > 90 ? `${body.slice(0, 87)}...` : body;
      deliver(
        { id: receiver.id, telegramId: receiver.telegramId },
        `💬 <b>${escapeHtml(senderName)}</b>:\n"${escapeHtml(preview)}"`,
        {
          url: buildMiniAppLink(`friend_${userId}`),
          buttonText: '💬 Reply',
          counts: false,
        }
      ).catch(() => {});
    }
  }

  return res.status(201).json({ message: msg });
}));

// POST /friends/:friendUserId/call-invite — create a private room & ring an ONLINE speaking friend inside the app
friendRoutes.post('/friends/:friendUserId/call-invite', writeLimiter, validateParams(friendUserParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { friendUserId } = req.params as { friendUserId: string };

  const [friendship, blocked, sender, receiver] = await Promise.all([
    findAcceptedFriendship(userId, friendUserId),
    isBlockedBetween(userId, friendUserId),
    prisma.user.findUnique({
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
    }),
    prisma.user.findUnique({ where: { id: friendUserId }, select: { id: true } }),
  ]);

  if (!friendship) return res.status(403).json({ error: 'Not speaking friends yet' });
  if (blocked || !receiver) return res.status(403).json({ error: 'Cannot invite this user' });
  if (!sender) return res.status(401).json({ error: 'Unauthorized' });

  const dailyLimit = getSettingIntSync('daily_free_minutes');
  if (!hasAvailableDailyQuota(sender, dailyLimit, tashkentToday())) {
    return res.status(403).json({ error: 'Daily free limit reached', dailyLimitReached: true });
  }

  if (!isUserSocketOnline(friendUserId)) {
    return res.status(409).json({
      error: 'Friend is offline right now. Send a message instead!',
      offline: true,
    });
  }

  if (isUserInSession(friendUserId)) {
    return res.status(409).json({
      error: 'Friend is already in a call',
      busy: true,
    });
  }

  const cooldown = canSendCallInvite(friendship.lastCallPingAt);
  if (!cooldown.ok) {
    return res.status(429).json({
      error: `Please wait ${cooldown.waitSec}s before calling again`,
      waitSec: cooldown.waitSec,
    });
  }

  const roomCode = createFriendRoomCode();
  await prisma.friendship.update({
    where: { id: friendship.id },
    data: { lastCallPingAt: new Date() },
  });

  const senderName = sender?.displayName || sender?.username || 'Speaking Friend';
  emitToUser(friendUserId, 'friend_call_invite', {
    roomCode,
    from: {
      id: userId,
      displayName: senderName,
      avatarUrl: sender?.avatarUrl || null,
      level: sender?.level || 1,
    },
    isFriend: true,
  });

  return res.json({ roomCode });
}));

// POST /friends/:friendUserId/call-decline — notify caller in-app when friend declines
friendRoutes.post('/friends/:friendUserId/call-decline', writeLimiter, validateParams(friendUserParam), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { friendUserId } = req.params as { friendUserId: string };

  const friendship = await findAcceptedFriendship(userId, friendUserId);
  if (!friendship) return res.status(403).json({ error: 'Not speaking friends yet' });

  const me = await prisma.user.findUnique({
    where: { id: userId },
    select: { displayName: true, username: true },
  });
  const byName = me?.displayName || me?.username || 'Your friend';
  emitToUser(friendUserId, 'friend_call_declined', { userId, byName });

  return res.json({ ok: true });
}));

export default friendRoutes;
