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

/** Paid/expensive upstream calls (OpenAI chat, Whisper, TTS). */
export const aiLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 20,
});

/** Everything else — a wide backstop, not a real throttle. */
export const globalLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 300,
});

/** Writes that create rows on someone else's behalf (reports, blocks, reviews). */
export const writeLimiter = makeLimiter({
  windowMs: 60 * 1000,
  limit: 30,
});
