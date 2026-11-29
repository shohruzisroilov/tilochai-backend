import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasAvailableDailyQuota } from '../src/routes/lobbyRoutes.js';

describe('Lobby Connect Quota Enforcement (hasAvailableDailyQuota)', () => {
  const today = '2026-11-29';

  it('denies non-premium users with 0 remaining minutes today', () => {
    const ok = hasAvailableDailyQuota(
      { isPremium: false, dailyMinutes: 15, dailyResetAt: today, bonusMinutes: 0 },
      15,
      today
    );
    assert.equal(ok, false);
  });

  it('allows non-premium users with referral bonus minutes even after base limit', () => {
    const ok = hasAvailableDailyQuota(
      { isPremium: false, dailyMinutes: 15, dailyResetAt: today, bonusMinutes: 10 },
      15,
      today
    );
    assert.equal(ok, true);
  });

  it('resets dailyMinutes when dailyResetAt is from a previous day', () => {
    const ok = hasAvailableDailyQuota(
      { isPremium: false, dailyMinutes: 15, dailyResetAt: '2026-11-28', bonusMinutes: 0 },
      15,
      today
    );
    assert.equal(ok, true);
  });

  it('always allows premium users or unlimited dailyLimit <= 0', () => {
    assert.equal(
      hasAvailableDailyQuota(
        { isPremium: true, dailyMinutes: 999, dailyResetAt: today, bonusMinutes: 0 },
        15,
        today
      ),
      true
    );
    assert.equal(
      hasAvailableDailyQuota(
        { isPremium: false, dailyMinutes: 999, dailyResetAt: today, bonusMinutes: 0 },
        0,
        today
      ),
      true
    );
  });
});
