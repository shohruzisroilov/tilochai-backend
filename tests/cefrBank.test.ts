import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  composeCefrSet,
  pickCefrSet,
  getCefrSet,
  buildCefrScript,
  CEFR_TIMING,
  CEFR_POOL_SIZE,
  CEFR_MARKS,
  CEFR_RAW_MAX,
  CEFR_BANDS,
  cefrBandFor,
} from '../src/config/cefrBank.js';
import {
  COMPARE_PAIRS,
  PART2_TASKS,
  PART3_STATEMENTS,
  PERSONAL_QUESTION_THEMES,
} from '../src/config/cefrPool.js';

describe('Multilevel (CEFR) Bank', () => {
  describe('composition', () => {
    test('a seed always rebuilds the same test', () => {
      const seed = `${COMPARE_PAIRS[0].id}~fixed01`;
      assert.deepEqual(composeCefrSet(seed), composeCefrSet(seed));
    });

    test('different seeds on the same comparison vary the other parts', () => {
      const pair = COMPARE_PAIRS[0].id;
      const a = composeCefrSet(`${pair}~aaa111`);
      const b = composeCefrSet(`${pair}~bbb222`);

      assert.equal(a.part1_2.topic, b.part1_2.topic, 'same comparison was requested');

      const varied =
        a.part1_1.questions.join('|') !== b.part1_1.questions.join('|') ||
        a.part2.topic !== b.part2.topic ||
        a.part3.statement !== b.part3.statement;
      assert.ok(varied, 'the rest of the test should be redrawn');
    });

    test('an id from before seeding still resolves', () => {
      const legacy = getCefrSet('cefr_set_1');
      assert.ok(legacy, 'old stored ids must still build a test');
      assert.ok(legacy!.part3.statement.length > 20);
    });

    test('getCefrSet returns null only for an empty id', () => {
      assert.equal(getCefrSet(''), null);
    });
  });

  describe('exam shape', () => {
    test('follows the four parts of the Multilevel format', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~shape`));
      const parts = [...new Set(script.map((s) => s.part))];
      assert.deepEqual(parts, ['intro', '1.1', '1.2', '2', '3', 'closing']);
    });

    test('every part is introduced before its first question', () => {
      // The real test briefs the candidate before each part: how many questions are
      // coming, how long they have, whether there is preparation time. Without this a
      // candidate met Part 2's two-minute turn with no warning it was coming.
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~frames`));
      for (const part of ['1.1', '1.2', '2', '3']) {
        const steps = script.filter((s) => s.part === part);
        assert.equal(steps[0].kind, 'frame', `Part ${part} starts without a briefing`);
        assert.ok(steps[0].say.length > 40, `Part ${part}'s briefing says too little`);
      }
    });

    test('Part 1 numbers its six questions straight through both sections', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~numbers`));
      const numbered = script.filter((s) => s.qNo);
      assert.deepEqual(numbered.map((s) => s.qNo), [1, 2, 3, 4, 5, 6]);
      numbered.forEach((s) => assert.equal(s.qTotal, 6));
    });

    test('Part 1.1 asks three short personal questions', () => {
      const set = composeCefrSet(`${COMPARE_PAIRS[1].id}~p11`);
      assert.equal(set.part1_1.questions.length, 3);
    });

    test('Part 1.2 is a compare question plus two follow-ups', () => {
      const set = composeCefrSet(`${COMPARE_PAIRS[1].id}~p12`);
      assert.equal(set.part1_2.questions.length, 3);
      assert.match(set.part1_2.questions[0], /compare/i);
    });

    test('the preference question is always asked before the wider one', () => {
      // Drawn at random, question 6 could be "why do you prefer it?" asked of someone
      // who had never been asked which they preferred.
      for (const pair of COMPARE_PAIRS) {
        for (let n = 0; n < 6; n++) {
          const set = composeCefrSet(`${pair.id}~order${n}`);
          assert.equal(set.part1_2.questions[1], pair.preference, pair.id);
          assert.ok(
            pair.extensions.includes(set.part1_2.questions[2]),
            `${pair.id}: question 6 came from outside the pair`
          );
        }
      }
    });

    test('Part 1.1 asks about three different subjects', () => {
      // Three questions drawn from one flat list could all be about free time.
      const themeOf = (question: string) =>
        PERSONAL_QUESTION_THEMES.find((t) => t.questions.includes(question))?.theme;

      for (let n = 0; n < 40; n++) {
        const set = composeCefrSet(`${COMPARE_PAIRS[n % COMPARE_PAIRS.length].id}~themes${n}`);
        const themes = set.part1_1.questions.map(themeOf);
        assert.ok(themes.every(Boolean), 'every question should belong to a theme');
        assert.equal(new Set(themes).size, 3, `repeated subject: ${themes.join(', ')}`);
      }
    });

    test('Part 2 carries exactly three prompts and a preparation minute', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~p2`));
      const part2 = script.find((s) => s.part === '2' && s.kind === 'task');
      assert.equal(part2!.prompts?.length, 3);
      assert.equal(part2!.prepSec, CEFR_TIMING.part2Prep);
      assert.equal(part2!.maxSec, CEFR_TIMING.part2Talk);
    });

    test('Part 3 gives a two-sided statement with preparation time', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~p3`));
      const part3 = script.find((s) => s.part === '3' && s.kind === 'task');
      assert.equal(part3!.prepSec, CEFR_TIMING.part3Prep);
      assert.match(part3!.say, /discuss both/i);
    });
  });

  describe('pictures', () => {
    test('the compare question matches whether images are actually shown', () => {
      for (const pair of COMPARE_PAIRS) {
        const set = composeCefrSet(`${pair.id}~pics`);
        const hasImages = Boolean(set.part1_2.picture1Url && set.part1_2.picture2Url);
        const asksAboutPictures = /pictures/i.test(set.part1_2.questions[0]);

        assert.equal(
          asksAboutPictures,
          hasImages,
          `${pair.id}: only ask "what you can see" when there is something to see`
        );
      }
    });

    test('captions name a scene rather than describing it', () => {
      for (const pair of COMPARE_PAIRS) {
        // A long caption would be the answer to the compare question.
        assert.ok(
          pair.left.caption.split(/\s+/).length <= 6,
          `${pair.id} left caption is too descriptive`
        );
        assert.ok(
          pair.right.caption.split(/\s+/).length <= 6,
          `${pair.id} right caption is too descriptive`
        );
      }
    });
  });

  describe('pickCefrSet', () => {
    test('avoids a recently used comparison', () => {
      const recent = COMPARE_PAIRS[0].id;
      for (let i = 0; i < 20; i++) {
        assert.notEqual(pickCefrSet([recent]).id.split('~')[0], recent);
      }
    });

    test('still returns a test when every comparison has been seen', () => {
      const picked = pickCefrSet(COMPARE_PAIRS.map((p) => p.id));
      assert.ok(picked.part3.statement);
    });

    test('nothing in the pool is listed twice', () => {
      // Two entries sharing an id make the second unreachable: composition looks a
      // pair up by id and takes the first match.
      for (const [label, ids] of [
        ['comparison', COMPARE_PAIRS.map((p) => p.id)],
        ['Part 2 task', PART2_TASKS.map((t) => t.id)],
        ['Part 3 statement', PART3_STATEMENTS.map((s) => s.id)],
        ['Part 1.1 theme', PERSONAL_QUESTION_THEMES.map((t) => t.theme)],
      ] as const) {
        const seen = ids.filter((id, i) => ids.indexOf(id) !== i);
        assert.deepEqual(seen, [], `duplicate ${label} id(s): ${seen.join(', ')}`);
      }
    });

    test('the pool is large enough to be worth drawing from', () => {
      assert.ok(CEFR_POOL_SIZE.comparePairs >= 8);
      assert.ok(CEFR_POOL_SIZE.part2Tasks >= 8);
      assert.ok(CEFR_POOL_SIZE.part3Statements >= 8);
      assert.ok(CEFR_POOL_SIZE.personalQuestions >= 15);
    });
  });

  describe('marking scale', () => {
    test('the parts add up to the exam\'s 21 raw marks', () => {
      assert.equal(CEFR_RAW_MAX, 21);
      assert.equal(CEFR_MARKS.part3.max, 6, 'Part 3 is the only part worth six');
    });

    test('band thresholds run from A1 up to C1 without a gap', () => {
      assert.deepEqual(
        CEFR_BANDS.map((b) => b.level),
        ['C1', 'B2', 'B1', 'A2', 'A1']
      );
      assert.equal(cefrBandFor(75), 'C1');
      assert.equal(cefrBandFor(65), 'C1');
      assert.equal(cefrBandFor(64), 'B2');
      assert.equal(cefrBandFor(51), 'B2');
      assert.equal(cefrBandFor(50), 'B1');
      assert.equal(cefrBandFor(38), 'B1');
      assert.equal(cefrBandFor(37), 'A2');
      assert.equal(cefrBandFor(20), 'A2');
      assert.equal(cefrBandFor(19), 'A1');
      assert.equal(cefrBandFor(0), 'A1');
    });
  });

  describe('timing', () => {
    test('the script runs to a sensible length', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~time`));
      const minutes = script.reduce((sum, s) => sum + (s.prepSec || 0) + s.maxSec, 0) / 60;
      assert.ok(minutes >= 8, `too short: ${minutes.toFixed(1)} min`);
      assert.ok(minutes <= 16, `too long: ${minutes.toFixed(1)} min`);
    });
  });
});
