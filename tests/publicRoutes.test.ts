import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortName } from '../src/routes/publicRoutes.js';

test("shortName: faqat ism va familiya bosh harfi", () => {
  assert.equal(shortName('Aziza Karimova'), 'Aziza K.');
  assert.equal(shortName('Jasur'), 'Jasur');
  assert.equal(shortName('  bobur   aliyev  '), 'bobur A.');
  assert.equal(shortName(''), 'Tiloch user');
  assert.equal(shortName(null), 'Tiloch user');
});
