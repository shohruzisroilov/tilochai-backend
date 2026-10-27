import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../../db/prisma.js';
import { getIO } from '../../services/socketService.js';
import { deleteRoom } from '../../services/livekitService.js';
import { parsePagination } from './adminAuth.js';
import { validateQuery, validateParams } from '../../middleware/validate.js';

const router = Router();

router.get('/stats', async (_req: Request, res: Response) => {
  try {
    const totalUsers = await prisma.user.count();
    const onlineUsers = await prisma.user.count({ where: { isOnline: true } });
    const premiumUsers = await prisma.user.count({ where: { isPremium: true } });
    const totalSessions = await prisma.session.count();
    const openReports = await prisma.report.count({ where: { status: 'open' } });
    const blockedUsers = await prisma.user.count({ where: { botBlocked: true } });
    // Drives the sidebar badge — a listing sits invisible until someone acts on it, so
    // the count has to be somewhere the moderator sees without opening the page.
    const pendingListings = await (prisma as any).partnerListing.count({ where: { status: 'pending' } });

    const paymentsRes = await prisma.$queryRaw<Array<{ total: number; stars_total: number; stars_30d: number }>>`
      SELECT count(*)::int AS total,
              COALESCE(sum(stars), 0)::int AS stars_total,
              COALESCE(sum(stars) FILTER (WHERE created_at > now() - interval '30 days'), 0)::int AS stars_30d
       FROM payments
    `;

    const ieltsRes = await prisma.$queryRaw<Array<{ finished: number; finished_30d: number }>>`
      SELECT count(*) FILTER (WHERE status = 'finished')::int AS finished,
              count(*) FILTER (WHERE status = 'finished'
                               AND finished_at > now() - interval '30 days')::int AS finished_30d
       FROM ielts_tests
    `;

    const primeRes = await prisma.$queryRaw<Array<{ last_sent: Date | null; sent_today: number }>>`
      SELECT max(last_primetime_at) AS last_sent,
              count(*) FILTER (WHERE last_primetime_at > now() - interval '20 hours')::int AS sent_today
       FROM users
    `;

    const p = paymentsRes[0] || { total: 0, stars_total: 0, stars_30d: 0 };
    const i = ieltsRes[0] || { finished: 0, finished_30d: 0 };
    const pr = primeRes[0] || { last_sent: null, sent_today: 0 };

    return res.json({
      stats: {
        totalUsers,
        onlineUsers,
        premiumUsers,
        totalSessions,
        openReports,
        pendingListings,
        blockedUsers,
        paymentsTotal: p.total,
        starsTotal: p.stars_total,
        stars30d: p.stars_30d,
        primeTimeLastSent: pr.last_sent,
        primeTimeSentToday: pr.sent_today,
        ieltsFinished: i.finished,
        ieltsFinished30d: i.finished_30d,
      },
    });
  } catch (err: any) {
    console.error('[AdminStats] /stats error:', err);
    return res.status(500).json({ error: 'Failed to load stats', message: err?.message });
  }
});

const sessionsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

router.get('/sessions', validateQuery(sessionsQuerySchema), async (req: Request, res: Response) => {
  try {
    const query = req.query as any;
    const { limit: parsedLimit, offset } = parsePagination(query);

    const total = await prisma.session.count();

    const sessions = await prisma.$queryRaw<Array<any>>`
      SELECT s.id, s.status, s.started_at, s.ended_at, s.daily_room_name,
              ua.display_name AS user_a_name, ua.username AS user_a_username,
              ub.display_name AS user_b_name, ub.username AS user_b_username,
              (SELECT AVG(score) FROM ratings WHERE session_id = s.id) AS avg_rating
       FROM sessions s
       -- Inner joins hid every AI session from this list while the count above still
       -- included them, so the totals never matched what the page could show.
       LEFT JOIN users ua ON ua.id = s.user_a_id
       LEFT JOIN users ub ON ub.id = s.user_b_id
       ORDER BY s.started_at DESC
       LIMIT ${parsedLimit} OFFSET ${offset}
    `;

    return res.json({ sessions, total });
  } catch (err: any) {
    console.error('[AdminStats] /sessions error:', err);
    return res.status(500).json({ error: 'Failed to load sessions', message: err?.message });
  }
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

router.post('/sessions/:id/end', validateParams(idParamSchema), async (req: Request, res: Response) => {
  try {
    const { id } = req.params as { id: string };

    const session = await prisma.session.findFirst({
      where: { id, status: 'active' },
    });

    if (!session) return res.status(404).json({ error: 'Active session not found' });

    await prisma.session.update({
      where: { id },
      data: { status: 'ended', endedAt: new Date() },
    });

    const partnerIds = [session.userAId, session.userBId].filter((x): x is string => Boolean(x));
    await prisma.user.updateMany({
      where: { id: { in: partnerIds } },
      data: { isOnline: false, lastSeen: new Date() },
    });

    const io = getIO();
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

    return res.json({ success: true, sessionId: id });
  } catch (err: any) {
    console.error('[AdminStats] /sessions/:id/end error:', err);
    return res.status(500).json({ error: 'Failed to end session', message: err?.message });
  }
});

export { router as adminStatsRoutes };
