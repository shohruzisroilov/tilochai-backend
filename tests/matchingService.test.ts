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
  test('findAllPairs pairs a premium user before a free one competing for the same partner', () => {
    // u1 and u3 have blocked each other, so neither can pair with the other and both
    // want the one partner left. u1 joined first; u3 is paying for priority.
    const waiting: MatchableSocket[] = [
      {
        userId: 'u1',
        isWaiting: true,
        blockedSet: new Set(['u3']),
        matchingUser: { gender: 'male', partnerPref: 'any', level: 2 },
      },
      {
        userId: 'u2',
        isWaiting: true,
        blockedSet: new Set(),
        matchingUser: { gender: 'female', partnerPref: 'any', level: 2 },
      },
      {
        userId: 'u3',
        isWaiting: true,
        blockedSet: new Set(['u1']),
        matchingUser: { gender: 'male', partnerPref: 'any', level: 2, isPremium: true },
      },
    ];

    const pairs = findAllPairs(waiting);
    assert.equal(pairs.length, 1);

    const matched = [pairs[0][0].userId, pairs[0][1].userId].sort();
    assert.deepEqual(matched, ['u2', 'u3'], 'the premium user should get the partner');
  });

  test('findAllPairs keeps arrival order among users of the same tier', () => {
    // Nobody is premium, so the queue must behave exactly as it did before.
    const waiting: MatchableSocket[] = [
      { userId: 'u1', isWaiting: true, matchingUser: { gender: 'male', partnerPref: 'any', level: 2 } },
      { userId: 'u2', isWaiting: true, matchingUser: { gender: 'female', partnerPref: 'any', level: 2 } },
      { userId: 'u3', isWaiting: true, matchingUser: { gender: 'female', partnerPref: 'any', level: 2 } },
    ];

    const pairs = findAllPairs(waiting);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0][0].userId, 'u1');
    assert.equal(pairs[0][1].userId, 'u2');
  });

  test('findAllPairs does not reorder the array it was given', () => {
    // The caller's queue is live state that other code reads for "who is next".
    const waiting: MatchableSocket[] = [
      { userId: 'u1', isWaiting: true, matchingUser: { gender: 'male', partnerPref: 'any', level: 2 } },
      { userId: 'u2', isWaiting: true, matchingUser: { gender: 'female', partnerPref: 'any', level: 5, isPremium: true } },
    ];

    findAllPairs(waiting);
    assert.deepEqual(waiting.map((w) => w.userId), ['u1', 'u2']);
  });
});
