import rateLimit, { Options } from 'express-rate-limit';
import { Request, Response } from 'express';
import appConfig from '../config/env.js';

/**
 * Rate limits are keyed by authenticated user when we have one, and by IP otherwise.
 * Behind nginx/Cloudflare the app sees a single upstream IP, so a user-scoped key is
 * what actually separates callers on the authenticated routes.
 */
function keyFor(req: Request): string {
  const userId = req.user?.userId;
  if (userId) return `u:${userId}`;
  return `ip:${req.ip ?? 'unknown'}`;
}

function makeLimiter(overrides: Partial<Options>) {
  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: keyFor,
    // Never rate-limit the local dev loop; it makes hot-reload testing unusable.
    skip: () => !appConfig.isProduction && process.env.RATE_LIMIT_IN_DEV !== '1',
    handler: (_req: Request, res: Response) => {
      res.status(429).json({ error: 'Too many requests — please slow down and try again.' });
    },
    ...overrides,
  });
}

/** Login/auth surface: strict, since this is what a credential guesser hits. */
export const authLimiter = makeLimiter({
  windowMs: 5 * 60 * 1000,
  limit: 30,
});

/** Admin surface: the admin secret is a single shared credential, so keep it tight. */
export const adminLimiter = makeLimiter({
  windowMs: 5 * 60 * 1000,
  limit: 100,
});

/** Admin login specifically — the brute-force target. */
export const adminLoginLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 10,
});

/**
 * Paid/expensive upstream calls (OpenAI chat, Whisper, TTS).
 *
 * Raised from 20 when the AI partner became a chat rather than a call. A spoken turn
 * is now two requests (transcribe, then the streamed reply) instead of one, and the
 * history list adds cheap reads on top, so a normal fast conversation was reaching a
 * ceiling meant to stop abuse. The expensive calls themselves are still bounded by the
 * daily free-minutes quota, which is what actually caps spend.
 */
export const aiLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 45,
});

/**
 * Everything else — a wide backstop, not a real throttle.
 *
 * This one runs before any route knows who is asking, so it can only key on the IP.
 * Under the CGNAT the Uzbek mobile networks use, one address can carry thousands of
 * subscribers, so the ceiling has to be high enough that ordinary shared traffic never
 * reaches it. The per-user limiters are what actually throttle.
 */
export const globalLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 1000,
});

/** Writes that create rows on someone else's behalf (reports, blocks, reviews). */
export const writeLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 30,
});
