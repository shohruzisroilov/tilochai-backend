import { Router, Request, Response } from 'express';
import z from 'zod';
import { Prisma } from '@prisma/client';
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

/**
 * O'sish ko'rsatkichlari (strategiya hisoboti, 2026-12-11): qaror qabul qilish uchun kerak bo'lgan
 * to'rtta raqam. Hammasi Toshkent kuni bo'yicha va faqat odam bilan suhbatlar (kind <> 'ai').
 *
 * - retention: onboarding'dan o'tganlar (oxirgi 120 kun) kogortasi. D1 = ertasi kuni suhbat qilgan,
 *   D7 = 7–13-kunlar oralig'ida, D30 = 30–36-kunlar oralig'ida. Oyna to'liq o'tmagan odamlar
 *   maxrajga kirmaydi, aks holda yangi ro'yxatdan o'tganlar foizni sun'iy tushiradi.
 * - activation: ro'yxatdan o'tgandan keyin 24 soat ichida kamida 5 daqiqalik suhbat qilganlar.
 * - durations: oxirgi 30 kundagi suhbatlar davomiyligi taqsimoti (o'rtacha emas: bir nechta
 *   uzun suhbat o'rtachani aldaydi, "2 daqiqa" muammosi taqsimotda ko'rinadi).
 * - speakingHour: oxirgi 14 kunda 20:00–21:00 oralig'ida qidirgan va sherik topgan odamlar
 *   (analytics_events: match_start / match_found).
 */
const HUMAN_ENDED = Prisma.sql`s.kind <> 'ai' AND s.status = 'ended' AND s.started_at IS NOT NULL`;

router.get('/stats/growth', async (_req: Request, res: Response) => {
  try {
    const [retentionRows, durationRows, hourRows, activeRows] = await Promise.all([
      prisma.$queryRaw<Array<Record<string, number>>>`
        WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Tashkent')::date AS t),
        u AS (
          SELECT id, created_at,
                 ((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')::date AS d0
            FROM users
           WHERE has_onboarded AND created_at >= now() - interval '120 days'
        ),
        act AS (
          SELECT DISTINCT x.uid, ((s.started_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')::date AS d
            FROM sessions s
            CROSS JOIN LATERAL (VALUES (s.user_a_id), (s.user_b_id)) AS x(uid)
           WHERE ${HUMAN_ENDED} AND x.uid IS NOT NULL AND s.started_at >= now() - interval '170 days'
        )
        SELECT
          count(*) FILTER (WHERE u.d0 <= t - 2)::int AS d1_eligible,
          count(*) FILTER (WHERE u.d0 <= t - 2 AND EXISTS (
            SELECT 1 FROM act a WHERE a.uid = u.id AND a.d = u.d0 + 1))::int AS d1_retained,
          count(*) FILTER (WHERE u.d0 <= t - 14)::int AS d7_eligible,
          count(*) FILTER (WHERE u.d0 <= t - 14 AND EXISTS (
            SELECT 1 FROM act a WHERE a.uid = u.id AND a.d BETWEEN u.d0 + 7 AND u.d0 + 13))::int AS d7_retained,
          count(*) FILTER (WHERE u.d0 <= t - 37)::int AS d30_eligible,
          count(*) FILTER (WHERE u.d0 <= t - 37 AND EXISTS (
            SELECT 1 FROM act a WHERE a.uid = u.id AND a.d BETWEEN u.d0 + 30 AND u.d0 + 36))::int AS d30_retained,
          count(*) FILTER (WHERE u.created_at <= (now() AT TIME ZONE 'UTC') - interval '1 day')::int AS act_eligible,
          count(*) FILTER (WHERE u.created_at <= (now() AT TIME ZONE 'UTC') - interval '1 day' AND EXISTS (
            SELECT 1 FROM sessions s
             WHERE ${HUMAN_ENDED} AND (s.user_a_id = u.id OR s.user_b_id = u.id)
               AND s.started_at < u.created_at + interval '24 hours'
               AND s.ended_at - s.started_at >= interval '5 minutes'))::int AS act_activated,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM act a WHERE a.uid = u.id))::int AS ever_talked,
          count(*)::int AS cohort_size
        FROM u, today
      `,
      prisma.$queryRaw<Array<Record<string, number>>>`
        SELECT
          count(*) FILTER (WHERE dur < 60)::int AS under_1,
          count(*) FILTER (WHERE dur >= 60 AND dur < 180)::int AS m1_3,
          count(*) FILTER (WHERE dur >= 180 AND dur < 600)::int AS m3_10,
          count(*) FILTER (WHERE dur >= 600)::int AS over_10,
          count(*)::int AS total,
          COALESCE(round((percentile_cont(0.5) WITHIN GROUP (ORDER BY dur))::numeric), 0)::int AS median_sec
        FROM (
          SELECT EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) AS dur
            FROM sessions s
           WHERE ${HUMAN_ENDED} AND s.ended_at IS NOT NULL AND s.started_at >= now() - interval '30 days'
        ) t
      `,
      prisma.$queryRaw<Array<{ day: Date; searching: number; matched: number }>>`
        SELECT (e.created_at AT TIME ZONE 'Asia/Tashkent')::date AS day,
               count(DISTINCT e.user_id) FILTER (WHERE e.event = 'match_start')::int AS searching,
               count(DISTINCT e.user_id) FILTER (WHERE e.event = 'match_found')::int AS matched
          FROM analytics_events e
         WHERE e.created_at >= now() - interval '14 days'
           AND e.event IN ('match_start', 'match_found')
           AND EXTRACT(HOUR FROM e.created_at AT TIME ZONE 'Asia/Tashkent') = 20
         GROUP BY 1
         ORDER BY 1 DESC
      `,
      prisma.$queryRaw<Array<Record<string, number>>>`
        SELECT
          (SELECT count(DISTINCT x.uid) FROM sessions s
             CROSS JOIN LATERAL (VALUES (s.user_a_id), (s.user_b_id)) AS x(uid)
            WHERE ${HUMAN_ENDED} AND x.uid IS NOT NULL AND s.started_at >= now() - interval '7 days')::int AS wau,
          (SELECT count(*) FROM users WHERE created_at >= now() - interval '7 days')::int AS new_7d
      `,
    ]);

    const r = retentionRows[0] || {};
    const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 100) : null);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      retention: {
        cohortSize: r.cohort_size || 0,
        everTalked: r.ever_talked || 0,
        d1: { eligible: r.d1_eligible || 0, retained: r.d1_retained || 0, pct: pct(r.d1_retained, r.d1_eligible) },
        d7: { eligible: r.d7_eligible || 0, retained: r.d7_retained || 0, pct: pct(r.d7_retained, r.d7_eligible) },
        d30: { eligible: r.d30_eligible || 0, retained: r.d30_retained || 0, pct: pct(r.d30_retained, r.d30_eligible) },
        activation: { eligible: r.act_eligible || 0, activated: r.act_activated || 0, pct: pct(r.act_activated, r.act_eligible) },
      },
      durations: durationRows[0] || {},
      speakingHour: hourRows.map((h) => ({
        day: h.day instanceof Date ? h.day.toISOString().slice(0, 10) : String(h.day),
        searching: h.searching,
        matched: h.matched,
        matchRate: pct(h.matched, h.searching),
      })),
      active: activeRows[0] || {},
    });
  } catch (err: any) {
    console.error('[admin] stats/growth:', err?.message);
    res.status(500).json({ error: 'Could not load growth stats' });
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
