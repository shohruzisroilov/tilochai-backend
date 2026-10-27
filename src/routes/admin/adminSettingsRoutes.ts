import { Router, Request, Response } from 'express';
import { getAllSettings, setSetting, SECRET_SETTINGS } from '../../services/settingsService.js';
import { describeKey, testConnection, listModels } from '../../services/ieltsService.js';
import { testAiConnection } from '../../services/aiPartnerService.js';
import { resetModelAvailability } from '../../services/openaiClient.js';
import { cleanPastedSecret } from './adminAuth.js';

const INT_SETTINGS = {
  prime_time_hour: { min: 0, max: 23 },
  daily_free_minutes: { min: 0, max: 1440 },
  ielts_free_trial: { min: 0, max: 50 },
  ielts_premium_daily_limit: { min: 0, max: 50 },
  cefr_free_trial: { min: 0, max: 50 },
  cefr_premium_daily_limit: { min: 0, max: 50 },
};

const TEXT_SETTINGS: Record<string, (raw: any) => string | { error: string }> = {
  ai_generated_questions: (raw) => {
    const v = String(raw).trim().toLowerCase();
    return v === 'false' || v === '0' || v === 'off' ? 'false' : 'true';
  },

  ai_enabled: (raw) => {
    const v = String(raw).trim().toLowerCase();
    return v === 'false' || v === '0' || v === 'off' ? 'false' : 'true';
  },


  openai_api_key: (raw) => {
    const v = cleanPastedSecret(raw);
    if (!v) return '';
    if (/\s/.test(v)) return { error: "OpenAI API key contains whitespace — please copy the exact key" };
    if (v.length < 15) return { error: `OpenAI API key is too short (${v.length} characters, minimum 15 required)` };
    return v;
  },

  openai_transcribe_model: (raw) => {
    const v = String(raw).trim();
    if (!v) return 'whisper-1';
    if (!/^[a-z0-9.\-]{3,60}$/i.test(v)) return { error: `Invalid transcription model: "${v.slice(0, 40)}"` };
    return v;
  },

  openai_tts_model: (raw) => {
    const v = String(raw).trim();
    if (!v) return 'tts-1';
    if (!/^[a-z0-9.\-]{3,60}$/i.test(v)) return { error: `Invalid speech model: "${v.slice(0, 40)}"` };
    return v;
  },

  openai_tts_voice: (raw) => {
    const v = String(raw).trim().toLowerCase();
    const voices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];
    if (!v) return 'alloy';
    if (!voices.includes(v)) return { error: `Voice must be one of: ${voices.join(', ')}` };
    return v;
  },

  examiner_gender: (raw) => {
    const v = String(raw).trim().toLowerCase();
    return v === 'male' ? 'male' : 'female';
  },

  // Empty is meaningful: it means "follow examiner_gender".
  examiner_tts_voice: (raw) => {
    const v = String(raw).trim().toLowerCase();
    if (!v) return '';
    const voices = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'];
    if (!voices.includes(v)) return { error: `Voice must be one of: ${voices.join(', ')}` };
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

  openai_grader_model: (raw) => {
    const v = String(raw).trim();
    if (!v) return 'gpt-5.5';
    if (!/^[a-z0-9.-]{3,80}$/i.test(v)) {
      return { error: `Invalid grader model name: "${v.slice(0, 40)}"` };
    }
    return v;
  },
};

const router = Router();

router.get('/settings', async (_req: Request, res: Response) => {
  try {
    const [settings, ai] = await Promise.all([getAllSettings(), describeKey()]);
    return res.json({ settings, ai });
  } catch (err: any) {
    console.error('[AdminSettings] /settings error:', err);
    return res.status(500).json({ error: 'Failed to load settings', message: err?.message });
  }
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

  // A new key, or a different model, invalidates everything this process had learned
  // about which models it can reach.
  if (updates.some(([key]) => key.startsWith('openai_'))) {
    resetModelAvailability();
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
