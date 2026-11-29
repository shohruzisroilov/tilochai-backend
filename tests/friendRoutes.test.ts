import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALL_INVITE_COOLDOWN_MS,
  FRIEND_MESSAGE_MAX_LEN,
  canSendCallInvite,
  createFriendRoomCode,
  normalizeFriendMessage,
} from '../src/routes/friendRoutes.js';

describe('friendRoutes helpers', () => {
  it('normalizes valid messages and trims whitespace', () => {
    assert.equal(
      normalizeFriendMessage('  Hey! Ready to talk?\r\n\r\n\r\nLet us practice!  '),
      'Hey! Ready to talk?\n\nLet us practice!'
    );
  });

  it('rejects empty or oversized messages', () => {
    assert.equal(normalizeFriendMessage(''), null);
    assert.equal(normalizeFriendMessage('   \n  '), null);
    assert.equal(normalizeFriendMessage('a'.repeat(FRIEND_MESSAGE_MAX_LEN + 1)), null);
  });

  it('generates URL-safe friend room codes starting with fr_', () => {
    const code = createFriendRoomCode();
    assert.match(code, /^fr_[0-9a-f]{12}$/);
    assert.ok(code.length <= 32);
  });

  it('enforces call-invite cooldown cleanly', () => {
    const now = 1_700_000_000_000;
    assert.deepEqual(canSendCallInvite(null, now), { ok: true, waitSec: 0 });
    assert.deepEqual(canSendCallInvite(new Date(now - 10_000), now), { ok: false, waitSec: 50 });
    assert.deepEqual(canSendCallInvite(new Date(now - CALL_INVITE_COOLDOWN_MS), now), {
      ok: true,
      waitSec: 0,
    });
  });
});
