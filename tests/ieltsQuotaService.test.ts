import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { quota, UserQuotaInfo } from '../src/services/ieltsQuotaService.js';

describe('IELTS Quota Service', () => {
  test('calculates remaining quota for free user', async () => {
    const freeUser: UserQuotaInfo = {
      id: 'u1',
      isBanned: false,
      isPremium: false,
      premiumUntil: null,
      ieltsTrialUsed: 1,
      usedToday: 0,
    };

    const res = await quota(freeUser);
    assert.equal(res.lifetime, true);
    assert.ok(res.remaining >= 0);
  });

  test('calculates remaining quota for premium user', async () => {
    const premiumUser: UserQuotaInfo = {
      id: 'u2',
      isBanned: false,
      isPremium: true,
      premiumUntil: new Date(Date.now() + 86400000),
      ieltsTrialUsed: 5,
      usedToday: 2,
    };

    const res = await quota(premiumUser);
    assert.equal(res.lifetime, false);
    assert.ok(res.remaining >= 0);
  });
});
