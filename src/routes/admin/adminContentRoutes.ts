import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../../db/prisma.js';
import { sendGlobalBroadcast } from '../../services/notificationService.js';
import { parsePagination } from './adminAuth.js';
import { validateBody, validateQuery, validateParams } from '../../middleware/validate.js';

const router = Router();

const broadcastBodySchema = z.object({
  message: z.string().min(1).max(4096),
  parseMode: z.enum(['HTML', 'Markdown']).optional().default('HTML'),
});

router.post('/broadcast', validateBody(broadcastBodySchema), async (req: Request, res: Response) => {
  const { message, parseMode } = req.body as { message: string; parseMode: 'HTML' | 'Markdown' };
  const stats = await sendGlobalBroadcast(message, parseMode);
  return res.json({ success: true, ...stats });
});

const reviewsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
});

router.get('/reviews', validateQuery(reviewsQuerySchema), async (req: Request, res: Response) => {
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
});

const uuidParamSchema = z.object({
  id: z.string().uuid(),
});

router.post('/reviews/:id/approve', validateParams(uuidParamSchema), async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.appReview.update({
    where: { id },
    data: { isApproved: true },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, review: updated });
});

router.post('/reviews/:id/reject', validateParams(uuidParamSchema), async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.appReview.update({
    where: { id },
    data: { isApproved: false },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, review: updated });
});

router.delete('/reviews/:id', validateParams(uuidParamSchema), async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const deleted = await prisma.appReview.delete({
    where: { id },
  }).catch(() => null);

  if (!deleted) return res.status(404).json({ error: 'Review not found' });
  return res.json({ success: true, message: 'Review deleted' });
});

const reportsQuerySchema = z.object({
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
  status: z.enum(['open', 'reviewed', 'dismissed']).optional(),
});

router.get('/reports', validateQuery(reportsQuerySchema), async (req: Request, res: Response) => {
  const query = req.query as any;
  const { limit: parsedLimit, offset } = parsePagination(query);
  const status = ['open', 'reviewed', 'dismissed'].includes(query.status) ? query.status : null;

  let total = 0;
  let reports: any[] = [];

  if (status) {
    total = await prisma.report.count({ where: { status } });
    reports = await prisma.$queryRaw<Array<any>>`
      SELECT r.id, r.reason, r.status, r.created_at, r.session_id,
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
      SELECT r.id, r.reason, r.status, r.created_at, r.session_id,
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
});

router.post('/reports/:id/dismiss', validateParams(uuidParamSchema), async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };

  const updated = await prisma.report.update({
    where: { id },
    data: { status: 'dismissed' },
  }).catch(() => null);

  if (!updated) return res.status(404).json({ error: 'Report not found' });
  return res.json({ success: true });
});

export { router as adminContentRoutes };
