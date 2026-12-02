import { Request, Response, NextFunction, Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import appConfig from '../../config/env.js';
import { adminLoginLimiter } from '../../middleware/rateLimit.js';

/** How long an admin session token stays valid. Short, because it grants everything. */
const ADMIN_TOKEN_TTL = '8h';
const ADMIN_TOKEN_AUDIENCE = 'suhbatdosh-admin';

interface AdminJwtPayload {
  role: 'admin';
  aud: string;
}

/**
 * Compares two secrets in constant time.
 *
 * A plain `!==` leaks how many leading characters matched through response timing,
 * which is enough to recover a shared secret byte by byte. Both sides are hashed
 * first so the comparison length never depends on the attacker-supplied input.
 */
function secretsMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;

  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();

  return crypto.timingSafeEqual(a, b);
}

/**
 * Strips zero-width characters and wrapping quotes that survive a copy-paste out of
 * a password manager or chat client.
 */
export function cleanPastedSecret(raw: any): string {
  // Guard against undefined/arrays: `String(undefined)` used to produce the literal
  // string "undefined", which is truthy and got as far as the comparison.
  if (typeof raw !== 'string') return '';

  return raw
    .replace(/[\u200B-\u200D\uFEFF\u2060\u00AD]/g, '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}

export function signAdminToken(): string {
  return jwt.sign({ role: 'admin' }, appConfig.jwtSecret, {
    expiresIn: ADMIN_TOKEN_TTL,
    audience: ADMIN_TOKEN_AUDIENCE,
  });
}

function verifyAdminToken(token: string): boolean {
  try {
    const decoded = jwt.verify(token, appConfig.jwtSecret, {
      audience: ADMIN_TOKEN_AUDIENCE,
    }) as AdminJwtPayload;
    return decoded?.role === 'admin';
  } catch {
    return false;
  }
}

/**
 * Exchanges the long-lived admin secret for a short-lived session token.
 * Mounted BEFORE adminAuthHook so it is reachable without a token.
 */
export const adminLoginRoutes = Router();

adminLoginRoutes.post('/login', adminLoginLimiter, (req: Request, res: Response) => {
  const provided = cleanPastedSecret(req.body?.secret);
  const expected = cleanPastedSecret(appConfig.adminSecret);

  if (!secretsMatch(provided, expected)) {
    return res.status(401).json({ error: 'Invalid admin secret' });
  }

  return res.json({ token: signAdminToken(), expiresIn: ADMIN_TOKEN_TTL });
});

export function adminAuthHook(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'OPTIONS') {
    return next();
  }

  // Preferred: a short-lived session token issued by POST /admin/login.
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    if (verifyAdminToken(authHeader.slice(7).trim())) {
      return next();
    }
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // Fallback for scripts and curl: the raw secret, compared in constant time.
  const provided = cleanPastedSecret(req.headers['x-admin-secret']);
  const expected = cleanPastedSecret(appConfig.adminSecret);

  if (!secretsMatch(provided, expected)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  next();
}

export function parsePagination(query: any) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
  return { page, limit, offset: (page - 1) * limit };
}
