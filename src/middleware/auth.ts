import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import appConfig from '../config/env.js';
import { isUserBanned } from '../services/banCache.js';

export interface JwtPayload {
  userId: string;
  telegramId: number | string;
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

/**
 * Verifies the caller's session token and refuses banned accounts.
 *
 * The ban check belongs here rather than at login. A token lives for seven days, and
 * `POST /auth/telegram` is the only place that used to look at `is_banned` — so a
 * banned account kept full access to listings, reviews, chat, mock exams and the paid
 * AI routes until its token expired. Every authenticated route now sees the ban, and
 * banCache keeps that from costing a query per request.
 */
export async function authMiddleware(req: Request, res: Response, next: NextFunction) {
  // Express 4 does not await middleware, so a rejected promise escaping this function
  // would leave the request hanging until the client gave up while logging an
  // unhandled rejection. Everything below is inside one guard for that reason.
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: missing token' });
    }

    const token = authHeader.slice(7).trim();

    let decoded: JwtPayload;
    try {
      decoded = jwt.verify(token, appConfig.jwtSecret) as JwtPayload;
    } catch {
      return res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
    }

    // An admin token is signed with the same secret but carries `role`, not `userId`.
    // Without this it passed verification and left `req.user.userId` undefined, which
    // every downstream route then interpolated into SQL as a missing uuid.
    if (!decoded?.userId || typeof decoded.userId !== 'string') {
      return res.status(401).json({ error: 'Unauthorized: token is not a user session' });
    }

    if (await isUserBanned(decoded.userId)) {
      return res.status(403).json({ error: 'Account suspended', banned: true });
    }

    req.user = decoded;
    return next();
  } catch (err) {
    // Hand it to the error handler rather than swallowing it: a failure here is a bug,
    // and the caller still needs an answer.
    return next(err);
  }
}

export const authenticate = authMiddleware;
