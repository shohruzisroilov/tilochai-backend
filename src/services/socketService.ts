import { Server, Socket } from 'socket.io';
import { randomUUID } from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../db/prisma.js';
import { createLiveKitTokens, deleteRoom } from './livekitService.js';
import { resetPingFatigue, triggerMatchPingNotification } from './notificationService.js';
import { getSettingInt } from './settingsService.js';
import appConfig from '../config/env.js';
import { Server as HttpServer } from 'http';
import { findAllPairs } from './matchingService.js';
import { isOriginAllowed } from '../config/cors.js';
import { countedMinutes } from './sessionDuration.js';

const MAX_MESSAGE_LENGTH = 4000;
const userSockets = new Map<string, string>();
const disconnectTimers = new Map<string, NodeJS.Timeout>();
const DISCONNECT_GRACE_MS = 30_000;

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
}

export function getDailyResetDateString(dateVal: any): string | null {
  if (!dateVal) return null;
  if (dateVal instanceof Date) return dateVal.toISOString().slice(0, 10);
  return String(dateVal).slice(0, 10);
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
  });

  _io = io;

  if (process.env.REDIS_URL) {
    Promise.all([
      // @ts-ignore
      import('@socket.io/redis-adapter'),
      // @ts-ignore
      import('redis'),
    ]).then(([{ createAdapter }, { createClient }]: any[]) => {
      const pubClient = createClient({ url: process.env.REDIS_URL });
      const subClient = pubClient.duplicate();
      Promise.all([pubClient.connect(), subClient.connect()]).then(() => {
        io.adapter(createAdapter(pubClient, subClient));
        console.log('Socket.io Redis adapter attached');
      }).catch((err: any) => console.warn('Redis connect error:', err?.message));
    }).catch(() => console.log('[socket] Single instance mode'));
  }

  io.use((socket: CustomSocket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));
    try {
      const decoded = jwt.verify(token, appConfig.jwtSecret) as { userId: string };
      socket.userId = decoded.userId;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket: CustomSocket) => {
    const userId = socket.userId;
    if (!userId) return;

    if (disconnectTimers.has(userId)) {
      clearTimeout(disconnectTimers.get(userId)!);
      disconnectTimers.delete(userId);
      console.log(`User reconnected within grace period: userId=${userId}`);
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
      const lk = await createLiveKitTokens(session_id, userId, partnerId);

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

      if (user.isPremium && user.premiumUntil && user.premiumUntil < new Date()) {
        await prisma.user.update({
          where: { id: userId },
          data: { isPremium: false, premiumUntil: null },
        }).catch(console.error);
        user.isPremium = false;
      }

      const dailyLimit = await getSettingInt('daily_free_minutes', { min: 0 });
      if (dailyLimit > 0 && !user.isPremium) {
        const todayStr = new Date().toISOString().slice(0, 10);
        const resetStr = getDailyResetDateString(user.dailyResetAt);
        const usedMinutes = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
        if (usedMinutes >= dailyLimit) {
          socket.emit('limit_reached', { usedMinutes, dailyLimit });
          return;
        }
      }

      const blocks = await prisma.block.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      }).catch(() => []);
      const blockedIds = blocks.map((b: any) => (b.blockerId === userId ? b.blockedId : b.blockerId));
      socket.blockedSet = new Set(blockedIds);

      const rawPref = payload?.partnerPref;
      const partnerPref = (user.gender === 'female' && rawPref === 'female') ? 'female' : 'any';

      socket.isWaiting = true;
      socket.matchingUser = { ...user, partnerPref };

      if (socket.fallbackTimer) clearTimeout(socket.fallbackTimer);
      socket.fallbackTimer = setTimeout(() => {
        if (socket.isWaiting) {
          socket.emit('match_no_partner_yet', {});
          if (socket.userId && socket.matchingUser) {
            triggerMatchPingNotification(socket.userId, socket.matchingUser).catch(console.error);
          }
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

    socket.on('disconnect', () => {
      if (socket.fallbackTimer) clearTimeout(socket.fallbackTimer);
      userSockets.delete(userId);
      socket.isWaiting = false;
      socket.matchingUser = null;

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

        try {
          const sess = await prisma.session.findUnique({ where: { id: sessionId } });
          if (!sess || sess.status !== 'active') return;

          const updatedSess = await prisma.session.update({
            where: { id: sessionId },
            data: { status: 'ended', endedAt: new Date() },
          });

          io.to(`session:${sessionId}`).emit('partner_left', {});

          if (!updatedSess.minutesCounted && updatedSess.startedAt && updatedSess.endedAt) {
            const durSec = Math.floor((updatedSess.endedAt.getTime() - updatedSess.startedAt.getTime()) / 1000);
            const minutesToAdd = countedMinutes(durSec);
            if (minutesToAdd > 0) {
              const partnerIds = [updatedSess.userAId, updatedSess.userBId].filter((id): id is string => Boolean(id));

              await prisma.$executeRaw`
                UPDATE users SET
                  daily_minutes = CASE
                    WHEN daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN ${minutesToAdd}
                    ELSE daily_minutes + ${minutesToAdd}
                  END,
                  daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
                WHERE id = ANY(${partnerIds}::uuid[])
              `.catch(console.error);
            }
            await prisma.session.update({
              where: { id: sessionId },
              data: { minutesCounted: true },
            }).catch(() => {});
          }

          if (updatedSess.dailyRoomName) deleteRoom(updatedSess.dailyRoomName).catch(() => {});
        } catch (err) {
          console.error('Session end timer error:', err);
        }
      }, DISCONNECT_GRACE_MS);

      disconnectTimers.set(userId, timer);
    });
  });

  startStaleSessionSweeper(io);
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
      for (const sess of staleSessions) {
        io.to(`session:${sess.id}`).emit('partner_left', {});
        if (sess.daily_room_name) deleteRoom(sess.daily_room_name).catch(() => {});
        await prisma.user.updateMany({
          where: { id: { in: [sess.user_a_id, sess.user_b_id].filter(Boolean) } },
          data: { isOnline: false },
        }).catch(() => {});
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
      socketA.emit('match_found', {
        status: 'matched',
        session_id: session.id,
        livekit_url: lk.wsUrl,
        livekit_token: lk.tokenA,
      });
    }
    if (socketB) {
      if (socketB.fallbackTimer) clearTimeout(socketB.fallbackTimer);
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

async function handlePairError(io: Server, userAId: string, userBId: string, err: any) {
  console.error('pairUsers error:', err);
  const socketA = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userAId) as CustomSocket;
  const socketB = [...io.sockets.sockets.values()].find((s) => (s as CustomSocket).userId === userBId) as CustomSocket;
  if (socketA?.connected) {
    socketA.isWaiting = true;
    socketA.matchingUser = await prisma.user.findUnique({ where: { id: userAId } }).catch(() => null);
    socketA.emit('match_waiting', {});
  }
  if (socketB?.connected) {
    socketB.isWaiting = true;
    socketB.matchingUser = await prisma.user.findUnique({ where: { id: userBId } }).catch(() => null);
    socketB.emit('match_waiting', {});
  }
}
