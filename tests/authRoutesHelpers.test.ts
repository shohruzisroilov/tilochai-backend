import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getDailyResetDateString, sanitizeUser } from '../src/routes/authRoutes.js';

describe('Auth Routes Helpers', () => {
  describe('getDailyResetDateString', () => {
    test('returns null for null or undefined input', () => {
      assert.equal(getDailyResetDateString(null), null);
      assert.equal(getDailyResetDateString(undefined), null);
    });

    test('formats Date object into YYYY-MM-DD', () => {
      const date = new Date(2026, 7, 25); // Aug 25, 2026
      const result = getDailyResetDateString(date);
      assert.match(result!, /^\d{4}-\d{2}-\d{2}$/);
    });

    test('extracts date string from YYYY-MM-DD string or ISO string', () => {
      assert.equal(getDailyResetDateString('2026-08-25T14:30:00.000Z'), '2026-08-25');
      assert.equal(getDailyResetDateString('2026-08-25'), '2026-08-25');
    });
  });

  describe('sanitizeUser', () => {
    /**
     * Dates here are always relative to now.
     *
     * A hardcoded `premium_until` turns the suite into a time bomb: the day it goes
     * past, `isPremium` legitimately flips to false and the assertion fails on a
     * change nobody made. CI gates the deploy on this suite, so a stale literal here
     * blocks every release.
     */
    const daysFromNow = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    test('transforms user model into safe client DTO', () => {
      const todayStr = new Date().toISOString().slice(0, 10);
      const rawUser = {
        id: 'usr-123',
        display_name: 'Shohruz',
        username: 'shohruz',
        avatar_url: 'https://example.com/avatar.jpg',
        native_lang: 'uz',
        learning_lang: 'en',
        level: 4,
        gender: 'male',
        is_online: true,
        is_premium: true,
        daily_minutes: 15,
        daily_reset_at: todayStr,
        premium_until: daysFromNow(30),
        referral_code: 'ref123',
        referral_count: 5,
        match_pings_enabled: true,
        reminders_enabled: false,
        created_at: daysFromNow(-250),
        has_onboarded: true,
      };

      const sanitized = sanitizeUser(rawUser);

      assert.equal(sanitized.id, 'usr-123');
      assert.equal(sanitized.displayName, 'Shohruz');
      assert.equal(sanitized.nativeLang, 'uz');
      assert.equal(sanitized.learningLang, 'en');
      assert.equal(sanitized.level, 4);
      assert.equal(sanitized.gender, 'male');
      assert.equal(sanitized.isOnline, true);
      assert.equal(sanitized.isPremium, true);
      assert.equal(sanitized.dailyMinutes, 15);
      assert.equal(sanitized.referralCode, 'ref123');
      assert.equal(sanitized.referralCount, 5);
      assert.equal(sanitized.remindersEnabled, false);
      assert.equal(sanitized.hasOnboarded, true);
    });

    test('reports an elapsed premium_until as no longer premium', () => {
      const sanitized = sanitizeUser({
        id: 'usr-789',
        is_premium: true,
        premium_until: daysFromNow(-1),
      });

      assert.equal(sanitized.isPremium, false);
      // A lapsed subscriber is back on the free allowance, not on the unlimited one.
      assert.ok(sanitized.dailyLimit > 0);
    });

    test('keeps premium active while premium_until is still in the future', () => {
      const sanitized = sanitizeUser({
        id: 'usr-790',
        is_premium: true,
        premium_until: daysFromNow(1),
      });

      assert.equal(sanitized.isPremium, true);
      // 0 is the sentinel for "no daily cap".
      assert.equal(sanitized.dailyLimit, 0);
    });

    test('resets dailyMinutes to 0 if reset date is not today', () => {
      const rawUser = {
        id: 'usr-456',
        daily_minutes: 30,
        daily_reset_at: '2020-01-01',
      };

      const sanitized = sanitizeUser(rawUser);
      assert.equal(sanitized.dailyMinutes, 0);
    });
  });
});
