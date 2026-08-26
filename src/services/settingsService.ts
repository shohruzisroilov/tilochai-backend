import { prisma } from '../db/prisma.js';

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { value: string; at: number }>();

export function clearSettingsCache(): void {
  cache.clear();
}

export const SETTING_DEFAULTS: Record<string, string> = {
  prime_time_hour: '20',
  daily_free_minutes: '10',
  ai_provider: 'openai',
  openai_api_key: '',
  openai_model: 'gpt-4o-mini',
  gemini_api_key: '',
  gemini_model: 'gemini-3.5-flash-lite',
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

export function getSettingIntSync(key: string): number {
  const hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= CACHE_TTL_MS) {
    getSetting(key).catch(() => {});
  }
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
