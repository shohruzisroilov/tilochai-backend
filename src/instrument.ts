import { config } from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import * as Sentry from '@sentry/node';

// Load .env before reading SENTRY_DSN / NODE_ENV while preserving process-level NODE_ENV.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const processNodeEnv = process.env.NODE_ENV;
config({ path: join(__dirname, '..', '.env'), override: true });
if (processNodeEnv) {
  process.env.NODE_ENV = processNodeEnv;
}

/**
 * Xatolarni kuzatish (Sentry). server.ts dagi birinchi import: SDK Express va http'ni boshqa
 * modullardan oldin ulashi kerak. SENTRY_DSN berilmasa o'chiq, hech narsa yuborilmaydi.
 *
 * Maxfiylik: so'rov body'sida Telegram initData (imzolangan foydalanuvchi ma'lumoti), header'da
 * JWT bor. Ular Sentry'ga ketmasin: Authorization, cookie, body va query olib tashlanadi.
 */
export const sentryEnabled = Boolean(process.env.SENTRY_DSN);

if (sentryEnabled) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    release: process.env.SENTRY_RELEASE || undefined,
    tracesSampleRate: 0,
    initialScope: { tags: { app: 'tiloch-backend' } },
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        delete event.request.query_string;
        if (event.request.headers) {
          for (const h of Object.keys(event.request.headers)) {
            if (/^(authorization|cookie|x-admin-secret|x-telegram-init-data)$/i.test(h)) delete event.request.headers[h];
          }
        }
      }
      return event;
    },
  });
}

export { Sentry };
