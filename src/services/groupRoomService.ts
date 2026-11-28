import crypto from 'crypto';
import { prisma } from '../db/prisma.js';
import {
  deleteRoom,
  generateGroupRoomToken,
  muteRoomParticipantAudio,
  removeRoomParticipant,
} from './livekitService.js';
import { bankGroupParticipantMinutes } from './sessionAccounting.js';
import { getSettingIntSync } from './settingsService.js';
import { getBotUsername } from './notificationService.js';
import { dateToString, tashkentToday } from '../utils/timezone.js';

export const VALID_LEVEL_BANDS = ['all', 'beginner', 'intermediate', 'advanced'] as const;
export type LevelBand = (typeof VALID_LEVEL_BANDS)[number];

export const MIN_GROUP_SIZE = 3;
export const MAX_GROUP_SIZE = 6;
export const DEFAULT_GROUP_SIZE = 5;

const SOLO_ROOM_STALE_MINUTES = 20;
const ACTIVE_ROOM_STALE_HOURS = 3;

export function isLevelBand(value: unknown): value is LevelBand {
  return typeof value === 'string' && (VALID_LEVEL_BANDS as readonly string[]).includes(value);
}

export function normalizeLevelBand(value: unknown): LevelBand {
  return isLevelBand(value) ? value : 'all';
}

export function normalizeRoomTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 80);
  return cleaned.length >= 2 ? cleaned : null;
}

export function normalizeMaxParticipants(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return DEFAULT_GROUP_SIZE;
  return Math.min(MAX_GROUP_SIZE, Math.max(MIN_GROUP_SIZE, Math.round(n)));
}

export function generateRoomCode(): string {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

export function getUserAvailableMinutes(user: {
  isPremium?: boolean | null;
  premiumUntil?: Date | string | null;
  dailyMinutes?: number | null;
  dailyResetAt?: Date | string | null;
  bonusMinutes?: number | null;
}): { isUnlimited: boolean; availableMinutes: number; dailyLimit: number } {
  const now = new Date();
  const until = user.premiumUntil ? new Date(user.premiumUntil) : null;
  const isPremium = Boolean(user.isPremium) && (!until || until > now);
  const dailyLimit = getSettingIntSync('daily_free_minutes');
  if (isPremium || dailyLimit <= 0) {
    return { isUnlimited: true, availableMinutes: Infinity, dailyLimit };
  }
  const todayStr = tashkentToday();
  const resetStr = dateToString(user.dailyResetAt) || '';
  const usedToday = resetStr === todayStr ? (user.dailyMinutes || 0) : 0;
  const bonus = user.bonusMinutes || 0;
  const availableMinutes = Math.max(0, dailyLimit - usedToday) + bonus;
  return { isUnlimited: false, availableMinutes, dailyLimit };
}

export function canUserJoinRoom(params: {
  userGender?: string | null;
  roomWomenOnly: boolean;
  isKicked: boolean;
  hasBlockConflict: boolean;
  activeCount: number;
  maxParticipants: number;
  alreadyInRoom: boolean;
}): { ok: true } | { ok: false; code: string; status: number; message: string } {
  if (params.roomWomenOnly && params.userGender !== 'female') {
    return {
      ok: false,
      code: 'WOMEN_ONLY',
      status: 403,
      message: 'This room is for girls only.',
    };
  }
  if (params.isKicked) {
    return {
      ok: false,
      code: 'KICKED',
      status: 403,
      message: 'You were removed from this room by the host.',
    };
  }
  if (params.hasBlockConflict) {
    return {
      ok: false,
      code: 'BLOCKED_CONFLICT',
      status: 403,
      message: 'Cannot join a room with a blocked participant.',
    };
  }
  if (!params.alreadyInRoom && params.activeCount >= params.maxParticipants) {
    return {
      ok: false,
      code: 'ROOM_FULL',
      status: 409,
      message: 'This room is currently full.',
    };
  }
  return { ok: true };
}

export function getNextClubSchedule(now = new Date()): {
  primeHour: number;
  isLiveWindow: boolean;
  minutesUntilNext: number;
  timeLabel: string;
} {
  const primeHour = Math.min(23, Math.max(0, getSettingIntSync('prime_time_hour') || 20));
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tashkent',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.format(now).split(':');
  const h = parseInt(parts[0] || '0', 10);
  const m = parseInt(parts[1] || '0', 10);
  const nowMinutes = h * 60 + m;
  const startMinutes = primeHour * 60;
  const endMinutes = startMinutes + 60;

  const isLiveWindow = nowMinutes >= startMinutes && nowMinutes < endMinutes;
  let minutesUntilNext = 0;
  if (!isLiveWindow) {
    minutesUntilNext =
      nowMinutes < startMinutes ? startMinutes - nowMinutes : 24 * 60 - nowMinutes + startMinutes;
  }

  return {
    primeHour,
    isLiveWindow,
    minutesUntilNext,
    timeLabel: `${String(primeHour).padStart(2, '0')}:00`,
  };
}

function formatParticipant(p: any) {
  return {
    id: p.id,
    userId: p.userId,
    role: p.role,
    isMutedByHost: Boolean(p.isMutedByHost),
    joinedAt: p.joinedAt,
    billingStartedAt: p.billingStartedAt,
    displayName: p.user?.displayName || p.user?.username || 'Speaker',
    username: p.user?.username || null,
    avatarUrl: p.user?.avatarUrl || null,
    level: p.user?.level || 1,
    gender: p.user?.gender || null,
    isPremium: Boolean(p.user?.isPremium),
  };
}

function formatMessage(m: any, viewerId?: string) {
  return {
    id: m.id,
    sender_id: m.senderId,
    senderId: m.senderId,
    senderName: m.sender?.displayName || m.sender?.username || 'Speaker',
    senderAvatarUrl: m.sender?.avatarUrl || null,
    content: m.content,
    sent_at: m.sentAt,
    sentAt: m.sentAt,
    is_own: viewerId ? m.senderId === viewerId : false,
  };
}

export async function buildRoomShareLink(code: string): Promise<string | null> {
  const username = await getBotUsername();
  if (!username || !code) return null;
  return `https://t.me/${username}?startapp=group_${encodeURIComponent(code)}`;
}

async function getRoomSnapshot(roomId: string, viewerId?: string) {
  const room = await prisma.groupRoom.findUnique({
    where: { id: roomId },
    include: {
      host: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true, isPremium: true },
      },
      participants: {
        where: { status: 'active' },
        orderBy: { joinedAt: 'asc' },
        include: {
          user: {
            select: {
              id: true,
              displayName: true,
              username: true,
              avatarUrl: true,
              level: true,
              gender: true,
              isPremium: true,
            },
          },
        },
      },
    },
  });
  if (!room) return null;

  const messages = await prisma.groupRoomMessage.findMany({
    where: { roomId },
    orderBy: { sentAt: 'asc' },
    take: 60,
    include: {
      sender: { select: { id: true, displayName: true, username: true, avatarUrl: true } },
    },
  });

  const shareLink = await buildRoomShareLink(room.code);

  return {
    room: {
      id: room.id,
      code: room.code,
      title: room.title,
      topicId: room.topicId,
      levelBand: room.levelBand,
      maxParticipants: room.maxParticipants,
      womenOnly: room.womenOnly,
      hostId: room.hostId,
      livekitRoomName: room.livekitRoomName,
      currentPart: room.currentPart,
      currentTopicId: room.currentTopicId,
      currentQuestionIndex: room.currentQuestionIndex,
      status: room.status,
      activeStartedAt: room.activeStartedAt,
      startedAt: room.startedAt,
      endedAt: room.endedAt,
      shareLink,
      participantCount: room.participants.length,
    },
    participants: room.participants.map(formatParticipant),
    messages: messages.map((m) => formatMessage(m, viewerId)),
  };
}

export async function listActiveGroupRooms(viewerGender?: string | null, levelBand?: string) {
  const where: any = { status: 'active' };
  if (viewerGender !== 'female') {
    where.womenOnly = false;
  }
  if (levelBand && levelBand !== 'all' && isLevelBand(levelBand)) {
    where.levelBand = levelBand;
  }

  const rooms = await prisma.groupRoom.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 30,
    include: {
      host: {
        select: { id: true, displayName: true, username: true, avatarUrl: true, level: true, isPremium: true },
      },
      participants: {
        where: { status: 'active' },
        orderBy: { joinedAt: 'asc' },
        include: {
          user: {
            select: { id: true, displayName: true, username: true, avatarUrl: true, level: true, isPremium: true },
          },
        },
      },
    },
  });

  // Put rooms with available seats and >=2 participants first so newcomers land in lively rooms.
  const formatted = rooms
    .filter((r) => r.participants.length > 0)
    .map((r) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      topicId: r.topicId,
      levelBand: r.levelBand,
      maxParticipants: r.maxParticipants,
      womenOnly: r.womenOnly,
      hostId: r.hostId,
      status: r.status,
      activeStartedAt: r.activeStartedAt,
      startedAt: r.startedAt,
      participantCount: r.participants.length,
      host: r.host
        ? {
            id: r.host.id,
            displayName: r.host.displayName || r.host.username || 'Host',
            avatarUrl: r.host.avatarUrl,
            level: r.host.level,
            isPremium: Boolean(r.host.isPremium),
          }
        : null,
      participants: r.participants.map((p) => ({
        userId: p.userId,
        displayName: p.user?.displayName || p.user?.username || 'Speaker',
        avatarUrl: p.user?.avatarUrl || null,
        level: p.user?.level || 1,
        isPremium: Boolean(p.user?.isPremium),
      })),
    }))
    .sort((a, b) => {
      const aFull = a.participantCount >= a.maxParticipants ? 1 : 0;
      const bFull = b.participantCount >= b.maxParticipants ? 1 : 0;
      if (aFull !== bFull) return aFull - bFull;
      return b.participantCount - a.participantCount;
    });

  return formatted;
}

async function leaveOtherActiveGroupRooms(userId: string) {
  const existing = await prisma.groupRoomParticipant.findMany({
    where: { userId, status: 'active' },
    select: { roomId: true },
  });
  for (const row of existing) {
    await leaveGroupRoom({ roomId: row.roomId, userId });
  }
}

async function ensureNotInActive1v1(userId: string) {
  const activeSession = await prisma.session.findFirst({
    where: { OR: [{ userAId: userId }, { userBId: userId }], status: 'active' },
    select: { id: true },
  });
  if (activeSession) {
    const err: any = new Error('You already have an active 1-on-1 call.');
    err.status = 409;
    err.code = 'ALREADY_IN_1V1';
    throw err;
  }
}

export async function createGroupRoom({
  hostId,
  title,
  topicId,
  levelBand,
  maxParticipants,
  womenOnly,
  currentPart,
  currentTopicId,
}: {
  hostId: string;
  title: string;
  topicId?: string;
  levelBand?: string;
  maxParticipants?: number;
  womenOnly?: boolean;
  currentPart?: number;
  currentTopicId?: string | null;
}) {
  const cleanTitle = normalizeRoomTitle(title);
  if (!cleanTitle) {
    const err: any = new Error('Room title must be at least 2 characters.');
    err.status = 400;
    throw err;
  }

  const user = await prisma.user.findUnique({ where: { id: hostId } });
  if (!user || user.isBanned) {
    const err: any = new Error('Account unavailable.');
    err.status = 403;
    throw err;
  }

  const quota = getUserAvailableMinutes(user);
  if (!quota.isUnlimited && quota.availableMinutes <= 0) {
    const err: any = new Error('Daily free minutes limit reached.');
    err.status = 403;
    err.code = 'DAILY_LIMIT_REACHED';
    throw err;
  }

  await ensureNotInActive1v1(hostId);

  const safeWomenOnly = Boolean(womenOnly) && user.gender === 'female';
  const safeMax = normalizeMaxParticipants(maxParticipants);
  const safeBand = normalizeLevelBand(levelBand);
  const safeTopicId = (topicId || 'free_talk').slice(0, 50);

  // One active room per user: cleanly leave any previous room before opening a new one.
  await leaveOtherActiveGroupRooms(hostId);

  const roomId = crypto.randomUUID();
  const code = generateRoomCode();
  const livekitRoomName = `tiloch-group-${roomId}`;

  await prisma.$transaction(async (tx) => {
    await tx.groupRoom.create({
      data: {
        id: roomId,
        code,
        title: cleanTitle,
        topicId: safeTopicId,
        levelBand: safeBand,
        maxParticipants: safeMax,
        womenOnly: safeWomenOnly,
        hostId,
        livekitRoomName,
        currentPart: currentPart && [1, 2, 3].includes(currentPart) ? currentPart : 1,
        currentTopicId: currentTopicId || null,
        currentQuestionIndex: 0,
        status: 'active',
      },
    });

    await tx.groupRoomParticipant.create({
      data: {
        roomId,
        userId: hostId,
        role: 'host',
        status: 'active',
        billingStartedAt: null, // Starts counting only when a 2nd participant joins
      },
    });
  });

  const lk = await generateGroupRoomToken(
    livekitRoomName,
    hostId,
    user.displayName || user.username || undefined
  );

  const snapshot = await getRoomSnapshot(roomId, hostId);

  return {
    ...snapshot,
    livekitUrl: lk.wsUrl,
    livekitToken: lk.token,
  };
}

export async function joinGroupRoom({
  roomId,
  code,
  userId,
}: {
  roomId?: string;
  code?: string;
  userId: string;
}) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.isBanned) {
    const err: any = new Error('Account unavailable.');
    err.status = 403;
    throw err;
  }

  const quota = getUserAvailableMinutes(user);
  if (!quota.isUnlimited && quota.availableMinutes <= 0) {
    const err: any = new Error('Daily free minutes limit reached.');
    err.status = 403;
    err.code = 'DAILY_LIMIT_REACHED';
    throw err;
  }

  await ensureNotInActive1v1(userId);

  const room = await prisma.groupRoom.findFirst({
    where: roomId ? { id: roomId } : { code: String(code || '').toUpperCase() },
    include: {
      participants: {
        where: { status: { in: ['active', 'kicked'] } },
      },
    },
  });

  if (!room || room.status !== 'active') {
    const err: any = new Error('Room not found or has ended.');
    err.status = 404;
    err.code = 'ROOM_NOT_FOUND';
    throw err;
  }

  const activeParticipants = room.participants.filter((p) => p.status === 'active');
  const alreadyInRoom = activeParticipants.some((p) => p.userId === userId);
  const isKicked = room.participants.some((p) => p.userId === userId && p.status === 'kicked');

  const otherActiveIds = activeParticipants.map((p) => p.userId).filter((id) => id !== userId);
  let hasBlockConflict = false;
  if (otherActiveIds.length > 0) {
    const blockRow = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: { in: otherActiveIds } },
          { blockerId: { in: otherActiveIds }, blockedId: userId },
        ],
      },
      select: { id: true },
    });
    hasBlockConflict = Boolean(blockRow);
  }

  const check = canUserJoinRoom({
    userGender: user.gender,
    roomWomenOnly: room.womenOnly,
    isKicked,
    hasBlockConflict,
    activeCount: activeParticipants.length,
    maxParticipants: room.maxParticipants,
    alreadyInRoom,
  });

  if (!check.ok) {
    const err: any = new Error(check.message);
    err.status = check.status;
    err.code = check.code;
    throw err;
  }

  if (!alreadyInRoom) {
    // Leave any other active group room before entering this one.
    await leaveOtherActiveGroupRooms(userId);

    const now = new Date();
    const otherActiveAfterCleanup = await prisma.groupRoomParticipant.count({
      where: { roomId: room.id, status: 'active' },
    });
    const willHaveTwoOrMore = otherActiveAfterCleanup >= 1;

    await prisma.$transaction(async (tx) => {
      await tx.groupRoomParticipant.create({
        data: {
          roomId: room.id,
          userId,
          role: 'speaker',
          status: 'active',
          billingStartedAt: willHaveTwoOrMore ? now : null,
        },
      });

      if (willHaveTwoOrMore) {
        // Start billing for anyone who was waiting alone in the room.
        await tx.groupRoomParticipant.updateMany({
          where: { roomId: room.id, status: 'active', billingStartedAt: null },
          data: { billingStartedAt: now },
        });

        if (!room.activeStartedAt) {
          await tx.groupRoom.update({
            where: { id: room.id },
            data: { activeStartedAt: now },
          });
        }
      }
    });
  }

  const lk = await generateGroupRoomToken(
    room.livekitRoomName,
    userId,
    user.displayName || user.username || undefined
  );

  const snapshot = await getRoomSnapshot(room.id, userId);

  return {
    ...snapshot,
    livekitUrl: lk.wsUrl,
    livekitToken: lk.token,
  };
}

export async function getGroupRoomDetails(roomId: string, viewerId: string) {
  const room = await prisma.groupRoom.findUnique({ where: { id: roomId } });
  if (!room || room.status !== 'active') return null;

  const isMember = await prisma.groupRoomParticipant.findFirst({
    where: { roomId, userId: viewerId, status: 'active' },
    select: { id: true },
  });
  if (!isMember) return null;

  return getRoomSnapshot(roomId, viewerId);
}

export async function leaveGroupRoom({
  roomId,
  userId,
  reason = 'left',
}: {
  roomId: string;
  userId: string;
  reason?: 'left' | 'kicked';
}) {
  const now = new Date();
  const activeRows = await prisma.groupRoomParticipant.findMany({
    where: { roomId, userId, status: 'active' },
    select: { id: true, role: true },
  });

  if (!activeRows.length) {
    return { closed: false, newHostId: null as string | null, snapshot: null };
  }

  const participantIds = activeRows.map((r) => r.id);
  const wasHost = activeRows.some((r) => r.role === 'host');

  await prisma.groupRoomParticipant.updateMany({
    where: { id: { in: participantIds } },
    data: { status: reason, leftAt: now },
  });

  await bankGroupParticipantMinutes(participantIds).catch((err: any) =>
    console.error('[groupRoom] bank minutes failed:', err?.message)
  );

  const remaining = await prisma.groupRoomParticipant.findMany({
    where: { roomId, status: 'active' },
    orderBy: { joinedAt: 'asc' },
  });

  if (remaining.length === 0) {
    const ended = await prisma.groupRoom
      .update({
        where: { id: roomId },
        data: { status: 'ended', endedAt: now },
      })
      .catch(() => null);

    if (ended?.livekitRoomName) {
      deleteRoom(ended.livekitRoomName).catch(() => {});
    }
    return { closed: true, newHostId: null as string | null, snapshot: null };
  }

  let newHostId: string | null = null;
  if (wasHost) {
    const nextHost = remaining[0];
    newHostId = nextHost.userId;
    await prisma.$transaction([
      prisma.groupRoomParticipant.update({
        where: { id: nextHost.id },
        data: { role: 'host' },
      }),
      prisma.groupRoom.update({
        where: { id: roomId },
        data: { hostId: nextHost.userId },
      }),
    ]);
  }

  const snapshot = await getRoomSnapshot(roomId);
  return { closed: false, newHostId, snapshot };
}

export async function muteParticipantInGroupRoom({
  roomId,
  actorId,
  targetUserId,
  muted,
}: {
  roomId: string;
  actorId: string;
  targetUserId: string;
  muted: boolean;
}) {
  const room = await prisma.groupRoom.findUnique({ where: { id: roomId } });
  if (!room || room.status !== 'active') {
    const err: any = new Error('Room not found.');
    err.status = 404;
    throw err;
  }
  if (room.hostId !== actorId) {
    const err: any = new Error('Only the room host can mute participants.');
    err.status = 403;
    throw err;
  }
  if (targetUserId === actorId) {
    const err: any = new Error('Use your mic button to mute yourself.');
    err.status = 400;
    throw err;
  }

  await prisma.groupRoomParticipant.updateMany({
    where: { roomId, userId: targetUserId, status: 'active' },
    data: { isMutedByHost: muted },
  });

  if (muted) {
    await muteRoomParticipantAudio(room.livekitRoomName, targetUserId, true);
  }

  return getRoomSnapshot(roomId);
}

export async function kickParticipantFromGroupRoom({
  roomId,
  actorId,
  targetUserId,
}: {
  roomId: string;
  actorId: string;
  targetUserId: string;
}) {
  const room = await prisma.groupRoom.findUnique({ where: { id: roomId } });
  if (!room || room.status !== 'active') {
    const err: any = new Error('Room not found.');
    err.status = 404;
    throw err;
  }
  if (room.hostId !== actorId) {
    const err: any = new Error('Only the room host can remove participants.');
    err.status = 403;
    throw err;
  }
  if (targetUserId === actorId) {
    const err: any = new Error('Host cannot kick themselves.');
    err.status = 400;
    throw err;
  }

  const res = await leaveGroupRoom({ roomId, userId: targetUserId, reason: 'kicked' });
  await removeRoomParticipant(room.livekitRoomName, targetUserId);
  return res;
}

export async function updateGroupRoomTopic({
  roomId,
  userId,
  part,
  topicId,
  questionIndex,
}: {
  roomId: string;
  userId: string;
  part: number;
  topicId: string | null;
  questionIndex: number;
}) {
  const member = await prisma.groupRoomParticipant.findFirst({
    where: { roomId, userId, status: 'active' },
    select: { id: true },
  });
  if (!member) return null;

  return prisma.groupRoom.update({
    where: { id: roomId },
    data: {
      currentPart: [1, 2, 3].includes(part) ? part : 1,
      currentTopicId: topicId ? String(topicId).slice(0, 64) : null,
      currentQuestionIndex: Math.max(0, Math.floor(questionIndex || 0)),
    },
  });
}

export async function cleanupStaleGroupRooms(): Promise<string[]> {
  const now = new Date();
  const soloCutoff = new Date(now.getTime() - SOLO_ROOM_STALE_MINUTES * 60 * 1000);
  const activeCutoff = new Date(now.getTime() - ACTIVE_ROOM_STALE_HOURS * 60 * 60 * 1000);

  const staleRooms = await prisma.groupRoom.findMany({
    where: {
      status: 'active',
      OR: [
        { createdAt: { lt: activeCutoff } },
        { activeStartedAt: null, createdAt: { lt: soloCutoff } },
      ],
    },
    include: {
      participants: { where: { status: 'active' }, select: { id: true, userId: true } },
    },
  });

  if (!staleRooms.length) return [];

  const endedIds: string[] = [];
  const allPartIds: string[] = [];

  for (const r of staleRooms) {
    endedIds.push(r.id);
    for (const p of r.participants) {
      allPartIds.push(p.id);
    }
    deleteRoom(r.livekitRoomName).catch(() => {});
  }

  await prisma.$transaction([
    prisma.groupRoomParticipant.updateMany({
      where: { id: { in: allPartIds } },
      data: { status: 'left', leftAt: now },
    }),
    prisma.groupRoom.updateMany({
      where: { id: { in: endedIds } },
      data: { status: 'ended', endedAt: now },
    }),
  ]);

  if (allPartIds.length) {
    await bankGroupParticipantMinutes(allPartIds).catch(() => {});
  }

  return endedIds;
}
