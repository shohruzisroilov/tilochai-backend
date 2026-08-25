import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getSet, pickSet, buildScript, SETS } from '../src/config/ieltsBank.js';

describe('IELTS Bank Config', () => {
  describe('getSet & pickSet', () => {
    test('getSet returns set by id or null if invalid', () => {
      const firstSetId = SETS[0].id;
      const found = getSet(firstSetId);
      assert.equal(found?.id, firstSetId);

      const invalid = getSet('non-existent-set-id');
      assert.equal(invalid, null);
    });

    test('pickSet excludes recently used sets if possible', () => {
      if (SETS.length > 1) {
        const recentId = SETS[0].id;
        const picked = pickSet([recentId]);
        assert.notEqual(picked.id, recentId);
      }
    });
  });

  describe('buildScript', () => {
    test('builds quick mode script (Part 1 framing and questions only)', () => {
      const set = SETS[0];
      const script = buildScript(set, 'quick');
      assert.ok(script.length > 0);
      assert.ok(script.every((s) => s.part === 1));
    });

    test('builds full mode script (Parts 1, 2, and 3)', () => {
      const set = SETS[0];
      const script = buildScript(set, 'full');

      const parts = new Set(script.map((s) => s.part));
      assert.ok(parts.has(1));
      assert.ok(parts.has(2));
      assert.ok(parts.has(3));
    });
  });
});
