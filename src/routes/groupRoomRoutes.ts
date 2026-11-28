import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { validateBody, validateParams, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import { prisma } from '../db/prisma.js';
import { getIO, userSockets } from '../services/socketService.js';
import { submitCredibleReport } from '../services/reportService.js';
import {
  createGroupRoom,
  getGroupRoomDetails,
  getNextClubSchedule,
  joinGroupRoom,
  kickParticipantFromGroupRoom,
  leaveGroupRoom,
  listActiveGroupRooms,
  muteParticipantInGroupRoom,
} from '../services/groupRoomService.js';
import { removeRoomParticipant } from '../services/livekitService.js';

const router = Router();
router.use(authenticate);

const idParamSchema = z.object({ id: z.string().uuid() });
const codeParamSchema = z.object({ code: z.string().min(4).max(16) });

const createSchema = z.object({
  title: z.string().min(2).max(80),
  topicId: z.string().max(50).optional(),
  levelBand: z.enum(['all', 'beginner', 'intermediate', 'advanced']).optional(),
  maxParticipants: z.number().int().min(3).max(6).optional(),
  womenOnly: z.boolean().optional(),
  currentPart: z.number().int().min(1).max(3).optional(),
  currentTopicId: z.string().max(64).nullable().optional(),
});

const muteSchema = z.object({
  userId: z.string().uuid(),
  muted: z.boolean(),
});

const kickSchema = z.object({
  userId: z.string().uuid(),
});

const reportSchema = z.object({
  reportedUserId: z.string().uuid(),
  reason: z.string().optional(),
});

function emitRoomStateUpdate(roomId: string, snapshot: any) {
  const io = getIO();
  if (!io) return;
  if (snapshot) {
    io.to(`group:${roomId}`).emit('group_room_updated', snapshot);
  }
  io.emit('group_rooms_changed', {});
}

router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const levelBand = typeof req.query.levelBand === 'string' ? req.query.levelBand : 'all';

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { gender: true },
  });

  const rooms = await listActiveGroupRooms(user?.gender, levelBand);
  const clubSchedule = getNextClubSchedule();

  return res.json({ rooms, clubSchedule });
}));

router.post('/', writeLimiter, validateBody(createSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const body = req.body as z.infer<typeof createSchema>;

  try {
    const result = await createGroupRoom({
      hostId: userId,
      title: body.title,
      topicId: body.topicId,
      levelBand: body.levelBand,
      maxParticipants: body.maxParticipants,
      womenOnly: body.womenOnly,
      currentPart: body.currentPart,
      currentTopicId: body.currentTopicId,
    });

    const io = getIO();
    io?.emit('group_rooms_changed', {});

    return res.status(201).json(result);
  } catch (err: any) {
    return res.status(err?.status || 400).json({
      error: err?.message || 'Failed to create room',
      code: err?.code,
    });
  }
}));

router.get('/:id', validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  const details = await getGroupRoomDetails(id, userId);
  if (!details) return res.status(404).json({ error: 'Room not found' });
  return res.json(details);
}));

router.post('/code/:code/join', writeLimiter, validateParams(codeParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { code } = req.params as { code: string };
  try {
    const result = await joinGroupRoom({ code, userId });
    if (result.room?.id) {
      emitRoomStateUpdate(result.room.id, {
        room: result.room,
        participants: result.participants,
      });
    }
    return res.json(result);
  } catch (err: any) {
    return res.status(err?.status || 400).json({
      error: err?.message || 'Failed to join room',
      code: err?.code,
    });
  }
}));

router.post('/:id/join', writeLimiter, validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };
  try {
    const result = await joinGroupRoom({ roomId: id, userId });
    emitRoomStateUpdate(id, {
      room: result.room,
      participants: result.participants,
    });
    return res.json(result);
  } catch (err: any) {
    return res.status(err?.status || 400).json({
      error: err?.message || 'Failed to join room',
      code: err?.code,
    });
  }
}));

router.post('/:id/leave', validateParams(idParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const result = await leaveGroupRoom({ roomId: id, userId });
  const io = getIO();
  if (io) {
    const sockId = userSockets.get(userId);
    if (sockId) {
      io.sockets.sockets.get(sockId)?.leave(`group:${id}`);
    }
    if (result.closed) {
      io.to(`group:${id}`).emit('group_room_closed', {});
    } else if (result.snapshot) {
      io.to(`group:${id}`).emit('group_room_updated', {
        room: result.snapshot.room,
        participants: result.snapshot.participants,
        newHostId: result.newHostId,
      });
    }
    io.emit('group_rooms_changed', {});
  }

  return res.json({ status: 'left', closed: result.closed });
}));

router.post('/:id/mute', writeLimiter, validateParams(idParamSchema), validateBody(muteSchema), asyncHandler(async (req: Request, res: Response) => {
  const actorId = req.user!.userId;
  const { id } = req.params as { id: string };
  const { userId: targetUserId, muted } = req.body as z.infer<typeof muteSchema>;

  try {
    const snapshot = await muteParticipantInGroupRoom({ roomId: id, actorId, targetUserId, muted });
    const io = getIO();
    if (io && snapshot) {
      io.to(`group:${id}`).emit('group_room_updated', {
        room: snapshot.room,
        participants: snapshot.participants,
      });
      const targetSockId = userSockets.get(targetUserId);
      if (targetSockId) {
        io.to(targetSockId).emit('group_host_muted', { roomId: id, muted });
      }
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(err?.status || 400).json({ error: err?.message || 'Failed to mute participant' });
  }
}));

router.post('/:id/kick', writeLimiter, validateParams(idParamSchema), validateBody(kickSchema), asyncHandler(async (req: Request, res: Response) => {
  const actorId = req.user!.userId;
  const { id } = req.params as { id: string };
  const { userId: targetUserId } = req.body as z.infer<typeof kickSchema>;

  try {
    const result = await kickParticipantFromGroupRoom({ roomId: id, actorId, targetUserId });
    const io = getIO();
    if (io) {
      const targetSockId = userSockets.get(targetUserId);
      if (targetSockId) {
        io.to(targetSockId).emit('group_kicked', { roomId: id, reason: 'kicked' });
        io.sockets.sockets.get(targetSockId)?.leave(`group:${id}`);
      }
      if (result.snapshot) {
        io.to(`group:${id}`).emit('group_room_updated', {
          room: result.snapshot.room,
          participants: result.snapshot.participants,
        });
      }
      io.emit('group_rooms_changed', {});
    }
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(err?.status || 400).json({ error: err?.message || 'Failed to remove participant' });
  }
}));

router.post('/:id/report', writeLimiter, validateParams(idParamSchema), validateBody(reportSchema), asyncHandler(async (req: Request, res: Response) => {
  const reporterId = req.user!.userId;
  const { id } = req.params as { id: string };
  const { reportedUserId, reason } = req.body as z.infer<typeof reportSchema>;

  if (reporterId === reportedUserId) {
    return res.status(400).json({ error: 'Cannot report yourself' });
  }

  const membership = await prisma.groupRoomParticipant.findFirst({
    where: { roomId: id, userId: reportedUserId },
    select: { id: true },
  });
  if (!membership) {
    return res.status(404).json({ error: 'Participant not found in this room' });
  }

  const room = await prisma.groupRoom.findUnique({
    where: { id },
    select: { livekitRoomName: true },
  });

  await submitCredibleReport({
    reporterId,
    reportedId: reportedUserId,
    reason: reason || 'other',
    groupRoomId: id,
    onAutoBan: (bannedId) => {
      if (room?.livekitRoomName) {
        removeRoomParticipant(room.livekitRoomName, bannedId).catch(() => {});
      }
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

export { router as groupRoomRoutes };
