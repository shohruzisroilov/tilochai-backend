import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../../db/prisma.js';
import {
  getBroadcastJob,
  isBroadcastRunning,
  startGlobalBroadcast,
} from '../../services/broadcastService.js';
import { parsePagination } from './adminAuth.js';
import { invalidateAdminStatsCache } from './adminStatsRoutes.js';
import { validateBody, validateQuery, validateParams, asyncHandler } from '../../middleware/validate.js';

const router = Router();

const broadcastBodySchema = z.object({
  message: z.string().min(1).max(4096),
  parseMode: z.enum(['HTML', 'Markdown']).optional().default('HTML'),
  buttonText: z.string().max(64).optional(),
  // Telegram inline tugmasi faqat https:// yoki tg:// havolani qabul qiladi. Noto'g'ri havola
  // bilan har bir xabar rad etilib, butun broadcast jimgina muvaffaqiyatsiz tugardi.
  buttonUrl: z
    .string()
    .max(512)
    .refine((v) => !v.trim() || /^(https|tg):[/][/]/i.test(v.trim()), {
      message: 'buttonUrl must start with https:// or tg://',
    })
    .optional(),
  disableNotification: z.boolean().optional(),
});

/**
 * Queues a broadcast and answers straight away.
 *
 * Sending inline held the HTTP request open for the whole run — minutes at a safe send
 * rate — so the panel's client timed out and the operator was left not knowing whether
 * anything had gone out, or whether pressing the button again would send it twice. The
 * job now runs in the background and the panel polls GET /admin/broadcast/status.
 */
router.post('/broadcast', validateBody(broadcastBodySchema), async (req: Request, res: Response) => {
  const { message, parseMode, buttonText, buttonUrl, disableNotification } = req.body as {
    message: string;
    parseMode: 'HTML' | 'Markdown';
    buttonText?: string;
    buttonUrl?: string;
    disableNotification?: boolean;
  };

  if (isBroadcastRunning()) {
    return res.status(409).json({
      error: 'A broadcast is already being sent. Wait for it to finish before starting another.',
      job: getBroadcastJob(),
    });
  }

  try {
    const job = await startGlobalBroadcast(message, {
      parseMode,
      buttonText,
      buttonUrl,
      disableNotification,
    });
    return res.status(202).json({ success: true, job });
  } catch (err: any) {
    return res.status(503).json({ error: err?.message || 'Could not start the broadcast' });
  }
});

/** Progress of the running broadcast, or the last finished one within its result window. */
router.get('/broadcast/status', async (_req: Request, res: Response) => {
  return res.json({ job: getBroadcastJob() });
});

const reviewsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

router.get('/reviews', validateQuery(reviewsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as any;
  const { limit: parsedLimit, offset } = parsePagination(query);

  const total = await prisma.appReview.count();

  const reviews = await prisma.$queryRaw<Array<any>>`
    SELECT r.id, r.rating, r.comment, r.is_approved, r.created_at,
            u.display_name, u.username
     FROM app_reviews r
     LEFT JOIN users u ON u.id = r.user_id
     ORDER BY r.created_at DESC
     LIMIT ${parsedLimit} OFFSET ${offset}
  `;

  return res.json({ reviews, total });
}));

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

router.post('/reviews/:id/approve', validateParams(uuidParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.appReview.update({
    where: { id },
    data: { isApproved: true },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, review: updated });
}));

router.post('/reviews/:id/reject', validateParams(uuidParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.appReview.update({
    where: { id },
    data: { isApproved: false },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, review: updated });
}));

router.delete('/reviews/:id', validateParams(uuidParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const deleted = await prisma.appReview.delete({
    where: { id },
  }).catch(() => null);

  if (!deleted) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, message: 'Review deleted' });
}));

const reportsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  status: z.enum(['open', 'reviewed', 'dismissed']).optional(),
});

router.get('/reports', validateQuery(reportsQuerySchema), asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as any;
  const { limit: parsedLimit, offset } = parsePagination(query);
  const status = ['open', 'reviewed', 'dismissed'].includes(query.status) ? query.status : null;

  let total = 0;
  let reports: any[] = [];

  if (status) {
    total = await prisma.report.count({ where: { status } });
    reports = await prisma.$queryRaw<Array<any>>`
      SELECT r.id, r.reason, r.note, r.status, r.created_at, r.session_id,
              rep.display_name AS reporter_name, rep.username AS reporter_username,
              tgt.id AS reported_id, tgt.telegram_id AS reported_telegram_id,
              tgt.display_name AS reported_name, tgt.username AS reported_username,
              tgt.is_banned AS reported_is_banned,
              (SELECT COUNT(*) FROM reports r2 WHERE r2.reported_id = r.reported_id)::int AS reported_total
       FROM reports r
       LEFT JOIN users rep ON rep.id = r.reporter_id
       LEFT JOIN users tgt ON tgt.id = r.reported_id
       WHERE r.status = ${status}
       ORDER BY r.created_at DESC
       LIMIT ${parsedLimit} OFFSET ${offset}
    `;
  } else {
    total = await prisma.report.count();
    reports = await prisma.$queryRaw<Array<any>>`
      SELECT r.id, r.reason, r.note, r.status, r.created_at, r.session_id,
              rep.display_name AS reporter_name, rep.username AS reporter_username,
              tgt.id AS reported_id, tgt.telegram_id AS reported_telegram_id,
              tgt.display_name AS reported_name, tgt.username AS reported_username,
              tgt.is_banned AS reported_is_banned,
              (SELECT COUNT(*) FROM reports r2 WHERE r2.reported_id = r.reported_id)::int AS reported_total
       FROM reports r
       LEFT JOIN users rep ON rep.id = r.reporter_id
       LEFT JOIN users tgt ON tgt.id = r.reported_id
       ORDER BY r.created_at DESC
       LIMIT ${parsedLimit} OFFSET ${offset}
    `;
  }

  return res.json({ reports, total });
}));

router.post('/reports/:id/dismiss', validateParams(uuidParamSchema), asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.report.update({
    where: { id },
    data: { status: 'dismissed' },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Report not found' });
  invalidateAdminStatsCache();
  return res.json({ success: true });
}));

export { router as adminContentRoutes };
