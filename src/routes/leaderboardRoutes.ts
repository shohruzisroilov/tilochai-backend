import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { getLeaderboard } from '../services/leaderboardService.js';
import { validateQuery } from '../middleware/validate.js';

const router = Router();

const leaderboardQuerySchema = z.object({
  scope: z.enum(['all', 'weekly', 'friends']).optional(),
});

router.get('/leaderboard', authenticate, validateQuery(leaderboardQuerySchema), async (req: Request, res: Response) => {
  const query = req.query as { scope?: 'all' | 'weekly' | 'friends' };
  const scope = query.scope || 'all';
  const data = await getLeaderboard({ scope, userId: req.user!.userId });
  return res.json(data);
});

export { router as leaderboardRoutes };
