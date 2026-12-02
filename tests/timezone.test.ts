import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { tashkentToday, dateToString } from '../src/utils/timezone.js';

describe('timezone utilities', () => {
  describe('tashkentToday', () => {
    test('returns YYYY-MM-DD in Asia/Tashkent', () => {
      const today = tashkentToday();
      assert.match(today, /^\d{4}-\d{2}-\d{2}$/);

      const expected = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Tashkent',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      assert.equal(today, expected);
    });
  });

  describe('dateToString', () => {
    test('returns null for falsy values', () => {
      assert.equal(dateToString(null), null);
      assert.equal(dateToString(undefined), null);
      assert.equal(dateToString(''), null);
    });

    test('preserves plain YYYY-MM-DD strings and ISO prefixes without timezone shift', () => {
      assert.equal(dateToString('2026-05-01'), '2026-05-01');
      assert.equal(dateToString('2026-05-01T23:30:00.000Z'), '2026-05-01');
    });

    test('treats UTC midnight Date objects as calendar DATE values', () => {
      const d = new Date('2026-05-01T00:00:00.000Z');
      assert.equal(dateToString(d), '2026-05-01');
    });

    test('converts non-midnight Date timestamps to Asia/Tashkent calendar date (UTC+5)', () => {
      // 18:59 UTC is 23:59 in Tashkent (same day)
      assert.equal(dateToString(new Date('2026-05-01T18:59:59.000Z')), '2026-05-01');
      // 19:00 UTC is 00:00 next day in Tashkent
      assert.equal(dateToString(new Date('2026-05-01T19:00:00.000Z')), '2026-05-02');
    });

    test('parses non-ISO date strings via Date when valid', () => {
      const result = dateToString('May 1, 2026 20:00:00 GMT+0000');
      assert.equal(result, '2026-05-02');
    });
  });
});
