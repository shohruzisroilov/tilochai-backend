import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import appConfig from '../config/env.js';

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

export function authMiddleware(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: missing token' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, appConfig.jwtSecret) as JwtPayload;
    req.user = decoded;
    next();
  } catch (err: any) {
    return res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
  }
}

export const authenticate = authMiddleware;
