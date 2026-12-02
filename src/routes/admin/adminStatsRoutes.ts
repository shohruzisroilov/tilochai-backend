import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../../db/prisma.js';
import { getIO, clearSessionFromSockets } from '../../services/socketService.js';
import { bankSessionMinutes } from '../../services/sessionAccounting.js';
import { deleteRoom } from '../../services/livekitService.js';
import { getFunnelEventsToday } from '../lobbyRoutes.js';
import { parsePagination } from './adminAuth.js';
import { validateQuery, validateParams } from '../../middleware/validate.js';

const router = Router();

const STATS_CACHE_TTL_MS = 30_000;
let statsCache: { at: number; data: any } | null = null;

export function invalidateAdminStatsCache(): void {
  statsCache = null;
}

router.get('/stats', async (_req: Request, res: Response) => {
  try {
    if (statsCache && Date.now() - statsCache.at < STATS_CACHE_TTL_MS) {
      res.setHeader('Cache-Control', 'no-store');
      return res.json(statsCache.data);
    }

    const [
      userCountsRes,
      totalSessions,
      openReports,
      pendingListings,
      paymentsRes,
      funnelSessionsRes,
      eventRows,
    ] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          total_users: number;
          online_users: number;
          premium_users: number;
          blocked_users: number;
          onboarded_users: number;
          referred_users: number;
        }>
      >`
        SELECT
          count(*)::int AS total_users,
          count(*) FILTER (WHERE is_online = true)::int AS online_users,
          count(*) FILTER (WHERE is_premium = true)::int AS premium_users,
          count(*) FILTER (WHERE bot_blocked = true)::int AS blocked_users,
          count(*) FILTER (WHERE has_onboarded = true)::int AS onboarded_users,
          count(*) FILTER (WHERE referred_by IS NOT NULL)::int AS referred_users
        FROM users
      `,
      prisma.session.count(),
      prisma.report.count({ where: { status: 'open' } }),
      (prisma as any).partnerListing.count({ where: { status: 'pending' } }),
      prisma.$queryRaw<Array<{ total: number; stars_total: number; stars_30d: number }>>`
        SELECT count(*)::int AS total,
               COALESCE(sum(stars), 0)::int AS stars_total,
               COALESCE(sum(stars) FILTER (WHERE created_at > now() - interval '30 days'), 0)::int AS stars_30d
        FROM payments
      `,
      prisma.$queryRaw<Array<{ activated_users: number; weekly_active_users: number }>>`
        SELECT
          (SELECT count(DISTINCT uid) FROM (
            SELECT user_a_id AS uid FROM sessions WHERE status = 'ended' AND user_a_id IS NOT NULL
            UNION
            SELECT user_b_id AS uid FROM sessions WHERE status = 'ended' AND user_b_id IS NOT NULL
          ) activated)::int AS activated_users,
          (SELECT count(DISTINCT uid) FROM (
            SELECT user_a_id AS uid FROM sessions WHERE status = 'ended' AND ended_at > now() - interval '7 days' AND user_a_id IS NOT NULL
            UNION
            SELECT user_b_id AS uid FROM sessions WHERE status = 'ended' AND ended_at > now() - interval '7 days' AND user_b_id IS NOT NULL
          ) wau)::int AS weekly_active_users
      `,
      prisma.$queryRaw<Array<{ event: string; cnt: number }>>`
        SELECT event, count(*)::int AS cnt
          FROM analytics_events
         WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent'
         GROUP BY event
      `.catch(() => [] as Array<{ event: string; cnt: number }>),
    ]);

    const u = userCountsRes[0] || {
      total_users: 0,
      online_users: 0,
      premium_users: 0,
      blocked_users: 0,
      onboarded_users: 0,
      referred_users: 0,
    };
    const p = paymentsRes[0] || { total: 0, stars_total: 0, stars_30d: 0 };
    const fs = funnelSessionsRes[0] || { activated_users: 0, weekly_active_users: 0 };
    const eventsToday: Record<string, number> =
      eventRows.length > 0
        ? Object.fromEntries(eventRows.map((r) => [r.event, r.cnt]))
        : getFunnelEventsToday();

    const payload = {
      stats: {
        totalUsers: u.total_users,
        onlineUsers: u.online_users,
        premiumUsers: u.premium_users,
        totalSessions,
        openReports,
        pendingListings,
        blockedUsers: u.blocked_users,
        paymentsTotal: p.total,
        starsTotal: p.stars_total,
        stars30d: p.stars_30d,
        funnel: {
          registered: u.total_users,
          onboarded: u.onboarded_users,
          activated: fs.activated_users,
          weeklyActive: fs.weekly_active_users,
          referred: u.referred_users,
          eventsToday,
        },
      },
    };

    statsCache = { at: Date.now(), data: payload };
    res.setHeader('Cache-Control', 'no-store');
    return res.json(payload);
  } catch (err: any) {
    console.error('[AdminStats] /stats error:', err);
    return res.status(500).json({ error: 'Failed to load stats' }); // ichki xato matni faqat logda;
  }
});

const sessionsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

/**
 * Reklama manbalari bo'yicha voronka: oxirgi N kunda qaysi manbadan nechta odam keldi va ulardan
 * qanchasi onboardingni tugatdi, kamida bitta suhbat qildi va Premium oldi.
 * Manba users.acquisition_source da (services/acquisition.ts), u ustun qo'shilishidan oldin
 * ro'yxatdan o'tganlarda NULL bo'lib, "noma'lum" guruhiga tushadi.
 */
const sourcesQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

router.get('/stats/sources', validateQuery(sourcesQuerySchema), async (req: Request, res: Response) => {
  const { days } = req.query as unknown as { days: number };
  try {
    const rows = await prisma.$queryRaw<Array<{
      source: string; signups: number; onboarded: number; talked: number; premium: number;
    }>>`
      SELECT COALESCE(u.acquisition_source, 'unknown') AS source,
             count(*)::int AS signups,
             count(*) FILTER (WHERE u.has_onboarded)::int AS onboarded,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM sessions s
                WHERE (s.user_a_id = u.id OR s.user_b_id = u.id)
                  AND s.status = 'ended' AND s.started_at IS NOT NULL
             ))::int AS talked,
             count(*) FILTER (WHERE u.premium_until IS NOT NULL OR u.is_premium)::int AS premium
        FROM users u
       WHERE u.created_at >= now() - make_interval(days => ${days}::int)
       GROUP BY 1
       ORDER BY signups DESC
    `;
    res.json({ days, sources: rows });
  } catch (err: any) {
    console.error('[admin] stats/sources:', err?.message);
    res.status(500).json({ error: 'Could not load source stats' });
  }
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
    return res.status(500).json({ error: 'Failed to load sessions' }); // ichki xato matni faqat logda;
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

    await bankSessionMinutes([id]).catch((err) =>
      console.warn('[AdminStats] bankSessionMinutes failed:', err)
    );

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
    clearSessionFromSockets(io, id, [session.userAId, session.userBId]);

    invalidateAdminStatsCache();

    if (session.dailyRoomName) {
      deleteRoom(session.dailyRoomName).catch(console.warn);
    }

    return res.json({ success: true, sessionId: id });
  } catch (err: any) {
    console.error('[AdminStats] /sessions/:id/end error:', err);
    return res.status(500).json({ error: 'Failed to end session' }); // ichki xato matni faqat logda;
  }
});

export { router as adminStatsRoutes };
