import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { generateReferralCode, buildReferralLink, DAYS_PER_REFERRAL, MINUTES_PER_REFERRAL } from '../src/services/referralService.js';

describe('Referral Service', () => {
  describe('generateReferralCode', () => {
    test('generates a 12-character hex referral code', () => {
      const code1 = generateReferralCode();
      const code2 = generateReferralCode();

      assert.equal(code1.length, 12);
      assert.equal(code2.length, 12);
      assert.notEqual(code1, code2);
      assert.match(code1, /^[0-9a-f]{12}$/);
    });
  });

  describe('buildReferralLink', () => {
    test('returns null if referral code is null or empty', async () => {
      const link = await buildReferralLink(null);
      assert.equal(link, null);
    });

    test('returns null if bot is not initialized', async () => {
      const link = await buildReferralLink('ref123456');
      // When bot is null in test environment without TELEGRAM_BOT_TOKEN
      assert.equal(link, null);
    });
  });

  describe('referral bonus constants', () => {
    test('is set to 15 minutes per referral', () => {
      assert.equal(DAYS_PER_REFERRAL, 0);
      assert.equal(MINUTES_PER_REFERRAL, 15);
    });
  });
});
