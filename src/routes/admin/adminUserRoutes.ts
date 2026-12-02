import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import z from 'zod';
import { prisma } from '../../db/prisma.js';
import { invalidateBanCache } from '../../services/banCache.js';
import { getIO } from '../../services/socketService.js';
import { deleteRoom } from '../../services/livekitService.js';
import { parsePagination } from './adminAuth.js';
import { invalidateAdminStatsCache } from './adminStatsRoutes.js';
import { validateBody, validateQuery, validateParams, asyncHandler } from '../../middleware/validate.js';

const router = Router();

const SAFE_USER_SELECT = {
  id: true,
  telegramId: true,
  username: true,
  displayName: true,
  isPremium: true,
  premiumUntil: true,
  dailyMinutes: true,
  dailyResetAt: true,
  isOnline: true,
  botBlocked: true,
  isBanned: true,
} as const;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

const getUsersQuerySchema = z.object({
  q: z.string().optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  filter: z.string().optional(),
});

router.get('/users', validateQuery(getUsersQuerySchema), asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as any;
  const rawQ = (query.q || '').trim();
  const q = rawQ.replace(/^@/, '');
  const filter = query.filter || '';
  const { limit: parsedLimit, offset } = parsePagination(query);

  const isOnlyBlocked = filter === 'blocked';
  const likeRaw = `%${escapeLike(rawQ)}%`;
  const likeQ = `%${escapeLike(q)}%`;

  const whereClause = rawQ
    ? isOnlyBlocked
      ? Prisma.sql`WHERE (username ILIKE ${likeQ} ESCAPE '\\' OR display_name ILIKE ${likeRaw} ESCAPE '\\' OR display_name ILIKE ${likeQ} ESCAPE '\\' OR telegram_id::text ILIKE ${likeQ} ESCAPE '\\' OR id::text ILIKE ${likeQ} ESCAPE '\\') AND bot_blocked = true`
      : Prisma.sql`WHERE (username ILIKE ${likeQ} ESCAPE '\\' OR display_name ILIKE ${likeRaw} ESCAPE '\\' OR display_name ILIKE ${likeQ} ESCAPE '\\' OR telegram_id::text ILIKE ${likeQ} ESCAPE '\\' OR id::text ILIKE ${likeQ} ESCAPE '\\')`
    : isOnlyBlocked
      ? Prisma.sql`WHERE bot_blocked = true`
      : Prisma.empty;

  const countResult = await prisma.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*)::bigint AS count FROM users
    ${whereClause}
  `;
  const total = Number(countResult[0]?.count || 0);

  const users = await prisma.$queryRaw<Array<any>>`
    SELECT id, telegram_id, username, display_name, native_lang, learning_lang, level, is_premium, premium_until,
           daily_minutes, daily_reset_at, created_at, is_online, bot_blocked, is_banned
    FROM users
    ${whereClause}
    ORDER BY created_at DESC
    LIMIT ${parsedLimit} OFFSET ${offset}
  `;

  return res.json({ users, total });
}));

const tgIdValueSchema = z.union([
  z.string().regex(/^\d+$/, 'telegram_id must be a positive integer'),
  z.number().int().nonnegative(),
]);

const tgIdBodySchema = z.object({
  telegram_id: tgIdValueSchema,
});

router.post('/reset-limit', validateBody(tgIdBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const { telegram_id } = req.body as { telegram_id: string | number };
  const tgIdBig = BigInt(telegram_id);

  const updated = await prisma.user.update({
    where: { telegramId: tgIdBig },
    data: { dailyMinutes: 0, dailyResetAt: new Date() },
    select: SAFE_USER_SELECT,
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'User not found' });
  return res.json({ success: true, user: updated });
}));

const premiumBodySchema = z.object({
  telegram_id: tgIdValueSchema.optional(),
  user_id: z.string().uuid().optional(),
  months: z.coerce.number().int().optional().default(1),
}).refine((d) => Boolean(d.telegram_id || d.user_id), {
  message: 'telegram_id or user_id is required',
});

router.post('/premium', validateBody(premiumBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const { telegram_id, user_id, months } = req.body as { telegram_id?: string | number; user_id?: string; months: number };
  const validMonths = Math.min(Math.max(months || 1, 1), 120);

  let updated: any[] = [];
  if (user_id) {
    updated = await prisma.$queryRaw<Array<any>>`
      UPDATE users
       SET is_premium = true,
           premium_until = GREATEST(COALESCE(premium_until, now()), now()) + (${validMonths} || ' months')::interval
       WHERE id = ${user_id}::uuid
       RETURNING id, telegram_id, display_name, username, is_premium, premium_until
    `;
  } else if (telegram_id) {
    const tgIdBig = BigInt(telegram_id);
    updated = await prisma.$queryRaw<Array<any>>`
      UPDATE users
       SET is_premium = true,
           premium_until = GREATEST(COALESCE(premium_until, now()), now()) + (${validMonths} || ' months')::interval
       WHERE telegram_id = ${tgIdBig}
       RETURNING id, telegram_id, display_name, username, is_premium, premium_until
    `;
  }

  if (!updated.length) return res.status(404).json({ error: 'User not found' });
  return res.json({ success: true, user: updated[0] });
}));

router.post('/revoke', validateBody(tgIdBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const { telegram_id } = req.body as { telegram_id: string | number };
  const tgIdBig = BigInt(telegram_id);

  const updated = await prisma.user.update({
    where: { telegramId: tgIdBig },
    data: { isPremium: false, premiumUntil: null },
    select: SAFE_USER_SELECT,
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'User not found' });
  return res.json({ success: true, user: updated });
}));

router.post('/users/ban', validateBody(tgIdBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const { telegram_id } = req.body as { telegram_id: string | number };
  const tgIdBig = BigInt(telegram_id);

  const user = await prisma.user.update({
    where: { telegramId: tgIdBig },
    data: { isBanned: true, isOnline: false },
    select: SAFE_USER_SELECT,
  }).catch(() => null);

  if (!user) return res.status(404).json({ error: 'User not found' });

  // authMiddleware answers from a 30s cache; drop the entry so the ban lands on the
  // banned account's very next request rather than up to half a minute later.
  invalidateBanCache(user.id);
  invalidateAdminStatsCache();

  await prisma.report.updateMany({
    where: { reportedId: user.id, status: 'open' },
    data: { status: 'reviewed' },
  }).catch(() => {});

  const io = getIO();
  if (io) {
    [...io.sockets.sockets.values()].forEach((s: any) => {
      if (s.userId === user.id) {
        s.emit('banned', {});
        s.disconnect(true);
      }
    });
  }

  return res.json({ success: true, user });
}));

router.post('/users/unban', validateBody(tgIdBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const { telegram_id } = req.body as { telegram_id: string | number };
  const tgIdBig = BigInt(telegram_id);

  const user = await prisma.user.update({
    where: { telegramId: tgIdBig },
    data: { isBanned: false },
    select: SAFE_USER_SELECT,
  }).catch(() => null);

  if (!user) return res.status(404).json({ error: 'User not found' });

  invalidateBanCache(user.id);
  invalidateAdminStatsCache();

  return res.json({ success: true, user });
}));

const deleteUserParamsSchema = z.object({
  telegramId: z.string().regex(/^\d+$/, 'telegramId must be numeric'),
});

router.delete('/users/:telegramId', validateParams(deleteUserParamsSchema), asyncHandler(async (req: Request, res: Response) => {
  const telegramId = String(req.params.telegramId);
  const tgIdBig = BigInt(telegramId);

  const user = await prisma.user.findUnique({
    where: { telegramId: tgIdBig },
    select: SAFE_USER_SELECT,
  });
  if (!user) return res.status(404).json({ error: 'User not found' });

  const activeSessions = await prisma.session.findMany({
    where: {
      OR: [{ userAId: user.id }, { userBId: user.id }],
      status: 'active',
    },
    select: { id: true, userAId: true, userBId: true, dailyRoomName: true },
  });

  if (activeSessions.length) {
    await prisma.session.updateMany({
      where: { id: { in: activeSessions.map((s) => s.id) } },
      data: { status: 'ended', endedAt: new Date() },
    });

    const io = getIO();
    for (const session of activeSessions) {
      if (io) {
        [...io.sockets.sockets.values()].forEach((s: any) => {
          if (s.userId === session.userAId || s.userId === session.userBId) {
            s.emit('partner_left', {});
          }
        });
      }
      if (session.dailyRoomName) {
        deleteRoom(session.dailyRoomName).catch(console.warn);
      }
    }
  }

  const io = getIO();
  if (io) {
    [...io.sockets.sockets.values()].forEach((s: any) => {
      if (s.userId === user.id) {
        s.emit('account_deleted', {});
        s.disconnect(true);
      }
    });
  }

  await prisma.user.updateMany({
    where: { referredBy: user.id },
    data: { referredBy: null },
  }).catch(() => {});

  await prisma.pendingReferral.deleteMany({
    where: { telegramId: tgIdBig },
  }).catch(() => {});

  await prisma.user.delete({
    where: { id: user.id },
  });

  invalidateAdminStatsCache();

  return res.json({ success: true, message: 'User deleted permanently', user });
}));

router.post('/cleanup-blocked', async (_req: Request, res: Response) => {
  try {
    const blockedUsers = await prisma.user.findMany({
      where: { botBlocked: true },
      select: { id: true, telegramId: true },
      take: 500,
    });

    if (!blockedUsers.length) {
      return res.json({ success: true, count: 0, message: 'No blocked users found' });
    }

    const ids = blockedUsers.map(u => u.id);
    const idSet = new Set(ids);
    const tgIds = blockedUsers.map(u => u.telegramId);

    const io = getIO();
    if (io) {
      for (const s of io.sockets.sockets.values()) {
        if (idSet.has((s as any).userId)) {
          s.emit('account_deleted', {});
          s.disconnect(true);
        }
      }
    }

    await prisma.user.updateMany({
      where: { referredBy: { in: ids } },
      data: { referredBy: null },
    });

    await prisma.pendingReferral.deleteMany({
      where: { telegramId: { in: tgIds } },
    }).catch(() => {});

    const deleted = await prisma.user.deleteMany({
      where: { id: { in: ids } },
    });

    invalidateAdminStatsCache();

    return res.json({
      success: true,
      count: deleted.count,
      message: `${deleted.count} ta botni bloklagan foydalanuvchi bazadan butunlay tozalandi`,
    });
  } catch (err: any) {
    console.error('Error cleaning up blocked users:', err);
    return res.status(500).json({ error: 'Failed to cleanup blocked users' });
  }
});

export { router as adminUserRoutes };
