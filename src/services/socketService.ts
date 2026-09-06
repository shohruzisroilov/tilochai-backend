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
import { bankSessionMinutes } from './sessionAccounting.js';
import { isUserBanned } from './banCache.js';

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
      socket.isWaiting = false;
      socket.matchingUser = null;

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
const DAILY_LIMIT_SWEEP_MS = 60_000;

function startDailyLimitSweeper(io: Server) {
  const sweep = async () => {
    try {
      const dailyLimit = await getSettingInt('daily_free_minutes', { min: 0 });
      // 0 means the product is running without a free cap today.
      if (dailyLimit <= 0) return;

      const overrun = await prisma.$queryRaw<
        Array<{ id: string; user_a_id: string | null; user_b_id: string | null; daily_room_name: string | null }>
      >`
        UPDATE sessions s
           SET status = 'ended', ended_at = now()
         WHERE s.status = 'active'
           AND EXISTS (
             SELECT 1 FROM users u
              WHERE u.id IN (s.user_a_id, s.user_b_id)
                AND u.is_premium = false
                -- Minutes already banked today, plus the minutes this call has run.
                AND (
                  CASE
                    WHEN u.daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
                      THEN COALESCE(u.daily_minutes, 0)
                    ELSE 0
                  END
                  + FLOOR(EXTRACT(EPOCH FROM (now() - s.started_at)) / 60)
                ) >= ${dailyLimit}
           )
        RETURNING s.id, s.user_a_id, s.user_b_id, s.daily_room_name
      `;

      // Bill before announcing: the client navigates away on `partner_left` and its
      // POST /session/:id/end then finds the session already ended and does nothing.
      await bankSessionMinutes(overrun.map((x) => x.id)).catch(console.error);

      for (const sess of overrun) {
        io.to(`session:${sess.id}`).emit('limit_reached', { dailyLimit });
        io.to(`session:${sess.id}`).emit('partner_left', { reason: 'daily_limit' });
        if (sess.daily_room_name) deleteRoom(sess.daily_room_name).catch(() => {});
      }

      if (overrun.length) {
        console.log(`[dailyLimit] ended ${overrun.length} session(s) over the free allowance`);
      }
    } catch (err) {
      console.error('Daily limit sweeper error:', err);
    }
  };

  const interval = setInterval(sweep, DAILY_LIMIT_SWEEP_MS);
  interval.unref();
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
  const sweep = async () => {
    for (const [tests, answers, fk] of [
      ['ielts_tests', 'ielts_answers', 'test_id'],
      ['cefr_tests', 'cefr_answers', 'test_id'],
    ] as const) {
      try {
        // Table names come from this literal list, never from a request.
        const stale = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
          `UPDATE ${tests}
              SET status = 'abandoned', finished_at = now()
            WHERE status = 'active'
              AND started_at < now() - interval '${ABANDONED_TEST_AFTER_HOURS} hours'
          RETURNING id`
        );
        if (!stale.length) continue;

        await prisma.$executeRawUnsafe(
          `UPDATE ${answers} SET audio = NULL WHERE ${fk} = ANY($1::uuid[]) AND audio IS NOT NULL`,
          stale.map((t) => t.id)
        );

        console.log(`[mockSweeper] released audio for ${stale.length} abandoned ${tests}`);
      } catch (err: any) {
        console.error(`[mockSweeper] ${tests} error:`, err?.message);
      }
    }
  };

  const interval = setInterval(sweep, ABANDONED_TEST_SWEEP_MS);
  interval.unref();
  // Also once shortly after boot, so a restart clears whatever built up while down.
  setTimeout(() => void sweep(), 60_000).unref();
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
