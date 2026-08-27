import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { applyAdaptive, buildScript, getSet } from '../src/config/ieltsBank.js';
import { readStored } from '../src/services/answerTranscripts.js';

const script = () => buildScript(getSet('t1')!, 'full', 'Sarah Jenkins');

describe('adaptive question overlay', () => {
  test('a stored follow-up replaces the scripted line at that step', () => {
    const base = script();
    const target = base.findIndex((s) => s.kind === 'question' && s.part === 3);
    assert.ok(target > 0, 'the full script has a Part 3 question');

    const out = applyAdaptive(base, { [String(target)]: 'What might change about that in twenty years?' });

    assert.equal(out[target].say, 'What might change about that in twenty years?');
    // Everything else is untouched, including the step it replaced in every other field.
    assert.equal(out[target].part, base[target].part);
    assert.equal(out[target].maxSec, base[target].maxSec);
    assert.equal(out.length, base.length);
    out.forEach((step, i) => {
      if (i !== target) assert.equal(step.say, base[i].say);
    });
  });

  test('the original script is not mutated', () => {
    const base = script();
    const before = base[3].say;
    applyAdaptive(base, { '3': 'A different question entirely?' });
    assert.equal(base[3].say, before);
  });

  test('nonsense overrides are ignored rather than corrupting the script', () => {
    const base = script();
    const out = applyAdaptive(base, {
      '999': 'past the end of the script',
      notANumber: 'not an index',
      '2': '   ',
      '3': 42 as any,
    });
    assert.deepEqual(out, base);
  });

  test('no overrides returns the script as it was', () => {
    const base = script();
    assert.deepEqual(applyAdaptive(base, null), base);
    assert.deepEqual(applyAdaptive(base, {}), base);
  });
});

describe('stored transcripts', () => {
  test('a saved transcript reads back with its delivery metrics', () => {
    const stored = readStored({
      text: 'I live in Tashkent with my family.',
      duration: 6.2,
      wordsPerMinute: 68,
      longPauses: 1,
      clarity: -0.21,
    });

    assert.equal(stored?.text, 'I live in Tashkent with my family.');
    assert.equal(stored?.wordsPerMinute, 68);
    assert.equal(stored?.longPauses, 1);
    assert.equal(stored?.clarity, -0.21);
    assert.equal(stored?.failed, false);
  });

  test('a failed transcription stays distinguishable from silence', () => {
    const failed = readStored({ text: '', duration: 0, wordsPerMinute: 0, longPauses: 0, clarity: null, failed: true });
    const silent = readStored({ text: '', duration: 4, wordsPerMinute: 0, longPauses: 0, clarity: null });

    // Marking hands out a band 2 for silence but must surface an error for a failure,
    // so these two must never collapse into each other.
    assert.equal(failed?.failed, true);
    assert.equal(silent?.failed, false);
  });

  test('a missing transcript is null, not an empty one', () => {
    assert.equal(readStored(null), null);
    assert.equal(readStored(undefined), null);
    assert.equal(readStored('not an object'), null);
  });
});
