import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildCefrScript, pickCefrSet } from '../src/config/cefrBank.js';
import { cefrNoSpeechFeedback } from '../src/services/cefrService.js';

const script = () => buildCefrScript(pickCefrSet(), 'Sarah');

describe('CEFR script shape the client drives itself from', () => {
  test('every step the candidate must answer carries a time limit', () => {
    // The client opens the recorder for maxSec seconds. A step that answers but has no
    // limit would record until the candidate happened to tap stop.
    for (const step of script()) {
      if (step.kind === 'frame' || step.kind === 'closing') continue;
      assert.ok(step.maxSec > 0, `step ${step.i} (${step.part}) needs a maxSec`);
    }
  });

  test('the exam opens on framing and closes on a closing step', () => {
    const steps = script();
    assert.equal(steps[0].kind, 'frame');
    assert.equal(steps[steps.length - 1].kind, 'closing');
    // Both are spoken and then advanced past automatically, so they must have words.
    assert.ok(steps[0].say.length > 10);
    assert.ok(steps[steps.length - 1].say.length > 10);
  });

  test('the only steps with preparation time are the two long turns', () => {
    const prepped = script().filter((s) => (s.prepSec || 0) > 0);
    assert.deepEqual(prepped.map((s) => s.part), ['2', '3']);
    // The client counts down from prepSec, so a zero here would skip preparation.
    prepped.forEach((s) => assert.ok(s.prepSec! >= 30));
  });

  test('step indexes are contiguous from zero', () => {
    // The server rejects an answer whose step is not exactly the one it expects, so a
    // gap here would deadlock the test at that point.
    script().forEach((step, i) => assert.equal(step.i, i));
  });
});

describe('CEFR marking when nothing was heard', () => {
  test('a silent test still produces a readable result rather than an error', () => {
    const feedback = cefrNoSpeechFeedback('No speech was recorded during the test.');

    assert.equal(feedback.cefrLevel, 'A1');
    // The results screen reads each of these directly; a missing one renders blank.
    assert.ok(feedback.estimatedScore.includes('75'));
    assert.ok(feedback.partPerformance.part1_1.comment);
    assert.ok(feedback.partPerformance.part3.comment);
    assert.equal(feedback.skills.fluency.comment, 'No speech was recorded during the test.');
    assert.ok(feedback.improvementPlan.length >= 3);
  });
});
