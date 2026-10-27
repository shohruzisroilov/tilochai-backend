import { Router, Request, Response } from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { STAR_PLANS, getPlan } from '../config/premiumPlans.js';
import { getBot } from '../services/notificationService.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authenticate);

router.get('/plans', async (_req: Request, res: Response) => {
  return res.json({
    plans: [],
    isFree: true,
    message: 'Suhbatdosh is completely free. No payment required.',
  });
});

const invoiceBodySchema = z.object({
  plan: z.string().optional(),
});

router.post('/stars/invoice', validateBody(invoiceBodySchema), async (_req: Request, res: Response) => {
  return res.status(400).json({ error: 'All features are 100% free. No payment is needed.' });
});

export { router as paymentsRoutes };
