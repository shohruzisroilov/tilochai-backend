import { Router, Request, Response } from 'express';
import { getAllSettings, setSetting } from '../../services/settingsService.js';
import { asyncHandler } from '../../middleware/validate.js';

// Admin paneldan o'zgaradigan sozlamalar. AI (OpenAI kaliti, modellar, ovozlar, AI limiti)
// 2026-12-01 da butunlay olib tashlangan, shuning uchun faqat butun sonli limitlar qoldi.
const INT_SETTINGS = {
  prime_time_hour: { min: 0, max: 23 },
  daily_free_minutes: { min: 0, max: 1440 },
};

const router = Router();

router.get('/settings', async (_req: Request, res: Response) => {
  try {
    const settings = await getAllSettings();
    return res.json({ settings });
  } catch (err: any) {
    console.error('[AdminSettings] /settings error:', err);
    return res.status(500).json({ error: 'Failed to load settings' }); // ichki xato matni faqat logda;
  }
});

router.put('/settings', asyncHandler(async (req: Request, res: Response) => {
  const body = (req.body as any) || {};
  const updates: Array<[string, number]> = [];

  for (const [key, range] of Object.entries(INT_SETTINGS)) {
    if (body[key] === undefined) continue;
    const n = parseInt(body[key], 10);
    if (Number.isNaN(n) || n < range.min || n > range.max) {
      return res.status(400).json({ error: `${key} must be ${range.min}-${range.max}` });
    }
    updates.push([key, n]);
  }

  if (!updates.length) {
    return res.status(400).json({ error: 'No known setting supplied' });
  }

  for (const [key, value] of updates) {
    await setSetting(key, value);
  }

  const settings = await getAllSettings();
  return res.json({ settings });
}));

export { router as adminSettingsRoutes };
