import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { prisma } from '../db/prisma.js';
import { validateBody, validateQuery, asyncHandler } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';

const router = Router();

const reviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(50).optional().default(10),
});

router.get('/reviews', validateQuery(reviewQuerySchema), asyncHandler(async (req: Request, res: Response) => {
  const page = Number(req.query.page) || 1;
  const limit = Number(req.query.limit) || 10;
  const offset = (page - 1) * limit;

  const reviews = await prisma.$queryRaw<Array<any>>`
    SELECT
       r.id,
       r.rating,
       r.comment,
       r.created_at,
       COALESCE(NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.username), '')) AS display_name,
       u.avatar_url,
       u.level,
       COALESCE(u.is_premium, false) AS is_premium
     FROM app_reviews r
     LEFT JOIN users u ON u.id = r.user_id
     WHERE r.is_approved = true
     ORDER BY r.created_at DESC
     LIMIT ${limit} OFFSET ${offset}
  `;

  const statsRows = await prisma.$queryRaw<Array<any>>`
    SELECT
       COUNT(*)::int AS total,
       ROUND(AVG(rating)::numeric, 1) AS avg_rating,
       COUNT(*) FILTER (WHERE rating = 5)::int AS five_star,
       COUNT(*) FILTER (WHERE rating = 4)::int AS four_star,
       COUNT(*) FILTER (WHERE rating = 3)::int AS three_star,
       COUNT(*) FILTER (WHERE rating = 2)::int AS two_star,
       COUNT(*) FILTER (WHERE rating = 1)::int AS one_star
     FROM app_reviews
     WHERE is_approved = true
  `;

  const stats = statsRows[0] || {
    total: 0,
    avg_rating: 0,
    five_star: 0,
    four_star: 0,
    three_star: 0,
    two_star: 0,
    one_star: 0,
  };

  const total = stats.total ?? 0;

  return res.json({
    reviews,
    stats,
    page,
    limit,
    hasMore: offset + reviews.length < total,
  });
}));

const reviewBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(500).optional(),
});

router.post('/reviews', authenticate, writeLimiter, validateBody(reviewBodySchema), asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { rating, comment } = req.body as { rating: number; comment?: string };
  const trimmedComment = comment?.trim() || null;

  const review = await prisma.appReview.upsert({
    where: { userId },
    create: {
      userId,
      rating,
      comment: trimmedComment,
      isApproved: false,
    },
    update: {
      rating,
      comment: trimmedComment,
      isApproved: false,
      createdAt: new Date(),
    },
  });

  return res.json({ review });
}));

router.get('/reviews/me', authenticate, asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const review = await prisma.appReview.findUnique({
    where: { userId },
  });
  return res.json({ review: review || null });
}));

export { router as reviewRoutes };
