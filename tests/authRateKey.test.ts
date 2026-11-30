import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { authKeyFor } from '../src/middleware/rateLimit.js';

const req = (initData: unknown, ip = '10.0.0.1') => ({ body: { initData }, ip }) as any;
const tg = (user: object) => `query_id=x&user=${encodeURIComponent(JSON.stringify(user))}&hash=abc`;

describe('authKeyFor', () => {
  test('bitta IP ortidagi turli Telegram hisoblari alohida kalit oladi', () => {
    assert.equal(authKeyFor(req(tg({ id: 111 }))), 'tg:111');
    assert.equal(authKeyFor(req(tg({ id: 222 }))), 'tg:222');
  });

  test("initData bo'lmasa yoki buzilgan bo'lsa IP'ga qaytadi", () => {
    assert.equal(authKeyFor(req(undefined)), 'ip:10.0.0.1');
    assert.equal(authKeyFor(req('user=%7Bbuzilgan')), 'ip:10.0.0.1');
    assert.equal(authKeyFor(req(tg({ id: -5 }))), 'ip:10.0.0.1');
  });

  test('lokal test login o\'z kalitini oladi', () => {
    assert.equal(authKeyFor(req('test:7')), 'tg:test:7');
  });
});
