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
    plans: STAR_PLANS.map((p) => ({ id: p.id, months: p.months, stars: p.stars })),
  });
});

const invoiceBodySchema = z.object({
  plan: z.string(),
});

router.post('/stars/invoice', validateBody(invoiceBodySchema), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const { plan: planId } = req.body as { plan: string };
    const plan = getPlan(planId);
    if (!plan) return res.status(400).json({ error: 'Invalid plan' });

    const bot = getBot();
    if (!bot) return res.status(503).json({ error: 'Payments are not available right now' });

    const monthLabel = plan.months === 1 ? 'month' : 'months';
    const link = await bot.telegram.createInvoiceLink({
      title: plan.title,
      description: `Premium — ${plan.months} ${monthLabel}. Talk with no daily limit.`,
      payload: `prem:${plan.months}:${userId}`,
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: plan.title, amount: plan.stars }],
    });

    return res.json({ invoiceLink: link });
  } catch (err: any) {
    console.error('POST /payments/stars/invoice error:', err?.message);
    return res.status(500).json({ error: 'Could not create invoice' });
  }
});

export { router as paymentsRoutes };
