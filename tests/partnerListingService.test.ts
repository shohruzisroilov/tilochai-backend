import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  MAX_OPEN_LISTINGS_PER_USER,
  TITLE_MAX,
  isGenderPreference,
  isListingStatus,
  isListingType,
  isPubliclyVisible,
  normalizeContact,
  normalizeTargetLevel,
  validateDescription,
  validateTitle,
} from '../src/services/partnerListingService.js';

describe('Partner listing enums', () => {
  test('accepts only the three listing types', () => {
    for (const type of ['partner', 'teacher', 'student']) {
      assert.equal(isListingType(type), true, type);
    }
    for (const bad of ['admin', 'Partner', '', null, undefined, 7]) {
      assert.equal(isListingType(bad), false, String(bad));
    }
  });

  test('accepts only the three moderation states', () => {
    assert.equal(isListingStatus('pending'), true);
    assert.equal(isListingStatus('approved'), true);
    assert.equal(isListingStatus('rejected'), true);
    assert.equal(isListingStatus('deleted'), false);
  });

  test('accepts only the three gender preferences', () => {
    assert.equal(isGenderPreference('any'), true);
    assert.equal(isGenderPreference('male'), true);
    assert.equal(isGenderPreference('female'), true);
    assert.equal(isGenderPreference('other'), false);
  });
});

describe('normalizeContact', () => {
  test('stores every accepted form as a single @handle', () => {
    const forms = [
      'shohruz_dev',
      '@shohruz_dev',
      '  @shohruz_dev  ',
      't.me/shohruz_dev',
      'https://t.me/shohruz_dev',
      'https://www.t.me/shohruz_dev',
      'HTTPS://T.ME/shohruz_dev',
      'https://telegram.me/shohruz_dev',
      'https://t.me/@shohruz_dev',
      'https://t.me/shohruz_dev?start=1',
    ];
    for (const form of forms) {
      const result = normalizeContact(form);
      assert.equal(result.ok, true, `expected ${form} to be accepted`);
      assert.equal(result.ok && result.value, '@shohruz_dev', form);
    }
  });

  test('refuses an arbitrary URL, so the app never opens an attacker link', () => {
    for (const bad of ['http://evil.example', 'https://evil.example/t.me/x', 'evil.example']) {
      assert.equal(normalizeContact(bad).ok, false, bad);
    }
  });

  test('refuses phone numbers and group invites', () => {
    for (const bad of ['+998901234567', '998901234567', 'https://t.me/joinchat/AAAA', 'https://t.me/+AbCdEf']) {
      assert.equal(normalizeContact(bad).ok, false, bad);
    }
  });

  test('enforces Telegram username rules', () => {
    assert.equal(normalizeContact('abcd').ok, false, 'four characters is too short');
    assert.equal(normalizeContact('abcde').ok, true, 'five characters is the minimum');
    assert.equal(normalizeContact('a'.repeat(32)).ok, true, '32 characters is the maximum');
    assert.equal(normalizeContact('a'.repeat(33)).ok, false, '33 characters is too long');
    assert.equal(normalizeContact('1abcde').ok, false, 'must start with a letter');
    assert.equal(normalizeContact('ab-cde').ok, false, 'no dashes');
    assert.equal(normalizeContact('ab cde').ok, false, 'no spaces');
  });

  test('refuses empty and non-string input', () => {
    for (const bad of ['', '   ', null, undefined, 42, {}]) {
      assert.equal(normalizeContact(bad).ok, false, String(bad));
    }
  });
});

describe('validateTitle', () => {
  test('trims and collapses whitespace', () => {
    const result = validateTitle('  IELTS   speaking   partner  ');
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.value, 'IELTS speaking partner');
  });

  test('rejects titles outside the length bounds', () => {
    assert.equal(validateTitle('ab').ok, false);
    assert.equal(validateTitle('abc').ok, true);
    assert.equal(validateTitle('a'.repeat(TITLE_MAX)).ok, true);
    assert.equal(validateTitle('a'.repeat(TITLE_MAX + 1)).ok, false);
    assert.equal(validateTitle(null).ok, false);
  });

  test('a title of only whitespace is not a title', () => {
    assert.equal(validateTitle('        ').ok, false);
  });
});

describe('validateDescription', () => {
  test('rejects descriptions outside the length bounds', () => {
    assert.equal(validateDescription('a'.repeat(DESCRIPTION_MIN - 1)).ok, false);
    assert.equal(validateDescription('a'.repeat(DESCRIPTION_MIN)).ok, true);
    assert.equal(validateDescription('a'.repeat(DESCRIPTION_MAX)).ok, true);
    assert.equal(validateDescription('a'.repeat(DESCRIPTION_MAX + 1)).ok, false);
  });

  test('trims before measuring', () => {
    const result = validateDescription(`   ${'a'.repeat(DESCRIPTION_MIN)}   `);
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.value.length, DESCRIPTION_MIN);
  });
});

describe('normalizeTargetLevel', () => {
  test('an absent or blank level is stored as null, not an empty string', () => {
    assert.equal(normalizeTargetLevel(undefined), null);
    assert.equal(normalizeTargetLevel(null), null);
    assert.equal(normalizeTargetLevel('   '), null);
  });

  test('trims and caps at the column width', () => {
    assert.equal(normalizeTargetLevel('  IELTS 7.0+  '), 'IELTS 7.0+');
    assert.equal(normalizeTargetLevel('x'.repeat(60))?.length, 30);
  });
});

describe('isPubliclyVisible', () => {
  test('only an approved and active listing is visible to others', () => {
    assert.equal(isPubliclyVisible({ status: 'approved', isActive: true }), true);
    assert.equal(isPubliclyVisible({ status: 'approved', isActive: false }), false);
    assert.equal(isPubliclyVisible({ status: 'pending', isActive: true }), false);
    assert.equal(isPubliclyVisible({ status: 'rejected', isActive: true }), false);
  });
});

describe('Listing quota', () => {
  test('the per-user cap is a small positive number', () => {
    assert.ok(MAX_OPEN_LISTINGS_PER_USER >= 1 && MAX_OPEN_LISTINGS_PER_USER <= 10);
  });
});
