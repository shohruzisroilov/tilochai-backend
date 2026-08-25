import { config } from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load .env from backend directory root FIRST (override ensures .env values take priority)
config({ path: join(__dirname, '..', '..', '.env'), override: true });

// Fallback only if .env didn't provide DATABASE_URL
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/suhbatdosh';
}

const envSchema = z.object({
  DATABASE_URL: z.string().default('postgresql://localhost:5432/suhbatdosh'),
  JWT_SECRET: z.string().default('default-jwt-secret-key-suhbatdosh'),
  ADMIN_SECRET: z.string().default('admin-secret'),
  TELEGRAM_BOT_TOKEN: z.string().default(''),
  MINI_APP_URL: z.string().default('http://localhost:3000'),
  LIVEKIT_URL: z.string().default(''),
  LIVEKIT_API_KEY: z.string().default(''),
  LIVEKIT_API_SECRET: z.string().default(''),
  PORT: z.string().transform((val: string) => parseInt(val, 10)).default('3001'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
});

const parsedEnv = envSchema.parse(process.env);

export const appConfig = {
  databaseUrl: parsedEnv.DATABASE_URL,
  jwtSecret: parsedEnv.JWT_SECRET,
  adminSecret: parsedEnv.ADMIN_SECRET,
  telegramBotToken: parsedEnv.TELEGRAM_BOT_TOKEN,
  miniAppUrl: parsedEnv.MINI_APP_URL,
  frontendUrl: parsedEnv.MINI_APP_URL,
  livekitUrl: parsedEnv.LIVEKIT_URL,
  livekitApiKey: parsedEnv.LIVEKIT_API_KEY,
  livekitApiSecret: parsedEnv.LIVEKIT_API_SECRET,
  port: parsedEnv.PORT,
  nodeEnv: parsedEnv.NODE_ENV,
  isProduction: parsedEnv.NODE_ENV === 'production',
};

export default appConfig;
