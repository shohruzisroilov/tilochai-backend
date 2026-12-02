import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import appConfig from '../src/config/env.js';
import { authMiddleware } from '../src/middleware/auth.js';
import {
  adminAuthHook,
  cleanPastedSecret,
  signAdminToken,
} from '../src/routes/admin/adminAuth.js';
import { prisma } from '../src/db/prisma.js';
import { invalidateBanCache } from '../src/services/banCache.js';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('cleanPastedSecret', () => {
  test('returns empty string for non-string inputs', () => {
    assert.equal(cleanPastedSecret(undefined), '');
    assert.equal(cleanPastedSecret(null), '');
    assert.equal(cleanPastedSecret(12345), '');
    assert.equal(cleanPastedSecret(['secret']), '');
  });

  test('strips wrapping quotes, whitespace, and zero-width characters', () => {
    assert.equal(cleanPastedSecret('  "my-secret-key"  '), 'my-secret-key');
    assert.equal(cleanPastedSecret("'\u200Bmy-secret\uFEFF'"), 'my-secret');
    assert.equal(cleanPastedSecret('`token\u200Dvalue`'), 'tokenvalue');
  });
});

describe('adminAuthHook', () => {
  test('allows OPTIONS preflight requests', () => {
    const req: any = { method: 'OPTIONS', headers: {} };
    const res = createMockRes();
    let called = false;
    adminAuthHook(req, res, () => { called = true; });
    assert.equal(called, true);
  });

  test('accepts matching x-admin-secret even with pasted quotes/whitespace', () => {
    const req: any = {
      method: 'GET',
      headers: { 'x-admin-secret': ` "${appConfig.adminSecret}\u200B" ` },
    };
    const res = createMockRes();
    let called = false;
    adminAuthHook(req, res, () => { called = true; });
    assert.equal(called, true);
  });

  test('rejects wrong or missing x-admin-secret with 401', () => {
    for (const secret of [undefined, '', 'wrong-secret', appConfig.adminSecret + 'x']) {
      const req: any = {
        method: 'GET',
        headers: secret === undefined ? {} : { 'x-admin-secret': secret },
      };
      const res = createMockRes();
      let called = false;
      adminAuthHook(req, res, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res.statusCode, 401);
    }
  });

  test('accepts Bearer admin JWT from signAdminToken', () => {
    const token = signAdminToken();
    const req: any = {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
    };
    const res = createMockRes();
    let called = false;
    adminAuthHook(req, res, () => { called = true; });
    assert.equal(called, true);
  });

  test('rejects a user session JWT on adminAuthHook', () => {
    const userToken = jwt.sign(
      { userId: '00000000-0000-0000-0000-000000000001', telegramId: '12345' },
      appConfig.jwtSecret,
      { expiresIn: '1h' }
    );
    const req: any = {
      method: 'GET',
      headers: { authorization: `Bearer ${userToken}` },
    };
    const res = createMockRes();
    let called = false;
    adminAuthHook(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 401);
  });
});

describe('authMiddleware', () => {
  test('rejects missing or non-Bearer authorization header', async () => {
    for (const headers of [{}, { authorization: 'Basic abc' }]) {
      const req: any = { headers };
      const res = createMockRes();
      let called = false;
      await authMiddleware(req, res, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res.statusCode, 401);
    }
  });

  test('rejects invalid or expired JWT', async () => {
    const expired = jwt.sign(
      { userId: '00000000-0000-0000-0000-000000000001', telegramId: '123' },
      appConfig.jwtSecret,
      { expiresIn: -10 }
    );
    for (const token of ['not-a-jwt', expired]) {
      const req: any = { headers: { authorization: `Bearer ${token}` } };
      const res = createMockRes();
      let called = false;
      await authMiddleware(req, res, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res.statusCode, 401);
    }
  });

  test('rejects an admin JWT on user authMiddleware', async () => {
    const adminToken = signAdminToken();
    const req: any = { headers: { authorization: `Bearer ${adminToken}` } };
    const res = createMockRes();
    let called = false;
    await authMiddleware(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body?.error, 'Unauthorized: token is not a user session');
  });

  test('allows non-banned user JWT and attaches req.user', async () => {
    const userId = '00000000-0000-0000-0000-000000000002';
    invalidateBanCache(userId);
    const originalUser = prisma.user;
    (prisma as any).user = { findUnique: async () => ({ isBanned: false }) };

    try {
      const token = jwt.sign({ userId, telegramId: '999' }, appConfig.jwtSecret, { expiresIn: '1h' });
      const req: any = { headers: { authorization: `Bearer ${token}` } };
      const res = createMockRes();
      let called = false;
      await authMiddleware(req, res, () => { called = true; });
      assert.equal(called, true);
      assert.equal(req.user?.userId, userId);
    } finally {
      (prisma as any).user = originalUser;
      invalidateBanCache(userId);
    }
  });

  test('blocks banned user JWT with 403', async () => {
    const userId = '00000000-0000-0000-0000-000000000003';
    invalidateBanCache(userId);
    const originalUser = prisma.user;
    (prisma as any).user = { findUnique: async () => ({ isBanned: true }) };

    try {
      const token = jwt.sign({ userId, telegramId: '888' }, appConfig.jwtSecret, { expiresIn: '1h' });
      const req: any = { headers: { authorization: `Bearer ${token}` } };
      const res = createMockRes();
      let called = false;
      await authMiddleware(req, res, () => { called = true; });
      assert.equal(called, false);
      assert.equal(res.statusCode, 403);
      assert.equal(res.body?.banned, true);
    } finally {
      (prisma as any).user = originalUser;
      invalidateBanCache(userId);
    }
  });
});
