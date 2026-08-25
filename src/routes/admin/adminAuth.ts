import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import appConfig from '../../config/env.js';

const ADMIN_SECRET = appConfig.adminSecret;

export function adminAuthHook(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'OPTIONS') {
    return next();
  }
  const secret = cleanPastedSecret(req.headers['x-admin-secret']);
  const targetSecret = cleanPastedSecret(appConfig.adminSecret);

  if (!secret || secret !== targetSecret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

export function parsePagination(query: any) {
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
  return { page, limit, offset: (page - 1) * limit };
}

export function cleanPastedSecret(raw: any) {
  return String(raw)
    .replace(/[​-‍﻿⁠­]/g, '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}
