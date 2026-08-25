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
        premium_until: new Date('2026-09-01'),
        referral_code: 'ref123',
        referral_count: 5,
        match_pings_enabled: true,
        reminders_enabled: false,
        created_at: new Date('2026-01-01'),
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
