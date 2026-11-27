import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { getLeaderboard } from '../services/leaderboardService.js';
import { validateQuery, asyncHandler } from '../middleware/validate.js';

const router = Router();

const leaderboardQuerySchema = z.object({
  scope: z.enum(['today', 'weekly', 'monthly', 'all', 'friends']).optional(),
});

router.get('/leaderboard', authenticate, validateQuery(leaderboardQuerySchema), asyncHandler(async (req: Request, res: Response) => {
  const query = req.query as { scope?: 'today' | 'weekly' | 'monthly' | 'all' | 'friends' };
  const scope = query.scope || 'today';
  const data = await getLeaderboard({ scope, userId: req.user!.userId });
  return res.json(data);
}));

export { router as leaderboardRoutes };
