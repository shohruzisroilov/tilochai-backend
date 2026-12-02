// Birinchi import bo'lishi shart (instrument.ts izohiga qara).
import { Sentry, sentryEnabled } from './instrument.js';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import pino from 'pino';

import appConfig from './config/env.js';
import { globalLimiter, authLimiter, authIpLimiter, adminLimiter } from './middleware/rateLimit.js';
import { compress } from './middleware/compress.js';
import { isOriginAllowed } from './config/cors.js';
import { primeSettingsCache } from './services/settingsService.js';
import { initSocketIO, getIO } from './services/socketService.js';
import { createBot } from './bot.js';
import { setBotInstance } from './services/notificationService.js';
import { startEngagementScheduler } from './services/engagementService.js';
import { startPremiumExpiryScheduler } from './services/premiumExpiry.js';
import { prisma, ensureDbSchema } from './db/prisma.js';

import { authRoutes } from './routes/authRoutes.js';
import { userRoutes } from './routes/userRoutes.js';
import { sessionRoutes } from './routes/sessionRoutes.js';
import { adminRoutes } from './routes/adminRoutes.js';
import { reviewRoutes } from './routes/reviewRoutes.js';
import { publicRoutes } from './routes/publicRoutes.js';
import { leaderboardRoutes } from './routes/leaderboardRoutes.js';
import { partnerListingRoutes } from './routes/partnerListingRoutes.js';
import friendRoutes from './routes/friendRoutes.js';
import lobbyRoutes from './routes/lobbyRoutes.js';
import { swaggerDocument, getSwaggerHtml } from './docs/swagger.js';

const PORT = appConfig.port;

const logger = pino({
  level: appConfig.isProduction ? 'info' : 'debug',
  transport: appConfig.isProduction
    ? undefined
    : {
        target: 'pino-pretty',
        options: {
          translateTime: 'HH:MM:ss Z',
          ignore: 'pid,hostname',
        },
      },
});

const app = express();

// nginx sits in front in production; without this every request looks like it came
// from 127.0.0.1 and the rate limiters would share one bucket across all users.
app.set('trust proxy', 1);

app.use(
  cors({
    origin: (origin, callback) => {
      // Non-browser callers (curl, the Telegram webhook, health checks) send no Origin.
      if (!origin) return callback(null, true);
      if (isOriginAllowed(origin)) return callback(null, true);
      logger.warn(`CORS blocked origin: ${origin}`);
      return callback(null, false);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-secret'],
    exposedHeaders: ['Retry-After'],
  })
);

app.use(
  helmet({
    // The mini app is loaded inside Telegram's webview and the API serves JSON,
    // so a page-level CSP would only affect /docs. Keep the transport and
    // sniffing protections, drop the cross-origin isolation that breaks the
    // Swagger UI's CDN assets.
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: appConfig.isProduction
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
  })
);

// 20mb applied to every route was a memory-exhaustion surface: the global limiter
// allows 1000 requests a minute from one address, and each could have carried 20mb of
// JSON the server had to buffer and parse before any handler saw it. Nothing here
// needs that. Recorded answers arrive as `audio/*` through express.raw, which carries
// its own limit; the one JSON route that takes a clip (POST /ai-partner/chat, base64)
// declares its own larger ceiling at the route.
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

app.use(globalLimiter);
app.use(compress);

app.get('/health', async (_req: Request, res: Response) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return res.json({ status: 'ok', timestamp: new Date().toISOString(), version: '1.0.1' });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Health check DB ping failed');
    return res.status(503).json({
      status: 'error',
      timestamp: new Date().toISOString(),
      version: '1.0.1',
      error: 'Database unreachable',
    });
  }
});

/**
 * API docs are a development tool, not a public page.
 *
 * The spec enumerates every admin endpoint — ban, broadcast, settings, premium grants —
 * along with the header each expects, which is a map of the attack surface handed to
 * anyone who opens the URL. It stays on in development, and on a production host only
 * when someone deliberately sets ENABLE_PUBLIC_DOCS=1.
 */
const docsEnabled = !appConfig.isProduction || process.env.ENABLE_PUBLIC_DOCS === '1';

if (docsEnabled) {
  app.get('/docs/swagger.json', (_req: Request, res: Response) => {
    return res.json(swaggerDocument);
  });

  const serveDocs = (_req: Request, res: Response) =>
    res.send(getSwaggerHtml('/docs/swagger.json'));

  app.get('/docs', serveDocs);
  app.get('/api-docs', serveDocs);

  if (appConfig.isProduction) {
    logger.warn('API docs are served publicly because ENABLE_PUBLIC_DOCS=1');
  }
}

app.use('/auth', authIpLimiter, authLimiter, authRoutes);
app.use('/admin', adminLimiter, adminRoutes);
// Ochiq (tokensiz) marshrutlar userRoutes'dan oldin: u keyingi hamma narsadan token talab qiladi.
app.use(publicRoutes);
app.use(reviewRoutes);
app.use(userRoutes);
app.use(sessionRoutes);
app.use(leaderboardRoutes);
app.use('/listings', partnerListingRoutes);
app.use(friendRoutes);
app.use(lobbyRoutes);

app.use((req: Request, res: Response) => {
  return res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method}:${req.url} not found`,
  });
});

// Sentry'ga yuborib, so'ng o'zimizning javob beruvchimizga uzatadi.
if (sentryEnabled) Sentry.setupExpressErrorHandler(app);

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err.statusCode === 413 || err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }

  logger.error(err);
  const status = err.statusCode || err.status || 500;
  const message =
    appConfig.isProduction && status === 500
      ? 'An unexpected error occurred'
      : err.message || 'Internal server error';

  return res.status(status).json({
    error: message,
  });
});

const server = http.createServer(app);
initSocketIO(server);

let bot: ReturnType<typeof createBot> = null;

async function startServer() {
  try {
    await ensureDbSchema();
    // Warm the settings cache before serving traffic, so the first requests read
    // real values instead of the hardcoded defaults in getSettingIntSync.
    await primeSettingsCache();
  } catch (err: any) {
    logger.error(`DB schema check failed: ${err.message}`);
  }

  server.listen(PORT, '0.0.0.0', () => {
    logger.info(`🚀 Express backend running on http://0.0.0.0:${PORT}`);
  });

  // Bot'dan mustaqil: bot tokeni bo'lmasa ham Premium muddati tugashi kerak.
  startPremiumExpiryScheduler();

  bot = createBot();
  if (bot) {
    setBotInstance(bot);
    startEngagementScheduler();

    bot
      .launch()
      .then(() => logger.info('Telegram bot started'))
      .catch((err: any) => {
        if (err?.response?.error_code === 409) {
          logger.warn('Bot 409 Conflict — retrying in 5s...');
          setTimeout(() => {
            bot
              ?.launch()
              .then(() => logger.info('Telegram bot restarted'))
              .catch((e: any) => logger.error(`Bot retry failed: ${e.message}`));
          }, 5000);
        } else {
          logger.error(`Bot error: ${err.message}`);
        }
      });
  }
}

startServer().catch((err: any) => {
  logger.error({ err }, 'Fatal startup error');
  process.exit(1);
});

let shuttingDown = false;

/**
 * Single shutdown path per signal. The previous code registered two independent
 * `process.once` listeners, so `process.exit(0)` could fire before the bot had
 * finished stopping.
 */
async function shutdown(signal: string, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info(`${signal} received — graceful shutdown...`);

  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out after 10s — forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    if (bot) {
      try {
        bot.stop(signal);
      } catch (err: any) {
        logger.warn(`Bot stop failed: ${err?.message}`);
      }
    }

    await new Promise<void>((resolve) => {
      const io = getIO();
      if (io) {
        io.close(() => resolve());
      } else {
        server.close(() => resolve());
      }
    });
    await prisma.$disconnect();

    logger.info('Server and Prisma disconnected');
    clearTimeout(forceExit);
    process.exit(exitCode);
  } catch (err: any) {
    logger.error(err);
    clearTimeout(forceExit);
    process.exit(1);
  }
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

// Without these a single unhandled rejection takes the whole process down with no
// diagnostic, and on Node 18+ an unhandled rejection is fatal by default.
process.on('unhandledRejection', (reason: any) => {
  if (sentryEnabled) Sentry.captureException(reason);
  logger.error({ err: reason }, 'Unhandled promise rejection — continuing');
});

process.on('uncaughtException', (err: Error) => {
  if (sentryEnabled) Sentry.captureException(err);
  logger.error({ err }, 'Uncaught exception — shutting down');
  // Server yopilishidan oldin xato Sentry'ga yetib borsin (ko'pi bilan 2 soniya kutiladi).
  if (sentryEnabled) {
    Sentry.flush(2000).finally(() => shutdown('uncaughtException', 1));
    return;
  }
  shutdown('uncaughtException', 1);
});
