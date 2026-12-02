import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { canPair, findAllPairs, MatchableSocket } from '../src/services/matchingService.js';

describe('Matching Service', () => {
  test('top-rated filter needs a rated partner with a high enough 👍 share', () => {
    const seeker: MatchableSocket = { userId: 's1', matchingUser: { level: 3, minPositivePct: 90, positivePct: null } };
    const great: MatchableSocket = { userId: 's2', matchingUser: { level: 3, positivePct: 95 } };
    const meh: MatchableSocket = { userId: 's3', matchingUser: { level: 3, positivePct: 60 } };
    const unrated: MatchableSocket = { userId: 's4', matchingUser: { level: 3, positivePct: null } };
    assert.equal(canPair(seeker, great), true);
    assert.equal(canPair(seeker, meh), false);
    assert.equal(canPair(seeker, unrated), false);
    assert.equal(canPair(great, meh), true); // nobody asked for top rated
  });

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

  test('isLanguageCompatible validates same target language and mutual exchange', () => {
    // Both learning English
    assert.equal(
      canPair(
        { userId: '1', matchingUser: { learningLang: 'en', nativeLang: 'uz' } },
        { userId: '2', matchingUser: { learningLang: 'en', nativeLang: 'ru' } }
      ),
      true
    );

    // Mutual exchange: 1 learning Russian (native Uzbek), 2 learning Uzbek (native Russian)
    assert.equal(
      findAllPairs([
        { userId: '1', isWaiting: true, matchingUser: { learningLang: 'ru', nativeLang: 'uz', level: 2 } },
        { userId: '2', isWaiting: true, matchingUser: { learningLang: 'uz', nativeLang: 'ru', level: 2 } },
      ]).length,
      1
    );

    // Incompatible: 1 learning French, 2 learning English (different targets and not mutual exchange)
    assert.equal(
      findAllPairs([
        { userId: '1', isWaiting: true, matchingUser: { learningLang: 'fr', nativeLang: 'uz', level: 2 } },
        { userId: '2', isWaiting: true, matchingUser: { learningLang: 'en', nativeLang: 'uz', level: 2 } },
      ]).length,
      0
    );
  });

  test('findAllPairs deprioritizes recent partner when a fresh compatible partner is available', () => {
    const waiting: MatchableSocket[] = [
      {
        userId: 'u1',
        isWaiting: true,
        matchingUser: {
          level: 2,
          learningLang: 'en',
          recentPartnerIds: new Set(['u2']), // u1 recently talked with u2
        },
      },
      {
        userId: 'u2',
        isWaiting: true,
        matchingUser: { level: 2, learningLang: 'en' },
      },
      {
        userId: 'u3',
        isWaiting: true,
        matchingUser: { level: 2, learningLang: 'en' },
      },
    ];

    const pairs = findAllPairs(waiting);
    assert.equal(pairs.length, 1);
    // u1 should pair with fresh partner u3 rather than recent partner u2
    const matched = [pairs[0][0].userId, pairs[0][1].userId].sort();
    assert.deepEqual(matched, ['u1', 'u3']);
  });
});
