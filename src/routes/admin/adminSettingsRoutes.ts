import { Router, Request, Response } from 'express';
import { getAllSettings, setSetting, SECRET_SETTINGS } from '../../services/settingsService.js';
import { describeKey, testConnection, listModels } from '../../services/ieltsService.js';
import { testAiConnection } from '../../services/aiPartnerService.js';
import { cleanPastedSecret } from './adminAuth.js';
import {
  isSupportedGeminiModel,
  MIN_MAJOR_VERSION,
  DEFAULT_GEMINI_MODEL,
} from '../../config/geminiModels.js';

const INT_SETTINGS = {
  prime_time_hour: { min: 0, max: 23 },
  daily_free_minutes: { min: 0, max: 1440 },
  ielts_free_trial: { min: 0, max: 50 },
  ielts_premium_daily_limit: { min: 0, max: 50 },
  cefr_free_trial: { min: 0, max: 50 },
  cefr_premium_daily_limit: { min: 0, max: 50 },
};

const TEXT_SETTINGS: Record<string, (raw: any) => string | { error: string }> = {
  ai_enabled: (raw) => {
    const v = String(raw).trim().toLowerCase();
    return v === 'false' || v === '0' || v === 'off' ? 'false' : 'true';
  },

  ai_provider: (raw) => {
    const v = String(raw).trim().toLowerCase();
    if (v !== 'openai' && v !== 'gemini') return { error: "AI Provider must be 'openai' or 'gemini'" };
    return v;
  },

  openai_api_key: (raw) => {
    const v = cleanPastedSecret(raw);
    if (!v) return '';
    if (/\s/.test(v)) return { error: "OpenAI API key contains whitespace — please copy the exact key" };
    if (v.length < 15) return { error: `OpenAI API key is too short (${v.length} characters, minimum 15 required)` };
    return v;
  },

  openai_model: (raw) => {
    const v = String(raw).trim();
    if (!v) return 'gpt-4o-mini';
    if (!/^[a-z0-9.-]{3,80}$/i.test(v)) {
      return { error: `Invalid model name: "${v.slice(0, 40)}"` };
    }
    return v;
  },

  gemini_api_key: (raw) => {
    const v = cleanPastedSecret(raw);
    if (!v) return '';
    if (/\s/.test(v)) return { error: "Gemini API key contains whitespace — please copy the exact key" };
    if (v.length < 20) return { error: `Gemini API key is too short (${v.length} characters, minimum 20 required)` };
    if (v.length > 500) return { error: 'Gemini API key is too long' };
    return v;
  },

  gemini_model: (raw) => {
    const v = String(raw).trim();
    if (!v) return '';
    if (!/^[a-z0-9.-]{3,80}$/i.test(v)) {
      return { error: `Invalid model name: "${v.slice(0, 40)}"` };
    }
    // This key cannot call Gemini < 3, so saving one would silently break grading
    // until someone read the logs. Reject it at the point of entry instead.
    if (!isSupportedGeminiModel(v)) {
      return {
        error:
          `"${v.slice(0, 40)}" is not supported — this API key only serves ` +
          `Gemini ${MIN_MAJOR_VERSION}.x and newer (e.g. ${DEFAULT_GEMINI_MODEL}).`,
      };
    }
    return v;
  },
};

const router = Router();

router.get('/settings', async (_req: Request, res: Response) => {
  const [settings, ai] = await Promise.all([getAllSettings(), describeKey()]);
  return res.json({ settings, ai });
});

router.put('/settings', async (req: Request, res: Response) => {
  const body = (req.body as any) || {};
  const updates: Array<[string, any]> = [];

  for (const [key, range] of Object.entries(INT_SETTINGS)) {
    if (body[key] === undefined) continue;
    const n = parseInt(body[key], 10);
    if (Number.isNaN(n) || n < range.min || n > range.max) {
      return res.status(400).json({ error: `${key} must be ${range.min}-${range.max}` });
    }
    updates.push([key, n]);
  }

  for (const [key, normalize] of Object.entries(TEXT_SETTINGS)) {
    if (body[key] === undefined) continue;
    const value = normalize(body[key]);

    if (value && typeof value === 'object' && 'error' in value) {
      return res.status(400).json({ error: value.error });
    }
    if (value === null) {
      return res.status(400).json({
        error: SECRET_SETTINGS.has(key) ? 'Key was rejected' : `${key} is invalid`,
      });
    }
    updates.push([key, value]);
  }

  if (!updates.length) {
    return res.status(400).json({ error: 'No known setting supplied' });
  }

  for (const [key, value] of updates) {
    await setSetting(key, value);
  }

  const [settings, ai] = await Promise.all([getAllSettings(), describeKey()]);
  return res.json({ settings, ai });
});

router.post('/settings/test-ai', async (_req: Request, res: Response) => {
  const result = await testAiConnection();
  return res.json(result);
});

router.get('/settings/ai-models', async (_req: Request, res: Response) => {
  const result = await listModels();
  return res.json(result);
});

export { router as adminSettingsRoutes };
