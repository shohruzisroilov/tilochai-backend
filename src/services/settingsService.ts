import { prisma } from '../db/prisma.js';
import { DEFAULT_GEMINI_MODEL } from '../config/geminiModels.js';

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { value: string; at: number }>();

export function clearSettingsCache(): void {
  cache.clear();
}

export const SETTING_DEFAULTS: Record<string, string> = {
  prime_time_hour: '20',
  daily_free_minutes: '10',
  // OpenAI is the primary AI Partner provider; Gemini is the automatic fallback when
  // it errors out (see processAIPartnerTurn in aiPartnerService.ts). OpenAI is called
  // over raw fetch, so the absence of an `openai` package is expected, not a bug.
  // Note: IELTS and CEFR grading are Gemini-only and ignore this setting.
  ai_provider: 'openai',
  openai_api_key: '',
  openai_model: 'gpt-4o-mini',
  gemini_api_key: '',
  // See config/geminiModels.ts. This key only serves Gemini 3.x and newer.
  gemini_model: DEFAULT_GEMINI_MODEL,
  ielts_free_trial: '3',
  ielts_premium_daily_limit: '3',
  cefr_free_trial: '3',
  cefr_premium_daily_limit: '3',
  examiner_gender: 'female',
  examiner_name: 'Sarah',
};

export const SECRET_SETTINGS = new Set(['gemini_api_key', 'openai_api_key']);

export function maskSecret(value: string | null | undefined): string {
  const v = String(value || '');
  if (!v) return '';
  if (v.length <= 12) return '•'.repeat(v.length);
  return `${v.slice(0, 7)}…${v.slice(-4)}`;
}

export async function getSetting(key: string): Promise<string | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  try {
    const setting = await prisma.appSetting.findUnique({
      where: { key },
    });
    const value = setting?.value ?? SETTING_DEFAULTS[key] ?? null;
    if (value !== null) {
      cache.set(key, { value, at: Date.now() });
    }
    return value;
  } catch (err: any) {
    console.error('[settings] read error:', key, err?.message);
    return SETTING_DEFAULTS[key] ?? null;
  }
}

export async function getSettingInt(key: string, options?: { min?: number; max?: number }): Promise<number> {
  const raw = await getSetting(key);
  const n = parseInt(raw || '', 10);
  if (Number.isNaN(n)) return parseInt(SETTING_DEFAULTS[key] || '0', 10);
  if (options?.min !== undefined && n < options.min) return options.min;
  if (options?.max !== undefined && n > options.max) return options.max;
  return n;
}

/**
 * Keys read synchronously on the hot path (sanitizeUser). These are warmed at boot by
 * primeSettingsCache() so the first requests after a restart return the configured
 * value rather than the compiled-in default.
 */
const HOT_SETTING_KEYS = ['daily_free_minutes', 'prime_time_hour'];

/**
 * Loads the settings used by getSettingIntSync into the cache. Call once at startup,
 * after the DB is reachable.
 */
export async function primeSettingsCache(): Promise<void> {
  await Promise.all(
    HOT_SETTING_KEYS.map((key) =>
      getSetting(key).catch((err: any) =>
        console.error('[settings] prime failed:', key, err?.message)
      )
    )
  );
}

export function getSettingIntSync(key: string): number {
  const hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= CACHE_TTL_MS) {
    // Refresh in the background; this call still answers from the stale entry.
    getSetting(key).catch(() => {});
  }
  // A stale cached value is closer to the truth than the compiled-in default, so
  // prefer it even once the TTL has lapsed.
  const raw = hit?.value ?? SETTING_DEFAULTS[key] ?? '0';
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? parseInt(SETTING_DEFAULTS[key] ?? '0', 10) : n;
}

export async function setSetting(key: string, value: string | number): Promise<void> {
  const strVal = String(value);
  await prisma.appSetting.upsert({
    where: { key },
    update: { value: strVal, updatedAt: new Date() },
    create: { key, value: strVal },
  });
  cache.set(key, { value: strVal, at: Date.now() });
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const settings = await prisma.appSetting.findMany({
    orderBy: { key: 'asc' },
  });
  const out: Record<string, string> = { ...SETTING_DEFAULTS };
  for (const s of settings) {
    out[s.key] = s.value;
  }
  for (const key of SECRET_SETTINGS) {
    if (out[key]) out[key] = maskSecret(out[key]);
  }
  return out;
}
