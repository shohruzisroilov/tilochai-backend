import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { allowChatMessage, CHAT_MAX_IN_WINDOW, CHAT_WINDOW_MS } from '../src/services/chatThrottle.js';
import { findAllPairs, MatchableSocket } from '../src/services/matchingService.js';

describe('chatThrottle', () => {
  test('oynada chegaragacha ruxsat, keyin rad, oyna o\'tgach yana ruxsat', () => {
    const times: number[] = [];
    const t0 = 1_000_000;
    for (let i = 0; i < CHAT_MAX_IN_WINDOW; i++) assert.equal(allowChatMessage(times, t0 + i), true);
    assert.equal(allowChatMessage(times, t0 + 100), false);
    assert.equal(allowChatMessage(times, t0 + CHAT_WINDOW_MS + CHAT_MAX_IN_WINDOW), true);
  });
});

describe('findAllPairs lastMatchingUser', () => {
  test('juftlanganda filtrlar lastMatchingUser ga saqlanadi', () => {
    const prefA = { gender: 'female', partnerPref: 'female', level: 2, minLevel: 1, maxLevel: 3 };
    const waiting: MatchableSocket[] = [
      { userId: 'a', isWaiting: true, matchingUser: prefA },
      { userId: 'b', isWaiting: true, matchingUser: { gender: 'female', partnerPref: 'any', level: 2 } },
    ];
    const pairs = findAllPairs(waiting);
    assert.equal(pairs.length, 1);
    assert.equal(waiting[0].matchingUser, null);
    assert.deepEqual(waiting[0].lastMatchingUser, prefA);
  });
});
