import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { parseInitData, validateTelegramInitData } from '../src/middleware/telegram.js';
import appConfig from '../src/config/env.js';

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

  test('returns null once auth_date is past the configured window', () => {
    const userPayload = { id: 112233, first_name: 'OldUser' };
    const tooOld = Math.floor(Date.now() / 1000) - (appConfig.initDataMaxAgeSeconds + 3600);
    const initData = generateValidInitData(userPayload, tooOld);

    assert.equal(validateTelegramInitData(initData, BOT_TOKEN), null);
  });

  test('accepts a launch from inside the window', () => {
    // The window exists so a mini app Telegram resumed from the background still
    // signs in; anything comfortably inside it has to pass.
    const userPayload = { id: 445566, first_name: 'Resumed' };
    const stillValid = Math.floor(Date.now() / 1000) - (appConfig.initDataMaxAgeSeconds - 3600);
    const initData = generateValidInitData(userPayload, stillValid);

    assert.equal(validateTelegramInitData(initData, BOT_TOKEN)?.id, 445566);
  });

  describe('parseInitData reasons', () => {
    test('tells an expired launch apart from a forged one', () => {
      // The app shows a different screen for each: "reopen the app" against an
      // expired one, a sign-in failure against anything unsigned. Reporting a
      // forgery as merely expired would also make the code a way of probing which
      // fakes are close.
      const tooOld = Math.floor(Date.now() / 1000) - (appConfig.initDataMaxAgeSeconds + 60);
      const expired = parseInitData(generateValidInitData({ id: 1 }, tooOld), BOT_TOKEN);
      assert.equal(expired.ok, false);
      assert.equal(expired.ok === false && expired.reason, 'expired');

      const forged = parseInitData('auth_date=1600000000&user={}&hash=deadbeef', BOT_TOKEN);
      assert.equal(forged.ok, false);
      assert.equal(forged.ok === false && forged.reason, 'bad_hash');
    });

    test('reports a missing bot token as configuration, not as a bad launch', () => {
      const result = parseInitData(generateValidInitData({ id: 1 }), '');
      assert.equal(result.ok === false && result.reason, 'no_token');
    });

    test('rejects an auth_date far in the future', () => {
      // Clocks that disagree this badly make the age meaningless in both directions.
      const ahead = Math.floor(Date.now() / 1000) + 3600;
      const result = parseInitData(generateValidInitData({ id: 1 }, ahead), BOT_TOKEN);
      assert.equal(result.ok === false && result.reason, 'expired');
    });

    test('carries the age back, so the reason can be logged with a number', () => {
      const result = parseInitData(generateValidInitData({ id: 7 }), BOT_TOKEN);
      assert.equal(result.ok, true);
      assert.ok(result.ok === true && result.ageSeconds < 5);
    });
  });
});
