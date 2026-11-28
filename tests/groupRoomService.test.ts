import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GROUP_SIZE,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  canUserJoinRoom,
  getNextClubSchedule,
  isLevelBand,
  normalizeLevelBand,
  normalizeMaxParticipants,
  normalizeRoomTitle,
} from '../src/services/groupRoomService.js';

describe('Group Room Validators & Helpers', () => {
  test('normalizeRoomTitle trims, collapses whitespace, and enforces bounds', () => {
    assert.equal(normalizeRoomTitle('  Hello   World  '), 'Hello World');
    assert.equal(normalizeRoomTitle('A'), null);
    assert.equal(normalizeRoomTitle('   '), null);
    assert.equal(normalizeRoomTitle(null), null);
    assert.equal(normalizeRoomTitle('X'.repeat(100))?.length, 80);
  });

  test('normalizeMaxParticipants clamps to 3..6 with default 5', () => {
    assert.equal(normalizeMaxParticipants(undefined), DEFAULT_GROUP_SIZE);
    assert.equal(normalizeMaxParticipants(1), MIN_GROUP_SIZE);
    assert.equal(normalizeMaxParticipants(4), 4);
    assert.equal(normalizeMaxParticipants(12), MAX_GROUP_SIZE);
  });

  test('normalizeLevelBand validates allowed bands and falls back to all', () => {
    for (const band of ['all', 'beginner', 'intermediate', 'advanced']) {
      assert.equal(isLevelBand(band), true);
      assert.equal(normalizeLevelBand(band), band);
    }
    assert.equal(isLevelBand('native'), false);
    assert.equal(normalizeLevelBand('native'), 'all');
  });
});

describe('canUserJoinRoom access control', () => {
  const base = {
    userGender: 'male',
    roomWomenOnly: false,
    isKicked: false,
    hasBlockConflict: false,
    activeCount: 2,
    maxParticipants: 5,
    alreadyInRoom: false,
  };

  test('allows valid join when seats available', () => {
    assert.deepEqual(canUserJoinRoom(base), { ok: true });
  });

  test('blocks male user from women-only room', () => {
    const res = canUserJoinRoom({ ...base, userGender: 'male', roomWomenOnly: true });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'WOMEN_ONLY');
  });

  test('allows female user into women-only room', () => {
    const res = canUserJoinRoom({ ...base, userGender: 'female', roomWomenOnly: true });
    assert.equal(res.ok, true);
  });

  test('blocks previously kicked user', () => {
    const res = canUserJoinRoom({ ...base, isKicked: true });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'KICKED');
  });

  test('blocks user if blocked participant is inside', () => {
    const res = canUserJoinRoom({ ...base, hasBlockConflict: true });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'BLOCKED_CONFLICT');
  });

  test('blocks new join when room is full, but allows rejoin if already inside', () => {
    const fullRes = canUserJoinRoom({ ...base, activeCount: 5, maxParticipants: 5, alreadyInRoom: false });
    assert.equal(fullRes.ok, false);
    if (!fullRes.ok) assert.equal(fullRes.code, 'ROOM_FULL');

    const rejoinRes = canUserJoinRoom({ ...base, activeCount: 5, maxParticipants: 5, alreadyInRoom: true });
    assert.equal(rejoinRes.ok, true);
  });
});

describe('getNextClubSchedule', () => {
  test('returns valid Tashkent schedule metadata', () => {
    const sched = getNextClubSchedule(new Date('2026-11-28T15:15:00Z')); // 20:15 Tashkent (UTC+5)
    assert.equal(sched.timeLabel, '20:00');
    assert.equal(typeof sched.isLiveWindow, 'boolean');
    assert.ok(sched.minutesUntilNext >= 0);
  });
});
