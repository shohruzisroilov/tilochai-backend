import { Server, Socket } from 'socket.io';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../db/prisma.js';
import { createLiveKitTokens, deleteRoom } from './livekitService.js';
import { resetPingFatigue } from './notificationService.js';
import { getSettingIntSync } from './settingsService.js';
import appConfig from '../config/env.js';
import { Server as HttpServer } from 'http';
import { findAllPairs } from './matchingService.js';
import { isOriginAllowed } from '../config/cors.js';
import { bankSessionMinutes } from './sessionAccounting.js';
import { isUserBanned } from './banCache.js';
import { tashkentToday, dateToString } from '../utils/timezone.js';
import { allowChatMessage } from './chatThrottle.js';
import { isPremiumActive } from '../routes/authRoutes.js';

const MAX_MESSAGE_LENGTH = 4000;
export const userSockets = new Map<string, string>();
const disconnectTimers = new Map<string, NodeJS.Timeout>();
const DISCONNECT_GRACE_MS = 5_000;
const PENDING_MATCH_TTL_MS = 20_000;
const privateRoomWaiters = new Map<string, { socket: CustomSocket; userId: string; createdAt: number }>();
const pendingMatches = new Map<string, { session_id: string; livekit_url: string; livekit_token: string; expiresAt: number }>();

let matchingLock = false;
let matchingPending = false;
let _io: Server | null = null;

export function getIO(): Server | null {
  return _io;
}

export function isUserSocketOnline(userId: string): boolean {
  return userSockets.has(userId);
}

export function isUserInSession(userId: string): boolean {
  if (!_io) return false;
  const sid = userSockets.get(userId);
  if (!sid) return false;
  const cs = _io.sockets.sockets.get(sid) as CustomSocket | undefined;
  return Boolean(cs?.currentSessionId);
}

function getLiveUserSocket(io: Server, userId: string): CustomSocket | undefined {
  const sid = userSockets.get(userId);
  if (!sid) return undefined;
  return io.sockets.sockets.get(sid) as CustomSocket | undefined;
}

async function deliverPendingMatch(socket: CustomSocket, userId: string): Promise<boolean> {
  const pending = pendingMatches.get(userId);
  if (!pending) return false;
  if (pending.expiresAt <= Date.now()) {
    pendingMatches.delete(userId);
    return false;
  }
  const active = await prisma.session.findFirst({
    where: { id: pending.session_id, status: 'active' },
    select: { id: true },
  }).catch(() => null);
  if (!active) {
    pendingMatches.delete(userId);
    return false;
  }
  socket.isWaiting = false;
  socket.matchingUser = null;
  socket.lastMatchingUser = null;
  socket.currentSessionId = pending.session_id;
  socket.join(`session:${pending.session_id}`);
  socket.emit('match_found', {
    status: 'matched',
    session_id: pending.session_id,
    livekit_url: pending.livekit_url,
    livekit_token: pending.livekit_token,
  });
  return true;
}

export function clearSessionFromSockets(
  io: Server | null | undefined,
  sessionId: string,
  userIds: Array<string | null | undefined>
): void {
  if (!io || !sessionId) return;
  const ids = new Set(userIds.filter((x): x is string => Boolean(x)));
  const roomName = `session:${sessionId}`;

  for (const uid of ids) {
    const sid = userSockets.get(uid);
    if (!sid) continue;
    const cs = io.sockets.sockets.get(sid) as CustomSocket | undefined;
    if (!cs) continue;
    if (cs.currentSessionId === sessionId) {
      cs.currentSessionId = undefined;
    }
    pendingMatches.delete(uid);
    cs.leave(roomName);
  }

  for (const s of io.sockets.sockets.values()) {
    const cs = s as CustomSocket;
    if (cs.currentSessionId === sessionId) {
      cs.currentSessionId = undefined;
      cs.leave(roomName);
    }
  }
}

export function emitToUser(userId: string, event: string, payload: unknown): boolean {
  if (!_io) return false;
  const sid = userSockets.get(userId);
  if (!sid) return false;
  _io.to(sid).emit(event, payload);
  return true;
}

export function getLobbySocketState(excludeUserId: string): {
  waitingIds: string[];
  onlineIds: string[];
} {
  const waitingIds: string[] = [];
  const onlineIds: string[] = [];
  if (!_io) return { waitingIds, onlineIds };

  const seen = new Set<string>();
  for (const s of _io.sockets.sockets.values()) {
    const cs = s as CustomSocket;
    const uid = cs.userId;
    if (!uid || uid === excludeUserId || seen.has(uid) || cs.currentSessionId) continue;
    seen.add(uid);
    if (cs.isWaiting) waitingIds.push(uid);
    else onlineIds.push(uid);
  }
  return { waitingIds, onlineIds };
}

export async function tryPairWaitingPartner(callerId: string, targetId: string): Promise<boolean> {
  if (!_io || callerId === targetId) return false;
  const targetSid = userSockets.get(targetId);
  if (!targetSid) return false;
  const targetSock = _io.sockets.sockets.get(targetSid) as CustomSocket | undefined;
  if (!targetSock || !targetSock.isWaiting || targetSock.currentSessionId) return false;

  const callerSid = userSockets.get(callerId);
  const callerSock = callerSid ? (_io.sockets.sockets.get(callerSid) as CustomSocket | undefined) : undefined;
  if (callerSock?.currentSessionId) return false;

  if (targetSock.blockedSet?.has(callerId) || callerSock?.blockedSet?.has(targetId)) {
    return false;
  }

  targetSock.isWaiting = false;
  if (targetSock.fallbackTimer) clearTimeout(targetSock.fallbackTimer);
  if (callerSock) {
    callerSock.isWaiting = false;
    if (callerSock.fallbackTimer) clearTimeout(callerSock.fallbackTimer);
  }

  await pairUsers(_io, callerId, targetId);
  return true;
}

async function notifyFriendsPresence(userId: string, online: boolean): Promise<void> {
  if (!_io) return;
  const rows = await prisma.friendship.findMany({
    where: {
      status: 'accepted',
      OR: [{ requesterId: userId }, { addresseeId: userId }],
    },
    select: { requesterId: true, addresseeId: true },
  });
  for (const r of rows) {
    const friendId = r.requesterId === userId ? r.addresseeId : r.requesterId;
    emitToUser(friendId, 'friend_presence', { userId, online });
  }
}

export interface CustomSocket extends Socket {
  userId?: string;
  isWaiting?: boolean;
  matchingUser?: any;
  blockedSet?: Set<string>;
  fallbackTimer?: NodeJS.Timeout;
  currentSessionId?: string;
  /** send_message vaqtlari (chatThrottle.ts). */
  chatTimes?: number[];
  /** matchingService.ts dagi MatchableSocket.lastMatchingUser izohiga qara. */
  lastMatchingUser?: any;
}

export function initSocketIO(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: {
      // Mirrors the HTTP allowlist. `origin: true` reflected whatever the caller sent,
      // which with credentials:true means any site could open an authenticated socket.
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (isOriginAllowed(origin)) return callback(null, true);
        console.warn('[socket] CORS blocked origin:', origin);
        return callback(null, false);
      },
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingTimeout: 60000,
    // Standart 1 MB. Eng katta qonuniy hodisa — 4000 belgili chat xabari; kattaroq
    // paketni server xotiraga olib, parse qilishiga hojat yo'q.
    maxHttpBufferSize: 64 * 1024,
  });

  _io = io;

  /**
   * Multi-instance fan-out, when Redis is configured.
   *
   * `@socket.io/redis-adapter` and `redis` are intentionally NOT in package.json —
   * the product runs a single PM2 instance and neither is needed for that. The import
   * is dynamic so a single-instance deploy does not have to carry them.
   *
   * The failure message matters: this used to log "Single instance mode" whether the
   * packages were absent or the connection had failed, so setting REDIS_URL and
   * scaling to two instances looked like it had worked while matching, chat and calls
   * silently only reached whichever instance the socket happened to land on. Say which
   * of the two it was, and say it loudly.
   */
  if (process.env.REDIS_URL) {
    Promise.all([
      // @ts-ignore — optional peer, see above
      import('@socket.io/redis-adapter'),
      // @ts-ignore — optional peer, see above
      import('redis'),
    ])
      .then(([{ createAdapter }, { createClient }]: any[]) => {
        const pubClient = createClient({ url: process.env.REDIS_URL });
        const subClient = pubClient.duplicate();
        return Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
          io.adapter(createAdapter(pubClient, subClient));
          console.log('[socket] Redis adapter attached — safe to run multiple instances');
        });
      })
      .catch((err: any) => {
        const missing = /Cannot find (module|package)/i.test(String(err?.message || ''));
        console.error(
          missing
            ? '[socket] REDIS_URL is set but the adapter packages are not installed. ' +
                'Run `npm i @socket.io/redis-adapter redis` or run a single instance — ' +
                'events are NOT being shared between instances.'
            : `[socket] Redis adapter failed to attach (${err?.message}). ` +
                'Events are NOT being shared between instances.'
        );
      });
  }

  io.use(async (socket: CustomSocket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));

    let decoded: { userId?: string };
    try {
      decoded = jwt.verify(token, appConfig.jwtSecret) as { userId: string };
    } catch {
      return next(new Error('Invalid token'));
    }

    // An admin token is signed with the same secret but has no userId; it must not
    // open a user socket.
    if (!decoded?.userId || typeof decoded.userId !== 'string') {
      return next(new Error('Invalid token'));
    }

    // Checked at the handshake, not only inside start_matching: a banned account could
    // otherwise still join a session room, send chat messages and request LiveKit
    // tokens for a call already in progress.
    if (await isUserBanned(decoded.userId)) {
      return next(new Error('Account suspended'));
    }

    socket.userId = decoded.userId;
    next();
  });

  io.on('connection', (socket: CustomSocket) => {
    const userId = socket.userId;
    if (!userId) return;

    if (disconnectTimers.has(userId)) {
      clearTimeout(disconnectTimers.get(userId)!);
      disconnectTimers.delete(userId);
      console.log(`User reconnected within grace period: userId=${userId}`);
    }

    notifyFriendsPresence(userId, true).catch(() => {});

    const existingSocketId = userSockets.get(userId);
    if (existingSocketId && existingSocketId !== socket.id) {
      const existingSocket = io.sockets.sockets.get(existingSocketId);
      if (existingSocket) {
        existingSocket.emit('error', { message: 'Connected from another device', code: 'DUPLICATE_SESSION' });
        setTimeout(() => {
          existingSocket.disconnect(true);
        }, 100);
      }
    }

    userSockets.set(userId, socket.id);

    prisma.user.update({
      where: { id: userId },
      data: { isOnline: true, lastSeen: new Date() },
    }).catch(console.error);

    socket.emit('waiting_update', { count: countWaiting(io) });
    deliverPendingMatch(socket, userId).catch(() => {});

    socket.on('join_session', async (payload: { session_id?: unknown } = {}) => {
      const session_id = typeof payload?.session_id === 'string' ? payload.session_id : '';
      if (!session_id) return;
      pendingMatches.delete(userId);

      const session = await prisma.session.findFirst({
        where: {
          id: session_id,
          OR: [{ userAId: userId }, { userBId: userId }],
        },
      }).catch(() => null);

      if (!session) {
        socket.emit('error', { message: 'Session not found' });
        return;
      }

      if (session.status !== 'active') {
        socket.emit('partner_left', { reason: 'partner_left' });
        return;
      }

      socket.join(`session:${session_id}`);
      socket.currentSessionId = session_id;

      const partnerId = session.userAId === userId ? session.userBId : session.userAId;
      if (partnerId) {
        const partnerSocketId = userSockets.get(partnerId);
        if (partnerSocketId) {
          const partnerSocket = io.sockets.sockets.get(partnerSocketId);
          const isPartnerInRoom = partnerSocket?.rooms?.has(`session:${session_id}`);

          io.to(partnerSocketId).emit('partner_joined', { session_id, userId });
          if (isPartnerInRoom) {
            socket.emit('partner_joined', { session_id, userId: partnerId });
          }
        }
      }
    });

    socket.on('send_message', async (payload: { session_id?: unknown; content?: unknown } = {}) => {
      const { session_id, content } = payload || {};
      // Mijoz istalgan JSON yuborishi mumkin: satr bo'lmagan `content` ilgari .trim() da
      // tashlab, ishlov berilmagan rad etish (unhandled rejection) qoldirardi.
      if (typeof session_id !== 'string' || typeof content !== 'string') return;
      if (!session_id || !content.trim()) return;

      const trimmed = content.trim().slice(0, MAX_MESSAGE_LENGTH);
      if (socket.currentSessionId !== session_id) return;
      if (!allowChatMessage((socket.chatTimes ??= []))) return;

      try {
        const msg = await prisma.message.create({
          data: {
            sessionId: session_id,
            senderId: userId,
            content: trimmed,
          },
        });

        const roomSockets = await io.in(`session:${session_id}`).fetchSockets();
        roomSockets.forEach((s) => {
          const cs = s as unknown as CustomSocket;
          cs.emit('message', {
            id: msg.id,
            sender_id: msg.senderId,
            content: msg.content,
            sent_at: msg.sentAt,
            is_own: cs.userId === userId,
          });
        });
      } catch (err) {
        console.error('Message insert error:', err);
      }
    });

    // Socket.IO lets a socket emit into any room name, member or not. Without this
    // check a client could broadcast into arbitrary `session:<uuid>` rooms.
    const isInSession = (session_id: string) =>
      Boolean(session_id) &&
      socket.currentSessionId === session_id &&
      socket.rooms.has(`session:${session_id}`);

    socket.on('typing', (payload: { session_id?: unknown } = {}) => {
      const session_id = typeof payload?.session_id === 'string' ? payload.session_id : '';
      if (!isInSession(session_id)) return;
      socket.to(`session:${session_id}`).emit('partner_typing', {});
    });

    socket.on('change_speaking_topic', (payload: { session_id?: unknown; topic_id?: unknown; part?: unknown; question_index?: unknown } = {}) => {
      const session_id = typeof payload?.session_id === 'string' ? payload.session_id : '';
      if (!isInSession(session_id)) return;
      const topic_id = typeof payload?.topic_id === 'string' ? payload.topic_id : '';
      const part = typeof payload?.part === 'number' ? payload.part : Number(payload?.part);
      const question_index = typeof payload?.question_index === 'number' ? payload.question_index : Number(payload?.question_index);
      if (!topic_id || !Number.isFinite(part) || !Number.isFinite(question_index)) return;
      socket.to(`session:${session_id}`).emit('speaking_topic_changed', { topic_id, part, question_index });
    });

    socket.on('start_call', async (payload: { session_id?: unknown } = {}) => {
      const session_id = typeof payload?.session_id === 'string' ? payload.session_id : '';
      if (!session_id) return;

      const sess = await prisma.session.findFirst({
        // status must be 'active': an ended session should not be re-openable.
        where: { id: session_id, status: 'active', OR: [{ userAId: userId }, { userBId: userId }] },
      }).catch(() => null);

      if (!sess || !sess.userAId || !sess.userBId) {
        socket.emit('error', { message: 'Active session not found' });
        return;
      }

      const partnerId = sess.userAId === userId ? sess.userBId : sess.userAId;
      let lk: Awaited<ReturnType<typeof createLiveKitTokens>>;
      try {
        lk = await createLiveKitTokens(session_id, userId, partnerId);
      } catch (err: any) {
        console.error('[start_call] createLiveKitTokens failed:', err?.message || err);
        socket.emit('error', { message: 'Could not start call right now' });
        return;
      }

      socket.emit('call_started', {
        livekit_url: lk.wsUrl,
        livekit_token: sess.userAId === userId ? lk.tokenA : lk.tokenB,
        room_name: sess.dailyRoomName,
      });

      const partnerSocketId = userSockets.get(partnerId);
      if (partnerSocketId) {
        io.to(partnerSocketId).emit('call_started', {
          livekit_url: lk.wsUrl,
          livekit_token: sess.userAId === userId ? lk.tokenB : lk.tokenA,
          room_name: sess.dailyRoomName,
        });
      }
    });

    socket.on('start_matching', async (payload: any = {}) => {
      if (socket.isWaiting) return;
      if (await deliverPendingMatch(socket, userId)) return;

      const user = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      if (!user) return;

      if (user.isBanned) {
        socket.emit('banned', {});
        return;
      }

      // Yangi sherik qidirayotgan odam eski qo'ng'iroqdan chiqib ketgan. Server qayta ishga
      // tushganda (har deploy) uzilish taymerlari xotiradan yo'qoladi va sessiya 'active'
      // qolib ketardi; frontend 'already_in_call' ni tinglamagani uchun qidiruv jimgina
      // to'xtab qolardi. Endi bunday sessiya shu yerda yopiladi va qidiruv davom etadi.
      await endAbandonedSessions(io, userId);

      // Check daily limit (base free minutes + referral bonus minutes; 0 = unlimited):
      const dailyLimit = getSettingIntSync('daily_free_minutes');
      const premiumActive = isPremiumActive(user);
      if (!premiumActive && dailyLimit > 0) {
        const todayStr = tashkentToday();
        const resetStr = dateToString(user.dailyResetAt) || '';
        const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
        const bonusMinutes = (user as any).bonusMinutes || 0;
        const available = Math.max(0, dailyLimit - usedToday) + bonusMinutes;

        if (available <= 0) {
          socket.emit('daily_limit_reached', {
            usedToday,
            dailyLimit,
            bonusMinutes,
            availableMinutes: 0,
          });
          return;
        }
      }

      const blocks = await prisma.block.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      }).catch(() => []);
      const blockedIds = blocks.map((b: any) => (b.blockerId === userId ? b.blockedId : b.blockerId));
      socket.blockedSet = new Set(blockedIds);

      // Fetch recent partners to avoid immediate rematch
      const recentSessions = await prisma.session.findMany({
        where: {
          OR: [{ userAId: userId }, { userBId: userId }],
          status: 'ended',
        },
        orderBy: { endedAt: 'desc' },
        take: 3,
        select: { userAId: true, userBId: true },
      }).catch(() => []);

      const recentPartnerIds = new Set<string>();
      for (const s of recentSessions) {
        if (s.userAId && s.userAId !== userId) recentPartnerIds.add(s.userAId);
        if (s.userBId && s.userBId !== userId) recentPartnerIds.add(s.userBId);
      }

      const rawPref = payload?.partnerPref;
      // "Same gender only" (mockup 1b): faqat o'z jinsini so'rash mumkin, ikkala jins uchun.
      // Hamma uchun bepul (egasi qarori 2026-12-11, docs/qarorlar.md): bu xavfsizlik funksiyasi,
      // ayniqsa qizlar uchun, pullik imtiyoz emas. Ilgari (2026-12-02) faqat Premium edi.
      const partnerPref = (user.gender && rawPref === user.gender) ? user.gender : 'any';
      // "Top rated" filter: 90%+ 👍 share. The seeker's own share is stored too, so other
      // people's top-rated filter can be checked against them. Premium-only: for a free user it
      // is ignored here, whatever the client sends, so an old app build or a hand-made socket
      // message cannot unlock it.
      const minPositivePct = premiumActive && payload?.topRated === true ? 90 : null;
      const ratingRows = await prisma.$queryRaw<Array<{ good: number; total: number }>>`
        SELECT COUNT(*) FILTER (WHERE score >= 4)::int AS good, COUNT(*)::int AS total
        FROM ratings WHERE rated_id = ${userId}::uuid
      `.catch(() => [] as Array<{ good: number; total: number }>);
      const ratingTotal = Number(ratingRows[0]?.total || 0);
      const positivePct = ratingTotal > 0 ? Math.round((Number(ratingRows[0]?.good || 0) / ratingTotal) * 100) : null;
      const rawMin = Number(payload?.minLevel);
      const rawMax = Number(payload?.maxLevel);
      const minLevel = Number.isInteger(rawMin) && rawMin >= 1 && rawMin <= 6 ? rawMin : 1;
      const maxLevel = Number.isInteger(rawMax) && rawMax >= minLevel && rawMax <= 6 ? rawMax : 6;

      socket.isWaiting = true;
      socket.matchingUser = {
        ...user,
        isPremium: premiumActive,
        partnerPref,
        minLevel,
        maxLevel,
        minPositivePct,
        positivePct,
        recentPartnerIds,
        waitingSince: Date.now(),
      };

      if (socket.fallbackTimer) clearTimeout(socket.fallbackTimer);
      socket.fallbackTimer = setTimeout(() => {
        if (socket.isWaiting) {
          socket.emit('match_no_partner_yet', {});
        }
      }, 10000);

      socket.emit('match_waiting', { message: 'Searching for a partner...' });
      broadcastWaiting(io);
      runMatching(io);
    });

    socket.on('cancel_matching', async () => {
      pendingMatches.delete(userId);
      if (socket.fallbackTimer) {
        clearTimeout(socket.fallbackTimer);
        socket.fallbackTimer = undefined;
      }
      socket.isWaiting = false;
      socket.matchingUser = null;
      socket.lastMatchingUser = null;
      // The socket is still connected — cancelling the search does not make the user
      // offline. Marking them offline here hid them from presence while they browsed.
      await prisma.user
        .update({ where: { id: userId }, data: { lastSeen: new Date() } })
        .catch(() => null);
      socket.emit('match_cancelled', {});
      broadcastWaiting(io);
    });

    socket.on('join_private_room', async (payload: { room_code?: unknown } = {}) => {
      const room_code = typeof payload?.room_code === 'string' ? payload.room_code : '';
      if (!room_code) return;
      const code = room_code.trim().toLowerCase().slice(0, 32);
      if (!code) return;

      if (socket.fallbackTimer) {
        clearTimeout(socket.fallbackTimer);
        socket.fallbackTimer = undefined;
      }
      const wasWaiting = Boolean(socket.isWaiting);
      socket.isWaiting = false;
      socket.matchingUser = null;
      socket.lastMatchingUser = null;
      for (const [c, w] of privateRoomWaiters.entries()) {
        if (w.userId === userId) {
          privateRoomWaiters.delete(c);
        }
      }
      if (wasWaiting) broadcastWaiting(io);

      const user = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      if (!user || user.isBanned) {
        socket.emit('banned', {});
        return;
      }

      // Yangi sherik qidirayotgan odam eski qo'ng'iroqdan chiqib ketgan. Server qayta ishga
      // tushganda (har deploy) uzilish taymerlari xotiradan yo'qoladi va sessiya 'active'
      // qolib ketardi; frontend 'already_in_call' ni tinglamagani uchun qidiruv jimgina
      // to'xtab qolardi. Endi bunday sessiya shu yerda yopiladi va qidiruv davom etadi.
      await endAbandonedSessions(io, userId);

      const dailyLimit = getSettingIntSync('daily_free_minutes');
      if (!isPremiumActive(user) && dailyLimit > 0) {
        const todayStr = tashkentToday();
        const resetStr = dateToString(user.dailyResetAt) || '';
        const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
        const bonusMinutes = (user as any).bonusMinutes || 0;
        const available = Math.max(0, dailyLimit - usedToday) + bonusMinutes;
        if (available <= 0) {
          socket.emit('daily_limit_reached', { usedToday, dailyLimit, bonusMinutes });
          return;
        }
      }

      const existing = privateRoomWaiters.get(code);
      if (existing && existing.userId !== userId && existing.socket.connected) {
        const blocked = await prisma.block.findFirst({
          where: {
            OR: [
              { blockerId: userId, blockedId: existing.userId },
              { blockerId: existing.userId, blockedId: userId },
            ],
          },
          select: { id: true },
        }).catch(() => null);

        if (blocked) {
          socket.emit('error', { message: 'Cannot join room with a blocked user' });
          return;
        }

        privateRoomWaiters.delete(code);
        await pairUsers(io, existing.userId, userId);
      } else {
        privateRoomWaiters.set(code, { socket, userId, createdAt: Date.now() });
        socket.emit('private_room_waiting', { room_code: code });
      }
    });

    socket.on('leave_private_room', (payload: { room_code?: unknown } = {}) => {
      const room_code = typeof payload?.room_code === 'string' ? payload.room_code : '';
      if (room_code) {
        const code = room_code.trim().toLowerCase().slice(0, 32);
        if (privateRoomWaiters.get(code)?.userId === userId) {
          privateRoomWaiters.delete(code);
        }
      } else {
        for (const [c, w] of privateRoomWaiters.entries()) {
          if (w.userId === userId) {
            privateRoomWaiters.delete(c);
          }
        }
      }
      socket.emit('private_room_left', {});
    });

    socket.on('disconnect', () => {
      if (socket.fallbackTimer) {
        clearTimeout(socket.fallbackTimer);
        socket.fallbackTimer = undefined;
      }
      socket.isWaiting = false;
      socket.matchingUser = null;
      socket.lastMatchingUser = null;

      for (const [c, w] of privateRoomWaiters.entries()) {
        if (w.socket.id === socket.id) {
          privateRoomWaiters.delete(c);
        }
      }

      /**
       * A disconnect from a socket this user has already replaced is not a departure.
       *
       * Socket.IO reconnects under a new socket id, and the old socket's `disconnect`
       * can arrive after the new one has connected — up to pingTimeout later on a
       * network blip. Running the teardown unconditionally then deleted the LIVE
       * socket from `userSockets` (so the partner's `partner_joined` and
       * `call_started` went nowhere), marked a connected user offline, and armed a
       * 30-second timer that ended the session the user was still sitting in.
       *
       * If the map no longer points at this socket, someone else owns the user now and
       * there is nothing here to clean up.
       */
      if (userSockets.get(userId) !== socket.id) {
        return;
      }

      userSockets.delete(userId);
      notifyFriendsPresence(userId, false).catch(() => {});

      prisma.user.update({
        where: { id: userId },
        data: { isOnline: false, lastSeen: new Date() },
      }).catch(console.error);

      broadcastWaiting(io);

      if (!socket.currentSessionId) {
        return;
      }

      const sessionId = socket.currentSessionId;
      const timer = setTimeout(async () => {
        disconnectTimers.delete(userId);

        // Reconnecting clears this timer, but a reconnect that lands in the same tick
        // as the timer firing would not. Checking the live map here closes that gap.
        if (userSockets.has(userId)) return;

        try {
          const sess = await prisma.session.findUnique({ where: { id: sessionId } });
          if (!sess || sess.status !== 'active') return;
          if (userSockets.has(userId)) return;

          const closed = await prisma.session.updateMany({
            where: { id: sessionId, status: 'active' },
            data: { status: 'ended', endedAt: new Date() },
          });
          if (closed.count === 0) return;

          const partnerId = sess.userAId === userId ? sess.userBId : sess.userAId;
          io.to(`session:${sessionId}`).emit('partner_left', { reason: 'partner_left' });
          if (partnerId) {
            emitToUser(partnerId, 'partner_left', { reason: 'partner_left' });
          }
          clearSessionFromSockets(io, sessionId, [sess.userAId, sess.userBId]);

          await bankSessionMinutes([sessionId]).catch(console.error);

          if (sess.dailyRoomName) deleteRoom(sess.dailyRoomName).catch(() => {});
        } catch (err) {
          console.error('Session end timer error:', err);
        }
      }, DISCONNECT_GRACE_MS);

      disconnectTimers.set(userId, timer);
    });
  });

  startPrivateRoomWaiterSweeper();
  startStaleSessionSweeper(io);
  startDailyLimitSweeper(io);
  startMatchingTicker(io);

  return io;
}

const MATCHING_TICK_MS = 1500;

function startMatchingTicker(io: Server) {
  const tick = () => {
    broadcastWaiting(io);
    if (countWaiting(io) >= 2) runMatching(io);
  };
  const interval = setInterval(tick, MATCHING_TICK_MS);
  interval.unref();
}

let _lastWaitingCount = -1;

function countWaiting(io: Server): number {
  return [...io.sockets.sockets.values()].filter((s) => {
    const cs = s as CustomSocket;
    return cs.isWaiting && cs.matchingUser;
  }).length;
}

function broadcastWaiting(io: Server) {
  const count = countWaiting(io);
  if (count === _lastWaitingCount) return;
  _lastWaitingCount = count;
  io.emit('waiting_update', { count });
}

/**
 * Ends live sessions where a free user has run past the daily allowance.
 *
 * The limit was only ever checked in `start_matching`, and minutes were only added
 * when a session ended. So a free account on a ten-minute allowance could open one
 * session and stay in it until the three-hour stale sweeper noticed — the cap held for
 * the second conversation of the day and not the first, which is the one that matters.
 *
 * Sweeping is restart-safe in a way a per-session timer would not be: a redeploy in the
 * middle of a call does not hand anybody an unlimited session.
 */
const WAITER_SWEEP_MS = 30_000;
const FRIEND_WAITER_TTL_MS = 90_000;
const PRIVATE_WAITER_TTL_MS = 10 * 60 * 1000;

function startPrivateRoomWaiterSweeper() {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [code, waiter] of privateRoomWaiters) {
      const ttl = code.startsWith('fr_') ? FRIEND_WAITER_TTL_MS : PRIVATE_WAITER_TTL_MS;
      if (now - waiter.createdAt > ttl || !waiter.socket.connected) {
        privateRoomWaiters.delete(code);
      }
    }
  }, WAITER_SWEEP_MS);
  timer.unref();
}

const DAILY_LIMIT_SWEEP_MS = 10_000;
let _dailySweeping = false;

function startDailyLimitSweeper(io: Server) {
  const timer = setInterval(async () => {
    if (_dailySweeping) return;
    _dailySweeping = true;
    try {
      const activeSessions = await prisma.session.findMany({
        where: { status: 'active', startedAt: { not: null } },
        select: {
          id: true,
          startedAt: true,
          dailyRoomName: true,
          userAId: true,
          userBId: true,
          userA: { select: { id: true, dailyMinutes: true, dailyResetAt: true, bonusMinutes: true, isPremium: true, premiumUntil: true } },
          userB: { select: { id: true, dailyMinutes: true, dailyResetAt: true, bonusMinutes: true, isPremium: true, premiumUntil: true } },
        },
      });

      const dailyLimit = getSettingIntSync('daily_free_minutes');
      const todayStr = tashkentToday();
      const toEnd: Array<{
        id: string;
        dailyRoomName: string | null;
        userAId: string | null;
        userBId: string | null;
        limitHitA: boolean;
        limitHitB: boolean;
      }> = [];

      for (const sess of activeSessions) {
        if (!sess.startedAt) continue;
        const elapsedMins = (Date.now() - sess.startedAt.getTime()) / 60000;

        const checkLimit = (u: any) => {
          if (!u) return false;
          if (isPremiumActive(u) || dailyLimit <= 0) return false;
          const resetStr = dateToString(u.dailyResetAt) || '';
          const usedToday = resetStr === todayStr ? (u.dailyMinutes || 0) : 0;
          const bonus = u.bonusMinutes || 0;
          const available = Math.max(0, dailyLimit - usedToday) + bonus;
          return elapsedMins >= available;
        };

        const limitHitA = checkLimit(sess.userA);
        const limitHitB = checkLimit(sess.userB);
        if (limitHitA || limitHitB) {
          toEnd.push({
            id: sess.id,
            dailyRoomName: sess.dailyRoomName,
            userAId: sess.userAId,
            userBId: sess.userBId,
            limitHitA,
            limitHitB,
          });
        }
      }

      if (toEnd.length > 0) {
        const endIds = toEnd.map((item) => item.id);
        await prisma.session.updateMany({
          where: { id: { in: endIds }, status: 'active' },
          data: { status: 'ended', endedAt: new Date() },
        }).catch(() => {});

        for (const item of toEnd) {
          console.log(`[dailyLimitSweeper] Ending session ${item.id} due to ${dailyLimit}m daily limit reached`);

          // 1. Delete LiveKit room to cut off audio stream immediately
          if (item.dailyRoomName) {
            deleteRoom(item.dailyRoomName).catch(() => {});
          }

          // 2. Emit partner_left individually: daily_limit only to the user(s) who hit their limit
          if (item.userAId) {
            emitToUser(item.userAId, 'partner_left', {
              reason: item.limitHitA ? 'daily_limit' : 'partner_left',
            });
          }
          if (item.userBId) {
            emitToUser(item.userBId, 'partner_left', {
              reason: item.limitHitB ? 'daily_limit' : 'partner_left',
            });
          }
          clearSessionFromSockets(io, item.id, [item.userAId, item.userBId]);
        }

        // 3. Batch bank minutes
        await bankSessionMinutes(endIds).catch(console.error);
      }
    } catch (err: any) {
      console.warn('[dailyLimitSweeper]', err?.message);
    } finally {
      _dailySweeping = false;
    }
  }, DAILY_LIMIT_SWEEP_MS);
  timer.unref();
}

/**
 * Foydalanuvchining hali 'active' turgan jonli sessiyalarini yopadi (u yangi qidiruv boshladi).
 * Davomiylik 30 daqiqa bilan cheklanadi, xuddi stale sweeper'dagidek: tashlab ketilgan
 * sessiya soatlab hisoblanib ketmasin. Sherigiga 'partner_left' yuboriladi.
 */
async function endAbandonedSessions(io: Server, userId: string): Promise<void> {
  try {
    const ended = await prisma.$queryRaw<Array<{ id: string; user_a_id: string | null; user_b_id: string | null; daily_room_name: string | null }>>`
      UPDATE sessions
         SET status = 'ended',
             ended_at = LEAST(now(), COALESCE(started_at, now()) + interval '30 minutes')
       WHERE status = 'active'
         AND kind <> 'ai'
         AND (user_a_id = ${userId}::uuid OR user_b_id = ${userId}::uuid)
       RETURNING id, user_a_id, user_b_id, daily_room_name
    `;
    if (!ended.length) return;
    await bankSessionMinutes(ended.map((x) => x.id)).catch(console.error);
    for (const sess of ended) {
      io.to(`session:${sess.id}`).emit('partner_left', { reason: 'partner_left' });
      const partnerId = sess.user_a_id === userId ? sess.user_b_id : sess.user_a_id;
      if (partnerId) emitToUser(partnerId, 'partner_left', { reason: 'partner_left' });
      clearSessionFromSockets(io, sess.id, [sess.user_a_id, sess.user_b_id]);
      if (sess.daily_room_name) deleteRoom(sess.daily_room_name).catch(() => {});
    }
  } catch (err) {
    console.error('[socket] endAbandonedSessions:', err);
  }
}

let _staleSweeping = false;

function startStaleSessionSweeper(io: Server) {
  const sweep = async () => {
    if (_staleSweeping) return;
    _staleSweeping = true;
    try {
      const staleSessions = await prisma.$queryRaw<Array<{ id: string; user_a_id: string; user_b_id: string; daily_room_name: string | null }>>`
        UPDATE sessions
        SET status = 'ended', ended_at = started_at + interval '30 minutes'
        WHERE status = 'active'
          AND started_at < now() - interval '3 hours'
        RETURNING id, user_a_id, user_b_id, daily_room_name
      `;
      // These were never billed before: the sweeper closed the row and moved on, so a
      // session left open by a dropped client cost its participants nothing.
      await bankSessionMinutes(staleSessions.map((x) => x.id)).catch(console.error);

      for (const sess of staleSessions) {
        io.to(`session:${sess.id}`).emit('partner_left', { reason: 'partner_left' });
        clearSessionFromSockets(io, sess.id, [sess.user_a_id, sess.user_b_id]);
        if (sess.daily_room_name) deleteRoom(sess.daily_room_name).catch(() => {});
        await prisma.user.updateMany({
          where: { id: { in: [sess.user_a_id, sess.user_b_id].filter(Boolean) } },
          data: { isOnline: false },
        }).catch(() => {});
      }
    } catch (err) {
      console.error('Stale session sweeper error:', err);
    } finally {
      _staleSweeping = false;
    }
  };
  const interval = setInterval(sweep, 10 * 60 * 1000);
  interval.unref();
}

async function runMatching(io: Server) {
  if (matchingLock) {
    matchingPending = true;
    return;
  }

  matchingLock = true;
  matchingPending = false;

  const waiting = [...io.sockets.sockets.values()].filter((s) => {
    const cs = s as CustomSocket;
    return cs.isWaiting && cs.matchingUser;
  }) as CustomSocket[];

  const pairs = findAllPairs(waiting);

  matchingLock = false;

  if (matchingPending) {
    matchingPending = false;
    runMatching(io);
  }

  if (pairs.length > 0) {
    Promise.all(pairs.map(([a, b]) => pairUsers(io, a.userId!, b.userId!)))
      .catch(console.error);
  }
}

async function pairUsers(io: Server, userAId: string, userBId: string) {
  const preA = getLiveUserSocket(io, userAId);
  const preB = getLiveUserSocket(io, userBId);

  if (!preA?.connected || !preB?.connected) {
    const stillHere = preA?.connected ? preA : (preB?.connected ? preB : null);
    if (stillHere && stillHere.userId) {
      await restoreWaitingSocket(stillHere, stillHere.userId);
      runMatching(io);
    }
    return;
  }

  // Ensure neither user already has an active call before pairing (concurrency guard)
  const activeSessions = await prisma.session.findMany({
    where: {
      status: 'active',
      OR: [
        { userAId },
        { userBId: userAId },
        { userAId: userBId },
        { userBId },
      ],
    },
    select: { userAId: true, userBId: true },
  }).catch(() => null);

  if (!activeSessions) {
    return handlePairError(io, userAId, userBId, new Error('Failed to check active sessions'));
  }

  if (activeSessions.length > 0) {
    const busyIds = new Set<string>();
    for (const s of activeSessions) {
      if (s.userAId) busyIds.add(s.userAId);
      if (s.userBId) busyIds.add(s.userBId);
    }
    // Never re-queue a user who already has an active session (avoids infinite 1.5s retry loop)
    await Promise.all([
      !busyIds.has(userAId) ? restoreWaitingSocket(getLiveUserSocket(io, userAId), userAId) : Promise.resolve(),
      !busyIds.has(userBId) ? restoreWaitingSocket(getLiveUserSocket(io, userBId), userBId) : Promise.resolve(),
    ]);
    return;
  }

  const sessionId = randomUUID();
  let session: any;
  let lk: any;
  try {
    lk = await createLiveKitTokens(sessionId, userAId, userBId);

    session = await prisma.session.create({
      data: {
        id: sessionId,
        userAId,
        userBId,
        status: 'active',
        startedAt: new Date(),
        dailyRoomUrl: lk.wsUrl,
        dailyRoomName: lk.roomName,
      },
    });

    await prisma.user.updateMany({
      where: { id: { in: [userAId, userBId] } },
      data: { isOnline: false },
    });
  } catch (err) {
    return handlePairError(io, userAId, userBId, err);
  }

  resetPingFatigue([userAId, userBId]);

  try {
    const socketA = getLiveUserSocket(io, userAId);
    const socketB = getLiveUserSocket(io, userBId);

    // Abort pairing if either socket dropped while LiveKit tokens / DB session were being created
    if (!socketA?.connected || !socketB?.connected) {
      await prisma.session.update({
        where: { id: session.id },
        data: { status: 'ended', endedAt: new Date() },
      }).catch(() => null);
      if (lk?.roomName) deleteRoom(lk.roomName).catch(() => {});
      const stillHere = socketA?.connected ? socketA : (socketB?.connected ? socketB : null);
      if (stillHere?.userId) {
        await restoreWaitingSocket(stillHere, stillHere.userId);
        runMatching(io);
      }
      return;
    }

    const expiresAt = Date.now() + PENDING_MATCH_TTL_MS;
    const payloadA = {
      status: 'matched',
      session_id: session.id,
      livekit_url: lk.wsUrl,
      livekit_token: lk.tokenA,
    };
    const payloadB = {
      status: 'matched',
      session_id: session.id,
      livekit_url: lk.wsUrl,
      livekit_token: lk.tokenB,
    };
    pendingMatches.set(userAId, { session_id: session.id, livekit_url: lk.wsUrl, livekit_token: lk.tokenA, expiresAt });
    pendingMatches.set(userBId, { session_id: session.id, livekit_url: lk.wsUrl, livekit_token: lk.tokenB, expiresAt });

    if (socketA.fallbackTimer) {
      clearTimeout(socketA.fallbackTimer);
      socketA.fallbackTimer = undefined;
    }
    socketA.lastMatchingUser = null;
    socketA.currentSessionId = session.id;
    socketA.join(`session:${session.id}`);
    socketA.emit('match_found', payloadA);

    if (socketB.fallbackTimer) {
      clearTimeout(socketB.fallbackTimer);
      socketB.fallbackTimer = undefined;
    }
    socketB.lastMatchingUser = null;
    socketB.currentSessionId = session.id;
    socketB.join(`session:${session.id}`);
    socketB.emit('match_found', payloadB);

    console.log(`Paired: ${userAId} <-> ${userBId}, session: ${session.id}`);
  } catch (err) {
    console.error('pairUsers emit error:', err);
  }
}

async function restoreWaitingSocket(socket: CustomSocket | undefined, uid: string) {
  if (!socket?.connected || socket.currentSessionId) return;
  // findAllPairs() juftlashda matchingUser'ni null qiladi, shuning uchun filtrlar
  // lastMatchingUser'dan olinadi. Aks holda "faqat ayollar" va daraja oralig'i jimgina
  // yo'qolib, keyingi juftlash filtrsiz bo'lardi.
  const prev = socket.matchingUser ?? socket.lastMatchingUser;
  // Only restore sockets that originated from the public random queue
  if (!prev) return;

  const prevMeta = {
    partnerPref: prev.partnerPref,
    minLevel: prev.minLevel,
    maxLevel: prev.maxLevel,
    minPositivePct: prev.minPositivePct,
    positivePct: prev.positivePct,
    recentPartnerIds: prev.recentPartnerIds,
    waitingSince: prev.waitingSince,
  };

  const freshUser = await prisma.user.findUnique({ where: { id: uid } }).catch(() => null);
  if (!freshUser || freshUser.isBanned) return;
  // Abort if socket disconnected, joined a session, was replaced, or cancelled mid-await
  if (!socket.connected || socket.currentSessionId || userSockets.get(uid) !== socket.id) return;
  if (!socket.matchingUser && !socket.lastMatchingUser) return;

  socket.isWaiting = true;
  socket.matchingUser = { ...freshUser, isPremium: isPremiumActive(freshUser), ...prevMeta };
  socket.emit('match_waiting', {});
}

async function handlePairError(io: Server, userAId: string, userBId: string, err: any) {
  console.error('pairUsers error:', err);
  const socketA = getLiveUserSocket(io, userAId);
  const socketB = getLiveUserSocket(io, userBId);
  await Promise.all([
    restoreWaitingSocket(socketA, userAId),
    restoreWaitingSocket(socketB, userBId),
  ]);
}
