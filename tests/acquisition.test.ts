import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseSourceParam } from '../src/services/acquisition.js';

describe('parseSourceParam', () => {
  test('src_ prefiksli parametrdan kanal nomini oladi', () => {
    assert.equal(parseSourceParam('src_instagram'), 'instagram');
    assert.equal(parseSourceParam('src_TgAds_dec2026'), 'tgads_dec2026');
    assert.equal(parseSourceParam('  src_ig  '), 'ig');
  });

  test('referal kodi va boshqa parametrlarni manba deb hisoblamaydi', () => {
    assert.equal(parseSourceParam('a1b2c3d4e5f6'), null);
    assert.equal(parseSourceParam('match'), null);
    assert.equal(parseSourceParam('src_'), null);
    assert.equal(parseSourceParam(null), null);
    assert.equal(parseSourceParam(''), null);
  });

  test('xavfli yoki juda uzun qiymatni rad etadi', () => {
    assert.equal(parseSourceParam('src_ig<script>'), null);
    assert.equal(parseSourceParam('src_' + 'a'.repeat(41)), null);
    assert.equal(parseSourceParam('src_' + 'a'.repeat(40)), 'a'.repeat(40));
  });
});
