import { Server, Socket } from 'socket.io';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../db/prisma.js';
import { createLiveKitTokens, deleteRoom, removeRoomParticipant } from './livekitService.js';
import { cleanupStaleGroupRooms, leaveGroupRoom, updateGroupRoomTopic } from './groupRoomService.js';
import { resetPingFatigue } from './notificationService.js';
import { getSettingInt, getSettingIntSync } from './settingsService.js';
import appConfig from '../config/env.js';
import { Server as HttpServer } from 'http';
import { findAllPairs } from './matchingService.js';
import { isOriginAllowed } from '../config/cors.js';
import { bankSessionMinutes } from './sessionAccounting.js';
import { isUserBanned } from './banCache.js';
import { tashkentToday, dateToString } from '../utils/timezone.js';

const MAX_MESSAGE_LENGTH = 4000;
export const userSockets = new Map<string, string>();
const disconnectTimers = new Map<string, NodeJS.Timeout>();
const groupDisconnectTimers = new Map<string, NodeJS.Timeout>();
const DISCONNECT_GRACE_MS = 5_000;
const GROUP_DISCONNECT_GRACE_MS = 10_000;
const privateRoomWaiters = new Map<string, { socket: CustomSocket; userId: string; createdAt: number }>();

let matchingLock = false;
let matchingPending = false;
let _io: Server | null = null;

export function getIO(): Server | null {
  return _io;
}

export interface CustomSocket extends Socket {
  userId?: string;
  isWaiting?: boolean;
  matchingUser?: any;
  blockedSet?: Set<string>;
  fallbackTimer?: NodeJS.Timeout;
  currentSessionId?: string;
  currentGroupRoomId?: string;
}

// Imported from shared timezone utility — Tashkent-aware
export { dateToString as getDailyResetDateString } from '../utils/timezone.js';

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
    if (groupDisconnectTimers.has(userId)) {
      clearTimeout(groupDisconnectTimers.get(userId)!);
      groupDisconnectTimers.delete(userId);
    }

    const existingSocketId = userSockets.get(userId);
    if (existingSocketId && existingSocketId !== socket.id) {
      const existingSocket = io.sockets.sockets.get(existingSocketId);
      if (existingSocket) {
        existingSocket.emit('error', { message: 'Connected from another device', code: 'DUPLICATE_SESSION' });
        existingSocket.disconnect(true);
      }
    }

    userSockets.set(userId, socket.id);

    prisma.user.update({
      where: { id: userId },
      data: { isOnline: true, lastSeen: new Date() },
    }).catch(console.error);

    socket.emit('waiting_update', { count: countWaiting(io) });

    socket.on('join_session', async ({ session_id }: { session_id: string }) => {
      if (!session_id) return;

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

    socket.on('send_message', async ({ session_id, content }: { session_id: string; content: string }) => {
      if (!session_id || !content?.trim()) return;

      const trimmed = content.trim().slice(0, MAX_MESSAGE_LENGTH);
      if (socket.currentSessionId !== session_id) return;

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

    socket.on('typing', ({ session_id }: { session_id: string }) => {
      if (!isInSession(session_id)) return;
      socket.to(`session:${session_id}`).emit('partner_typing', {});
    });

    socket.on('change_speaking_topic', ({ session_id, topic_id, part, question_index }: any) => {
      if (!isInSession(session_id)) return;
      socket.to(`session:${session_id}`).emit('speaking_topic_changed', { topic_id, part, question_index });
    });

    // ─── Group Speaking Room Socket Events ──────────────────────────────────
    socket.on('join_group_room', async ({ room_id }: { room_id: string }) => {
      if (!room_id) return;
      const membership = await prisma.groupRoomParticipant
        .findFirst({
          where: { roomId: room_id, userId, status: 'active' },
          select: { id: true },
        })
        .catch(() => null);
      if (!membership) return;

      socket.join(`group:${room_id}`);
      socket.currentGroupRoomId = room_id;
    });

    socket.on('leave_group_room', ({ room_id }: { room_id?: string }) => {
      const target = room_id || socket.currentGroupRoomId;
      if (target) {
        socket.leave(`group:${target}`);
        if (socket.currentGroupRoomId === target) {
          socket.currentGroupRoomId = undefined;
        }
      }
    });

    socket.on('group_send_message', async ({ room_id, content }: { room_id: string; content: string }) => {
      if (!room_id || !content?.trim()) return;
      if (socket.currentGroupRoomId !== room_id || !socket.rooms.has(`group:${room_id}`)) return;

      const trimmed = content.trim().slice(0, MAX_MESSAGE_LENGTH);
      try {
        const msg = await prisma.groupRoomMessage.create({
          data: { roomId: room_id, senderId: userId, content: trimmed },
          include: {
            sender: { select: { id: true, displayName: true, username: true, avatarUrl: true } },
          },
        });

        const roomSockets = await io.in(`group:${room_id}`).fetchSockets();
        roomSockets.forEach((s) => {
          const cs = s as unknown as CustomSocket;
          cs.emit('group_message', {
            id: msg.id,
            sender_id: msg.senderId,
            senderId: msg.senderId,
            senderName: msg.sender?.displayName || msg.sender?.username || 'Speaker',
            senderAvatarUrl: msg.sender?.avatarUrl || null,
            content: msg.content,
            sent_at: msg.sentAt,
            sentAt: msg.sentAt,
            is_own: cs.userId === userId,
          });
        });
      } catch (err) {
        console.error('Group message insert error:', err);
      }
    });

    socket.on('group_change_topic', async ({ room_id, topic_id, part, question_index }: any) => {
      if (!room_id || socket.currentGroupRoomId !== room_id || !socket.rooms.has(`group:${room_id}`)) return;
      await updateGroupRoomTopic({
        roomId: room_id,
        userId,
        part: Number(part) || 1,
        topicId: topic_id || null,
        questionIndex: Number(question_index) || 0,
      }).catch(() => null);
      socket.to(`group:${room_id}`).emit('group_topic_changed', {
        room_id,
        topic_id,
        part,
        question_index,
      });
    });

    socket.on('start_call', async ({ session_id }: { session_id: string }) => {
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

      const user = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      if (!user) return;

      if (user.isBanned) {
        socket.emit('banned', {});
        return;
      }

      // Check if user already has an active session
      const activeSession = await prisma.session.findFirst({
        where: {
          OR: [{ userAId: userId }, { userBId: userId }],
          status: 'active',
        },
        select: { id: true },
      }).catch(() => null);

      if (activeSession) {
        socket.emit('already_in_call', { sessionId: activeSession.id });
        return;
      }

      // Ensure any lingering group room membership is closed before 1-on-1 matching.
      const lingeringGroup = await prisma.groupRoomParticipant.findMany({
        where: { userId, status: 'active' },
        select: { roomId: true },
      }).catch(() => []);
      for (const gp of lingeringGroup) {
        await leaveGroupRoom({ roomId: gp.roomId, userId }).catch(() => {});
      }

      // Check daily limit (base free minutes + referral bonus minutes; 0 = unlimited):
      const dailyLimit = getSettingIntSync('daily_free_minutes');
      if (!user.isPremium && dailyLimit > 0) {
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
      const partnerPref = (user.gender === 'female' && rawPref === 'female') ? 'female' : 'any';

      socket.isWaiting = true;
      socket.matchingUser = {
        ...user,
        partnerPref,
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
      if (socket.fallbackTimer) clearTimeout(socket.fallbackTimer);
      socket.isWaiting = false;
      socket.matchingUser = null;
      // The socket is still connected — cancelling the search does not make the user
      // offline. Marking them offline here hid them from presence while they browsed.
      await prisma.user
        .update({ where: { id: userId }, data: { lastSeen: new Date() } })
        .catch(() => null);
      socket.emit('match_cancelled', {});
      broadcastWaiting(io);
    });

    socket.on('join_private_room', async ({ room_code }: { room_code: string }) => {
      if (!room_code) return;
      const code = String(room_code).trim().toLowerCase().slice(0, 32);
      if (!code) return;

      const user = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      if (!user || user.isBanned) {
        socket.emit('banned', {});
        return;
      }

      const activeSession = await prisma.session.findFirst({
        where: {
          OR: [{ userAId: userId }, { userBId: userId }],
          status: 'active',
        },
        select: { id: true },
      }).catch(() => null);

      if (activeSession) {
        socket.emit('already_in_call', { sessionId: activeSession.id });
        return;
      }

      // Ensure any lingering group room membership is closed before 1-on-1 matching.
      const lingeringGroup = await prisma.groupRoomParticipant.findMany({
        where: { userId, status: 'active' },
        select: { roomId: true },
      }).catch(() => []);
      for (const gp of lingeringGroup) {
        await leaveGroupRoom({ roomId: gp.roomId, userId }).catch(() => {});
      }

      const dailyLimit = getSettingIntSync('daily_free_minutes');
      if (!user.isPremium && dailyLimit > 0) {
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

    socket.on('leave_private_room', ({ room_code }: { room_code?: string }) => {
      if (room_code) {
        const code = String(room_code).trim().toLowerCase().slice(0, 32);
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
      if (socket.fallbackTimer) clearTimeout(socket.fallbackTimer);
      socket.isWaiting = false;
      socket.matchingUser = null;

      for (const [c, w] of privateRoomWaiters.entries()) {
        if (w.userId === userId || w.socket.id === socket.id) {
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

      prisma.user.update({
        where: { id: userId },
        data: { isOnline: false, lastSeen: new Date() },
      }).catch(console.error);

      broadcastWaiting(io);

      if (socket.currentGroupRoomId) {
        const groupRoomId = socket.currentGroupRoomId;
        const gTimer = setTimeout(async () => {
          groupDisconnectTimers.delete(userId);
          if (userSockets.has(userId)) return;
          try {
            const res = await leaveGroupRoom({ roomId: groupRoomId, userId });
            if (res.closed) {
              io.to(`group:${groupRoomId}`).emit('group_room_closed', {});
            } else if (res.snapshot) {
              io.to(`group:${groupRoomId}`).emit('group_room_updated', {
                room: res.snapshot.room,
                participants: res.snapshot.participants,
                newHostId: res.newHostId,
              });
            }
            io.emit('group_rooms_changed', {});
          } catch (err) {
            console.error('Group room disconnect cleanup error:', err);
          }
        }, GROUP_DISCONNECT_GRACE_MS);
        groupDisconnectTimers.set(userId, gTimer);
      }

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

          const updatedSess = await prisma.session.update({
            where: { id: sessionId },
            data: { status: 'ended', endedAt: new Date() },
          });

          io.to(`session:${sessionId}`).emit('partner_left', {});

          await bankSessionMinutes([sessionId]).catch(console.error);

          if (updatedSess.dailyRoomName) deleteRoom(updatedSess.dailyRoomName).catch(() => {});
        } catch (err) {
          console.error('Session end timer error:', err);
        }
      }, DISCONNECT_GRACE_MS);

      disconnectTimers.set(userId, timer);
    });
  });

  startStaleSessionSweeper(io);
  startDailyLimitSweeper(io);
  startAbandonedTestSweeper();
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
const DAILY_LIMIT_SWEEP_MS = 10_000;

function startDailyLimitSweeper(io: Server) {
  const timer = setInterval(async () => {
    try {
      const activeSessions = await prisma.session.findMany({
        where: { status: 'active', startedAt: { not: null } },
        select: {
          id: true,
          startedAt: true,
          dailyRoomName: true,
          userAId: true,
          userBId: true,
          userA: { select: { id: true, dailyMinutes: true, dailyResetAt: true, bonusMinutes: true, isPremium: true } },
          userB: { select: { id: true, dailyMinutes: true, dailyResetAt: true, bonusMinutes: true, isPremium: true } },
        },
      });

      const dailyLimit = getSettingIntSync('daily_free_minutes');
      const todayStr = tashkentToday();
      const toEnd: Array<{ id: string; dailyRoomName: string | null; userAId: string | null; userBId: string | null }> = [];

      for (const sess of activeSessions) {
        if (!sess.startedAt) continue;
        const elapsedMins = (Date.now() - sess.startedAt.getTime()) / 60000;

        const checkLimit = (u: any) => {
          if (!u) return false;
          if (u.isPremium || dailyLimit <= 0) return false;
          const resetStr = dateToString(u.dailyResetAt) || '';
          const usedToday = resetStr === todayStr ? (u.dailyMinutes || 0) : 0;
          const bonus = u.bonusMinutes || 0;
          const available = Math.max(0, dailyLimit - usedToday) + bonus;
          return elapsedMins >= available;
        };

        if (checkLimit(sess.userA) || checkLimit(sess.userB)) {
          toEnd.push({
            id: sess.id,
            dailyRoomName: sess.dailyRoomName,
            userAId: sess.userAId,
            userBId: sess.userBId,
          });
        }
      }

      if (toEnd.length > 0) {
        const endIds = toEnd.map((item) => item.id);
        await prisma.session.updateMany({
          where: { id: { in: endIds } },
          data: { status: 'ended', endedAt: new Date() },
        }).catch(() => {});

        for (const item of toEnd) {
          console.log(`[dailyLimitSweeper] Ending session ${item.id} due to ${dailyLimit}m daily limit reached`);

          // 1. Delete LiveKit room to cut off audio stream immediately
          if (item.dailyRoomName) {
            deleteRoom(item.dailyRoomName).catch(() => {});
          }

          // 2. Emit partner_left to room and individual sockets directly
          io.to(`session:${item.id}`).emit('partner_left', { reason: 'daily_limit' });
          if (item.userAId) {
            const sA = userSockets.get(item.userAId);
            if (sA) io.to(sA).emit('partner_left', { reason: 'daily_limit' });
          }
          if (item.userBId) {
            const sB = userSockets.get(item.userBId);
            if (sB) io.to(sB).emit('partner_left', { reason: 'daily_limit' });
          }
        }

        // 3. Batch bank minutes
        await bankSessionMinutes(endIds).catch(console.error);
      }

      // Also enforce daily limit for active Group Speaking Room participants
      if (dailyLimit > 0) {
        const activeGroupParts = await prisma.groupRoomParticipant.findMany({
          where: { status: 'active', billingStartedAt: { not: null } },
          select: {
            id: true,
            roomId: true,
            userId: true,
            billingStartedAt: true,
            room: { select: { livekitRoomName: true } },
            user: { select: { id: true, dailyMinutes: true, dailyResetAt: true, bonusMinutes: true, isPremium: true } },
          },
        });

        for (const gp of activeGroupParts) {
          if (!gp.billingStartedAt || !gp.user) continue;
          if (gp.user.isPremium) continue;
          const resetStr = dateToString(gp.user.dailyResetAt) || '';
          const usedToday = resetStr === todayStr ? (gp.user.dailyMinutes || 0) : 0;
          const bonus = gp.user.bonusMinutes || 0;
          const available = Math.max(0, dailyLimit - usedToday) + bonus;
          const elapsedMins = (Date.now() - gp.billingStartedAt.getTime()) / 60000;

          if (elapsedMins >= available) {
            const leaveRes = await leaveGroupRoom({ roomId: gp.roomId, userId: gp.userId }).catch(() => null);
            if (gp.room?.livekitRoomName) {
              removeRoomParticipant(gp.room.livekitRoomName, gp.userId).catch(() => {});
            }
            const sockId = userSockets.get(gp.userId);
            if (sockId) {
              io.to(sockId).emit('group_kicked', { roomId: gp.roomId, reason: 'daily_limit' });
              io.sockets.sockets.get(sockId)?.leave(`group:${gp.roomId}`);
            }
            if (leaveRes?.closed) {
              io.to(`group:${gp.roomId}`).emit('group_room_closed', {});
            } else if (leaveRes?.snapshot) {
              io.to(`group:${gp.roomId}`).emit('group_room_updated', {
                room: leaveRes.snapshot.room,
                participants: leaveRes.snapshot.participants,
                newHostId: leaveRes.newHostId,
              });
            }
            io.emit('group_rooms_changed', {});
          }
        }
      }
    } catch (err: any) {
      console.warn('[dailyLimitSweeper]', err?.message);
    }
  }, DAILY_LIMIT_SWEEP_MS);
  timer.unref();
}



/**
 * Releases the audio held by mock tests nobody ever finished or abandoned.
 *
 * `/finish` and `/abandon` both null the clips out, but a candidate who simply closes
 * the app calls neither, and the row keeps its recordings — bytea, in the main
 * database, up to 25MB per test — indefinitely. That is storage the product is not
 * using and voice data it has no reason to still hold.
 *
 * The test itself is marked abandoned at the same time, which also frees the
 * "one active test per user" index so the candidate can start a fresh one.
 */
const ABANDONED_TEST_SWEEP_MS = 60 * 60 * 1000;
const ABANDONED_TEST_AFTER_HOURS = 6;

function startAbandonedTestSweeper() {
  // Decommissioned: AI features and mock tests have been disabled
  return;
}

function startStaleSessionSweeper(io: Server) {
  const sweep = async () => {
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
        io.to(`session:${sess.id}`).emit('partner_left', {});
        if (sess.daily_room_name) deleteRoom(sess.daily_room_name).catch(() => {});
        await prisma.user.updateMany({
          where: { id: { in: [sess.user_a_id, sess.user_b_id].filter(Boolean) } },
          data: { isOnline: false },
        }).catch(() => {});
      }

      const cleanedRooms = await cleanupStaleGroupRooms().catch(() => []);
      if (cleanedRooms.length > 0) {
        for (const rId of cleanedRooms) {
          io.to(`group:${rId}`).emit('group_room_closed', {});
        }
        io.emit('group_rooms_changed', {});
      }
    } catch (err) {
      console.error('Stale session sweeper error:', err);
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
  const preA = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userAId) as CustomSocket;
  const preB = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userBId) as CustomSocket;

  if (!preA?.connected || !preB?.connected) {
    const stillHere = preA?.connected ? preA : (preB?.connected ? preB : null);
    if (stillHere && stillHere.userId) {
      const prevPref = stillHere.matchingUser?.partnerPref || 'any';
      stillHere.isWaiting = true;
      const freshUser = await prisma.user.findUnique({ where: { id: stillHere.userId } }).catch(() => null);
      if (freshUser) (freshUser as any).partnerPref = prevPref;
      stillHere.matchingUser = freshUser;
      stillHere.emit('match_waiting', {});
      runMatching(io);
    }
    return;
  }

  // Ensure neither user already has an active call before pairing (concurrency guard)
  const activeCount = await prisma.session.count({
    where: {
      OR: [
        { userAId, status: 'active' },
        { userBId: userAId, status: 'active' },
        { userAId: userBId, status: 'active' },
        { userBId, status: 'active' },
      ],
    },
  }).catch(() => 0);

  if (activeCount > 0) {
    return handlePairError(io, userAId, userBId, new Error('User already in active session'));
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
    const socketA = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userAId) as CustomSocket;
    const socketB = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userBId) as CustomSocket;

    if (socketA) {
      if (socketA.fallbackTimer) clearTimeout(socketA.fallbackTimer);
      socketA.currentSessionId = session.id;
      socketA.join(`session:${session.id}`);
      socketA.emit('match_found', {
        status: 'matched',
        session_id: session.id,
        livekit_url: lk.wsUrl,
        livekit_token: lk.tokenA,
      });
    }
    if (socketB) {
      if (socketB.fallbackTimer) clearTimeout(socketB.fallbackTimer);
      socketB.currentSessionId = session.id;
      socketB.join(`session:${session.id}`);
      socketB.emit('match_found', {
        status: 'matched',
        session_id: session.id,
        livekit_url: lk.wsUrl,
        livekit_token: lk.tokenB,
      });
    }
    console.log(`Paired: ${userAId} <-> ${userBId}, session: ${session.id}`);
  } catch (err) {
    console.error('pairUsers emit error:', err);
  }
}

async function restoreWaitingSocket(socket: CustomSocket | undefined, uid: string) {
  if (!socket?.connected) return;
  const prevMeta = {
    partnerPref: socket.matchingUser?.partnerPref,
    recentPartnerIds: socket.matchingUser?.recentPartnerIds,
    waitingSince: socket.matchingUser?.waitingSince,
  };
  socket.isWaiting = true;
  const freshUser = await prisma.user.findUnique({ where: { id: uid } }).catch(() => null);
  socket.matchingUser = freshUser ? { ...freshUser, ...prevMeta } : null;
  socket.emit('match_waiting', {});
}

async function handlePairError(io: Server, userAId: string, userBId: string, err: any) {
  console.error('pairUsers error:', err);
  const socketA = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userAId) as CustomSocket;
  const socketB = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userBId) as CustomSocket;
  await Promise.all([
    restoreWaitingSocket(socketA, userAId),
    restoreWaitingSocket(socketB, userBId),
  ]);
}
