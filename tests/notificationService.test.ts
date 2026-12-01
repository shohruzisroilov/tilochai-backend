import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, formatTime, pick, tashkentNow } from '../src/services/notificationService.js';

describe('Notification Service Utilities', () => {
  describe('escapeHtml', () => {
    test('escapes special HTML characters (&, <, >)', () => {
      assert.equal(escapeHtml('Hello <World> & "Friends"'), 'Hello &lt;World&gt; &amp; "Friends"');
      assert.equal(escapeHtml(null), '');
      assert.equal(escapeHtml(undefined), '');
    });
  });

  describe('formatTime', () => {
    test('formats minutes into human readable string', () => {
      assert.equal(formatTime(15), '15 min');
      assert.equal(formatTime(60), '1 h');
      assert.equal(formatTime(75), '1 h 15 min');
      assert.equal(formatTime(120), '2 h');
      assert.equal(formatTime(135), '2 h 15 min');
    });
  });

  describe('tashkentNow', () => {
    test('returns Tashkent date string, hour (0-23) and short weekday', () => {
      const now = tashkentNow();
      assert.match(now.dateStr, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(now.hour >= 0 && now.hour <= 23);
      assert.ok(typeof now.weekday === 'string' && now.weekday.length >= 2);
    });
  });

  describe('pick', () => {
    test('selects an element from array', () => {
      const items = ['a', 'b', 'c'];
      const chosen = pick(items);
      assert.ok(items.includes(chosen));
    });
  });
});
