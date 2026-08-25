import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { canPair, findAllPairs, MatchableSocket } from '../src/services/matchingService.js';

describe('Matching Service', () => {
  test('canPair checks gender preference and blocked list', () => {
    const userA: MatchableSocket = {
      userId: 'u1',
      blockedSet: new Set(['u3']),
      matchingUser: { gender: 'male', partnerPref: 'female', level: 2 },
    };
    const userB: MatchableSocket = {
      userId: 'u2',
      blockedSet: new Set(),
      matchingUser: { gender: 'female', partnerPref: 'male', level: 2 },
    };
    const userC: MatchableSocket = {
      userId: 'u3',
      blockedSet: new Set(),
      matchingUser: { gender: 'female', partnerPref: 'any', level: 2 },
    };

    assert.equal(canPair(userA, userB), true);
    assert.equal(canPair(userA, userC), false); // u3 is blocked by u1
  });

  test('findAllPairs pairs users according to level and preferences', () => {
    const waiting: MatchableSocket[] = [
      { userId: 'u1', isWaiting: true, matchingUser: { gender: 'male', partnerPref: 'any', level: 2 } },
      { userId: 'u2', isWaiting: true, matchingUser: { gender: 'female', partnerPref: 'any', level: 2 } },
      { userId: 'u3', isWaiting: true, matchingUser: { gender: 'male', partnerPref: 'any', level: 5 } },
    ];

    const pairs = findAllPairs(waiting);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0][0].userId, 'u1');
    assert.equal(pairs[0][1].userId, 'u2');
  });
});
