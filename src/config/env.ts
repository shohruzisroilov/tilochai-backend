import { config } from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// NODE_ENV set by the real process environment (PM2, Docker, CI) must win over .env,
// otherwise a stale `NODE_ENV=development` line in .env silently re-enables dev-only
// auth shortcuts on a production host.
const processNodeEnv = process.env.NODE_ENV;

// Load .env from backend directory root FIRST (override ensures .env values take priority)
config({ path: join(__dirname, '..', '..', '.env'), override: true });

if (processNodeEnv) {
  process.env.NODE_ENV = processNodeEnv;
}

// Fallback only if .env didn't provide DATABASE_URL
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/suhbatdosh';
}

const envSchema = z.object({
  DATABASE_URL: z.string().default('postgresql://localhost:5432/suhbatdosh'),
  JWT_SECRET: z.string().optional(),
  ADMIN_SECRET: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  TELEGRAM_CHANNEL: z.string().default('@shohruzblog'),
  // How long a Telegram initData signature stays acceptable. It is a replay window,
  // so shorter is safer — but Telegram clients hand a cached mini app its ORIGINAL
  // initData when they resume it, so too short locks people out of an app they never
  // closed. Configurable so the window can be widened without a deploy.
  TELEGRAM_INITDATA_MAX_AGE_HOURS: z
    .string()
    .transform((val: string) => parseInt(val, 10))
    .refine((n: number) => Number.isFinite(n) && n > 0 && n <= 24 * 30, {
      message: 'TELEGRAM_INITDATA_MAX_AGE_HOURS must be between 1 and 720',
    })
    .default('72'),
  MINI_APP_URL: z.string().default('http://localhost:3000'),
  ALLOWED_ORIGINS: z.string().default(''),
  LIVEKIT_URL: z.string().default(''),
  LIVEKIT_API_KEY: z.string().default(''),
  LIVEKIT_API_SECRET: z.string().default(''),
  PORT: z.string().transform((val: string) => parseInt(val, 10)).default('3001'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
});

const parsedEnv = envSchema.parse(process.env);

const isProduction = parsedEnv.NODE_ENV === 'production';

const MIN_SECRET_LENGTH = 16;

/**
 * Secrets must never fall back to a shipped constant in production — a missing env
 * var would otherwise let anyone mint valid tokens against a publicly known key.
 */
function requireSecret(name: string, raw: string | undefined, devFallback: string): string {
  const value = (raw ?? '').trim();

  if (value.length >= MIN_SECRET_LENGTH) return value;

  if (isProduction) {
    throw new Error(
      `[config] ${name} is missing or shorter than ${MIN_SECRET_LENGTH} characters. ` +
        'Refusing to start in production — set a strong value in the environment.'
    );
  }

  console.warn(
    `[config] ${name} is not set — falling back to an INSECURE development value. ` +
      'This would abort startup in production.'
  );
  return devFallback;
}

const jwtSecret = requireSecret(
  'JWT_SECRET',
  parsedEnv.JWT_SECRET,
  'dev-only-jwt-secret-do-not-use-in-production'
);

const adminSecret = requireSecret(
  'ADMIN_SECRET',
  parsedEnv.ADMIN_SECRET,
  'dev-only-admin-secret-do-not-use-in-production'
);

const extraOrigins = parsedEnv.ALLOWED_ORIGINS.split(',')
  .map((o) => o.trim())
  .filter(Boolean);

export const appConfig = {
  databaseUrl: parsedEnv.DATABASE_URL,
  jwtSecret,
  adminSecret,
  telegramBotToken: parsedEnv.TELEGRAM_BOT_TOKEN,
  telegramChannel: parsedEnv.TELEGRAM_CHANNEL,
  initDataMaxAgeSeconds: parsedEnv.TELEGRAM_INITDATA_MAX_AGE_HOURS * 60 * 60,
  miniAppUrl: parsedEnv.MINI_APP_URL,
  frontendUrl: parsedEnv.MINI_APP_URL,
  allowedOrigins: extraOrigins,
  livekitUrl: parsedEnv.LIVEKIT_URL,
  livekitApiKey: parsedEnv.LIVEKIT_API_KEY,
  livekitApiSecret: parsedEnv.LIVEKIT_API_SECRET,
  port: parsedEnv.PORT,
  nodeEnv: parsedEnv.NODE_ENV,
  isProduction,
};

export default appConfig;
