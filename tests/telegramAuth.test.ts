import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { validateTelegramInitData } from '../src/middleware/telegram.js';

describe('Telegram Auth Validation (validateTelegramInitData)', () => {
  const BOT_TOKEN = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz';

  function generateValidInitData(userObj: object, authDate: number = Math.floor(Date.now() / 1000)): string {
    const userStr = JSON.stringify(userObj);
    const params = new Map<string, string>();
    params.set('auth_date', authDate.toString());
    params.set('user', userStr);
    params.set('query_id', 'AAH123456');

    const entries: string[] = [];
    for (const [key, value] of params.entries()) {
      entries.push(`${key}=${value}`);
    }
    entries.sort();
    const dataCheckString = entries.join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const hash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    return `auth_date=${authDate}&query_id=AAH123456&user=${encodeURIComponent(userStr)}&hash=${hash}`;
  }

  test('returns null if botToken is missing', () => {
    const result = validateTelegramInitData('query_id=123&hash=abc', '');
    assert.equal(result, null);
  });

  test('returns null if hash is missing in initData', () => {
    const result = validateTelegramInitData('query_id=123&user={}', BOT_TOKEN);
    assert.equal(result, null);
  });

  test('returns null if hash is invalid', () => {
    const initData = 'auth_date=1600000000&query_id=123&user={}&hash=deadbeefbadhash';
    const result = validateTelegramInitData(initData, BOT_TOKEN);
    assert.equal(result, null);
  });

  test('returns parsed user object for valid initData and signature', () => {
    const userPayload = {
      id: 99887766,
      first_name: 'Shohruz',
      last_name: 'Isroilov',
      username: 'shohruz_dev',
    };
    const initData = generateValidInitData(userPayload);
    const result = validateTelegramInitData(initData, BOT_TOKEN);

    assert.notEqual(result, null);
    assert.equal(result?.id, 99887766);
    assert.equal(result?.first_name, 'Shohruz');
    assert.equal(result?.username, 'shohruz_dev');
  });

  test('returns null if auth_date is older than 24 hours', () => {
    const userPayload = { id: 112233, first_name: 'OldUser' };
    const oldAuthDate = Math.floor(Date.now() / 1000) - (25 * 60 * 60); // 25 hours ago
    const initData = generateValidInitData(userPayload, oldAuthDate);
    const result = validateTelegramInitData(initData, BOT_TOKEN);

    assert.equal(result, null);
  });
});
