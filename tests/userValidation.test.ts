import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isValidAvatarUrl } from '../src/routes/userRoutes.js';
import { isPremiumActive } from '../src/routes/authRoutes.js';
import { getLevelLabel } from '../src/services/notificationService.js';

describe('isValidAvatarUrl', () => {
  test('accepts valid https URLs up to 500 characters', () => {
    assert.equal(isValidAvatarUrl('https://t.me/i/userpic/320/avatar.jpg'), true);
    assert.equal(isValidAvatarUrl('https://cdn.example.com/u/1.png?v=2'), true);
    const maxLenUrl = 'https://example.com/' + 'a'.repeat(500 - 'https://example.com/'.length);
    assert.equal(maxLenUrl.length, 500);
    assert.equal(isValidAvatarUrl(maxLenUrl), true);
  });

  test('rejects non-https, malformed, empty, or oversized URLs', () => {
    assert.equal(isValidAvatarUrl(''), false);
    assert.equal(isValidAvatarUrl('http://example.com/avatar.jpg'), false);
    assert.equal(isValidAvatarUrl('javascript:alert(1)'), false);
    assert.equal(isValidAvatarUrl('https://'), false);
    assert.equal(isValidAvatarUrl('https://bad host/avatar.png'), false);
    const tooLongUrl = 'https://example.com/' + 'a'.repeat(501 - 'https://example.com/'.length);
    assert.equal(isValidAvatarUrl(tooLongUrl), false);
  });

  test('accepts valid base64 data images with 0, 1, or 2 padding chars', () => {
    assert.equal(isValidAvatarUrl('data:image/png;base64,AAAA'), true);
    assert.equal(isValidAvatarUrl('data:image/jpeg;base64,AAA='), true);
    assert.equal(isValidAvatarUrl('data:image/jpg;base64,AA=='), true);
    assert.equal(isValidAvatarUrl('data:image/webp;base64,AbCd01+/='), true);
  });

  test('rejects invalid data URIs, wrong MIME types, excess padding, or oversized payloads', () => {
    assert.equal(isValidAvatarUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isValidAvatarUrl('data:image/gif;base64,AAAA'), false);
    assert.equal(isValidAvatarUrl('data:image/png;base64,'), false);
    assert.equal(isValidAvatarUrl('data:image/png;base64,==='), false);
    assert.equal(isValidAvatarUrl('data:image/png;base64,AAAA==='), false);
    assert.equal(isValidAvatarUrl('data:image/png;base64,AA=AA'), false);
    const oversized = 'data:image/png;base64,' + 'A'.repeat(180_000);
    assert.equal(isValidAvatarUrl(oversized), false);
  });
});

describe('isPremiumActive', () => {
  const future = new Date(Date.now() + 86_400_000);
  const past = new Date(Date.now() - 86_400_000);

  test('uses premiumUntil when present (camelCase and snake_case)', () => {
    assert.equal(isPremiumActive({ isPremium: false, premiumUntil: future }), true);
    assert.equal(isPremiumActive({ is_premium: true, premium_until: past.toISOString() }), false);
  });

  test('falls back to isPremium boolean when premiumUntil is absent', () => {
    assert.equal(isPremiumActive({ isPremium: true, premiumUntil: null }), true);
    assert.equal(isPremiumActive({ is_premium: false }), false);
    assert.equal(isPremiumActive({}), false);
  });
});

describe('getLevelLabel', () => {
  test('maps levels 1..6 including C2', () => {
    assert.equal(getLevelLabel(1), 'Beginner (A1)');
    assert.equal(getLevelLabel(5), 'Advanced (C1)');
    assert.equal(getLevelLabel(6), 'Proficient (C2)');
  });
});
