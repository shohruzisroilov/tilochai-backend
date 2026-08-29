import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildCefrScript, pickCefrSet, cefrBandFor } from '../src/config/cefrBank.js';
import { cefrNoSpeechFeedback, scaleCefrScore, __marking } from '../src/services/cefrService.js';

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
    // Every frame is spoken and then advanced past automatically, so all of them must
    // have words — a silent one would look to the candidate like the test had stalled.
    for (const step of steps) {
      if (step.kind === 'frame' || step.kind === 'closing') assert.ok(step.say.length > 10);
    }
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
    assert.equal(feedback.overallScore, 0);
    // The results screen reads each of these directly; a missing one renders blank.
    assert.ok(feedback.estimatedScore.includes('75'));
    assert.ok(feedback.partPerformance.part1_1.comment);
    assert.ok(feedback.partPerformance.part3.comment);
    assert.equal(feedback.criteria.fluency.comment, 'No speech was recorded during the test.');
    assert.ok(feedback.improvementPlan.length >= 3);
  });
});

describe('CEFR scoring', () => {
  test('the raw total scales to the reported score out of 75', () => {
    assert.equal(scaleCefrScore(21), 75);
    assert.equal(scaleCefrScore(0), 0);
    // Out-of-range marks are clamped rather than producing a score off the scale.
    assert.equal(scaleCefrScore(30), 75);
    assert.equal(scaleCefrScore(-4), 0);
  });

  test('scaling and the band table agree on where each level starts', () => {
    // Every part at its full mark has to come out C1; a bare pass must not.
    assert.equal(cefrBandFor(scaleCefrScore(21)), 'C1');
    assert.equal(cefrBandFor(scaleCefrScore(19)), 'C1');
    assert.equal(cefrBandFor(scaleCefrScore(18)), 'B2');
    assert.equal(cefrBandFor(scaleCefrScore(15)), 'B2');
    assert.equal(cefrBandFor(scaleCefrScore(14)), 'B1');
    assert.equal(cefrBandFor(scaleCefrScore(11)), 'B1');
    assert.equal(cefrBandFor(scaleCefrScore(10)), 'A2');
    assert.equal(cefrBandFor(scaleCefrScore(6)), 'A2');
    assert.equal(cefrBandFor(scaleCefrScore(5)), 'A1');
  });

  test('the score never runs ahead of the marks it came from', () => {
    // A score that does not rise with the marks would be worse than no score at all.
    let previous = -1;
    for (let raw = 0; raw <= 21; raw += 0.5) {
      const score = scaleCefrScore(raw);
      assert.ok(score >= previous, `score fell at raw ${raw}`);
      previous = score;
    }
  });
});

describe('CEFR marking, from what the model returns', () => {
  const { parseCefrFeedback } = __marking;

  const reply = (over: any = {}) => ({
    partPerformance: {
      part1_1: { mark: 4, comment: 'Clear, if brief.' },
      part1_2: { mark: 4, comment: 'Compared both situations.' },
      part2: { mark: 3.5, comment: 'Covered two of the three points.' },
      part3: { mark: 4, comment: 'One side argued more fully than the other.' },
    },
    criteria: {
      grammar: { mark: 3.5, comment: 'Past tenses slip under pressure.' },
      vocabulary: { mark: 4, comment: 'Good range on familiar topics.' },
      fluency: { mark: 4, comment: 'Steady pace, few long pauses.' },
      coherence: { mark: 3.5, comment: 'Linking words repeat.' },
    },
    pronunciationNote: 'Clear throughout.',
    strengths: ['Answered every question'],
    weaknesses: ['Missed the third point in Part 2'],
    improvementPlan: ['Plan the three points before speaking'],
    ...over,
  });

  test('the score is the sum of the part marks, not something the model said', () => {
    // The model used to name a level and a total itself, with no arithmetic joining
    // them: every part marked B2 could come back as a score inside the B1 band.
    const out = parseCefrFeedback(reply({ cefrLevel: 'C1', estimatedScore: '72 / 75' }));

    assert.equal(out.rawTotal, 15.5);
    assert.equal(out.overallScore, scaleCefrScore(15.5));
    assert.equal(out.cefrLevel, 'B2');
    assert.equal(out.estimatedScore, `${out.overallScore} / 75`);
  });

  test('a mark above what the part is worth is clamped, not carried through', () => {
    const out = parseCefrFeedback(
      reply({
        partPerformance: {
          part1_1: { mark: 9, comment: 'x' },
          part1_2: { mark: 5, comment: 'x' },
          part2: { mark: 5, comment: 'x' },
          part3: { mark: 6, comment: 'x' },
        },
      })
    );
    assert.equal(out.partPerformance.part1_1.mark, 5);
    assert.equal(out.rawTotal, 21);
    assert.equal(out.overallScore, 75);
    assert.equal(out.cefrLevel, 'C1');
  });

  test('Part 3 is the part worth six marks', () => {
    const out = parseCefrFeedback(reply());
    assert.equal(out.partPerformance.part3.max, 6);
    assert.equal(out.partPerformance.part1_1.max, 5);
    // The level each part is written to test, as a label rather than as a mark.
    assert.equal(out.partPerformance.part1_1.target, 'A2');
    assert.equal(out.partPerformance.part3.target, 'C1');
  });

  test('a reply missing whole sections still renders a result', () => {
    const out = parseCefrFeedback({});
    assert.equal(out.rawTotal, 0);
    assert.equal(out.cefrLevel, 'A1');
    // The screen walks straight into these; undefined would render blank panels.
    assert.ok(out.partPerformance.part2.comment);
    assert.ok(out.criteria.coherence.comment);
    assert.equal(out.betterAnswer, null);
    assert.deepEqual(out.strengths, []);
  });

  test('a rewritten answer is kept only when both halves are there', () => {
    const half = parseCefrFeedback(reply({ betterAnswer: { original: 'I like it.' } }));
    assert.equal(half.betterAnswer, null);

    const full = parseCefrFeedback(
      reply({
        betterAnswer: {
          original: 'I like it.',
          improved: 'I find it genuinely enjoyable, mainly because it lets me switch off.',
          explanation: 'Adds a reason and a stronger verb.',
        },
      })
    );
    assert.equal(full.betterAnswer!.improved.length > 20, true);
  });
});
