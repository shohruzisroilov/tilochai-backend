import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import cors from 'cors';
import pino from 'pino';

import appConfig from './config/env.js';
import { initSocketIO } from './services/socketService.js';
import { createBot } from './bot.js';
import { setBotInstance } from './services/notificationService.js';
import { startEngagementScheduler } from './services/engagementService.js';
import { prisma, ensureDbSchema } from './db/prisma.js';

import { authRoutes } from './routes/authRoutes.js';
import { userRoutes } from './routes/userRoutes.js';
import { sessionRoutes } from './routes/sessionRoutes.js';
import { adminRoutes } from './routes/adminRoutes.js';
import { reviewRoutes } from './routes/reviewRoutes.js';
import { leaderboardRoutes } from './routes/leaderboardRoutes.js';
import { paymentsRoutes } from './routes/paymentsRoutes.js';
import { ieltsRoutes } from './routes/ieltsRoutes.js';
import cefrRoutes from './routes/cefrRoutes.js';
import aiPartnerRoutes from './routes/aiPartnerRoutes.js';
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

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (
        origin === 'https://suhbatdosh-admin.vercel.app' ||
        origin === 'https://suhbatdosh.vercel.app' ||
        origin === 'https://suhbatdosh.shohruzisroilov.uz' ||
        origin.endsWith('.shohruzisroilov.uz') ||
        origin.endsWith('.vercel.app') ||
        origin.includes('telegram.org') ||
        origin.includes('t.me') ||
        origin.startsWith('http://localhost:') ||
        (appConfig.frontendUrl && origin === appConfig.frontendUrl)
      ) {
        return callback(null, true);
      }
      return callback(null, true);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-secret'],
    exposedHeaders: ['Retry-After'],
  })
);

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

app.get('/health', (_req: Request, res: Response) => {
  return res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/docs/swagger.json', (_req: Request, res: Response) => {
  return res.json(swaggerDocument);
});

app.get('/docs', (_req: Request, res: Response) => {
  return res.send(getSwaggerHtml('/docs/swagger.json'));
});

app.get('/api-docs', (_req: Request, res: Response) => {
  return res.send(getSwaggerHtml('/docs/swagger.json'));
});

app.use('/auth', authRoutes);
app.use('/admin', adminRoutes);
app.use(userRoutes);
app.use(sessionRoutes);
app.use(reviewRoutes);
app.use(leaderboardRoutes);
app.use('/payments', paymentsRoutes);
app.use('/ielts', ieltsRoutes);
app.use('/cefr', cefrRoutes);
app.use('/ai-partner', aiPartnerRoutes);

app.use((req: Request, res: Response) => {
  return res.status(404).json({
    error: 'Not Found',
    message: `Route ${req.method}:${req.url} not found`,
  });
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err.statusCode === 413 || err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large' });
  }

  logger.error(err);
  return res.status(err.statusCode || err.status || 500).json({
    error: err.message || 'Internal server error',
  });
});

const server = http.createServer(app);
initSocketIO(server);

server.listen(PORT, '0.0.0.0', () => {
  logger.info(`🚀 Express backend running on http://0.0.0.0:${PORT}`);
  ensureDbSchema().catch((err: any) => logger.error(`DB schema check failed: ${err.message}`));
});

const bot = createBot();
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
            .launch()
            .then(() => logger.info('Telegram bot restarted'))
            .catch((e: any) => logger.error(`Bot retry failed: ${e.message}`));
        }, 5000);
      } else {
        logger.error(`Bot error: ${err.message}`);
      }
    });

  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));
}

async function shutdown(signal: string) {
  logger.info(`${signal} received — graceful shutdown...`);
  try {
    server.close();
    await prisma.$disconnect();
    logger.info('Server and Prisma disconnected');
    process.exit(0);
  } catch (err: any) {
    logger.error(err);
    process.exit(1);
  }
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
