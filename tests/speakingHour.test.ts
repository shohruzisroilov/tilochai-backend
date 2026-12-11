import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSpeakingHourInfo, topicForDate, SPEAKING_TOPICS } from '../src/services/speakingHour.js';

// 2026-12-11 15:00 UTC = 20:00 Toshkent (UTC+5).
const at = (iso: string) => new Date(iso);

test('Speaking Hour: soat ichida jonli', () => {
  const info = getSpeakingHourInfo(at('2026-12-11T15:30:00Z'), 20);
  assert.equal(info.live, true);
  assert.equal(info.startsInMinutes, 0);
  assert.equal(info.date, '2026-12-11');
});

test('Speaking Hour: boshlanishiga qolgan vaqt', () => {
  const info = getSpeakingHourInfo(at('2026-12-11T12:15:00Z'), 20); // 17:15 Toshkent
  assert.equal(info.live, false);
  assert.equal(info.startsInMinutes, 165);
  assert.equal(info.date, '2026-12-11');
});

test('Speaking Hour: soat o\'tgach ertangi mavzu ko\'rsatiladi', () => {
  const info = getSpeakingHourInfo(at('2026-12-11T17:00:00Z'), 20); // 22:00 Toshkent
  assert.equal(info.live, false);
  assert.equal(info.startsInMinutes, 22 * 60);
  assert.equal(info.date, '2026-12-12');
  assert.deepEqual(info.topic, topicForDate('2026-12-12'));
});

test('Mavzu: bir kunda barqaror, ketma-ket kunlarda har xil', () => {
  assert.deepEqual(topicForDate('2026-12-11'), topicForDate('2026-12-11'));
  assert.notDeepEqual(topicForDate('2026-12-11'), topicForDate('2026-12-12'));
  for (const t of SPEAKING_TOPICS) {
    assert.ok(t.title.length > 0);
    assert.equal(t.questions.length, 3);
  }
});
