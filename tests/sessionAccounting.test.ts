import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  countedMinutes,
  MIN_COUNTED_SECONDS,
  MAX_COUNTED_MINUTES,
} from '../src/services/sessionDuration.js';

describe('sessionDuration.countedMinutes', () => {
  test('returns 0 for non-finite, negative, or sub-minimum durations', () => {
    assert.equal(countedMinutes(NaN), 0);
    assert.equal(countedMinutes(Infinity), 0);
    assert.equal(countedMinutes(-Infinity), 0);
    assert.equal(countedMinutes(-60), 0);
    assert.equal(countedMinutes(0), 0);
    assert.equal(countedMinutes(MIN_COUNTED_SECONDS - 1), 0);
    assert.equal(countedMinutes(MIN_COUNTED_SECONDS - 0.01), 0);
  });

  test('floors to 1 minute once MIN_COUNTED_SECONDS is reached', () => {
    assert.equal(countedMinutes(MIN_COUNTED_SECONDS), 1);
    assert.equal(countedMinutes(45), 1);
    assert.equal(countedMinutes(60), 1);
    assert.equal(countedMinutes(119), 1);
  });

  test('rounds down whole minutes between 2 and MAX_COUNTED_MINUTES', () => {
    assert.equal(countedMinutes(120), 2);
    assert.equal(countedMinutes(179), 2);
    assert.equal(countedMinutes(900), 15);
    assert.equal(countedMinutes(3599), 59);
    assert.equal(countedMinutes(3600), 60);
  });

  test('caps billed duration at MAX_COUNTED_MINUTES', () => {
    assert.equal(countedMinutes(3660), MAX_COUNTED_MINUTES);
    assert.equal(countedMinutes(10_800), MAX_COUNTED_MINUTES);
  });
});
