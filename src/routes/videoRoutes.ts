import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../db/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler, validateQuery } from '../middleware/validate.js';
import { getEnglishVideos, userLevelToBand } from '../services/videoFeedService.js';

const router = Router();

const videosQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(30).optional().default(15),
  band: z.enum(['for_you', 'all', 'beginner', 'intermediate', 'advanced']).optional().default('for_you'),
  seed: z.string().max(40).optional(),
  shortsOnly: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
});

router.get(
  '/videos',
  authenticate,
  validateQuery(videosQuerySchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit, band, seed, shortsOnly } = req.query as unknown as {
      page: number;
      limit: number;
      band: 'for_you' | 'all' | 'beginner' | 'intermediate' | 'advanced';
      seed?: string;
      shortsOnly: boolean;
    };

    const dbUser = await prisma.user
      .findUnique({
        where: { id: req.user!.userId },
        select: { level: true },
      })
      .catch(() => null);

    const userLevelBand = userLevelToBand(dbUser?.level);
    const all = await getEnglishVideos({ shortsOnly, band, userBand: userLevelBand, seed });
    const start = (page - 1) * limit;
    const videos = all.slice(start, start + limit);

    res.setHeader('Cache-Control', 'private, max-age=60');
    return res.json({
      videos,
      total: all.length,
      page,
      limit,
      hasMore: start + videos.length < all.length,
      userLevelBand,
    });
  })
);

export { router as videoRoutes };
