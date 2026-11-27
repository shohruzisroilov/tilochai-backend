import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler, validateQuery } from '../middleware/validate.js';
import { getEnglishVideos } from '../services/videoFeedService.js';

const router = Router();

const videosQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(30).optional().default(12),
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
    const { page, limit, shortsOnly } = req.query as unknown as {
      page: number;
      limit: number;
      shortsOnly: boolean;
    };

    const all = await getEnglishVideos({ shortsOnly });
    const start = (page - 1) * limit;
    const videos = all.slice(start, start + limit);

    return res.json({
      videos,
      total: all.length,
      page,
      limit,
      hasMore: start + videos.length < all.length,
    });
  })
);

export { router as videoRoutes };
