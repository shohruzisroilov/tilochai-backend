import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  composeCefrSet,
  pickCefrSet,
  getCefrSet,
  buildCefrScript,
  CEFR_TIMING,
  CEFR_POOL_SIZE,
} from '../src/config/cefrBank.js';
import { COMPARE_PAIRS } from '../src/config/cefrPool.js';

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

    test('Part 1.1 asks three short personal questions', () => {
      const set = composeCefrSet(`${COMPARE_PAIRS[1].id}~p11`);
      assert.equal(set.part1_1.questions.length, 3);
    });

    test('Part 1.2 is a compare question plus two follow-ups', () => {
      const set = composeCefrSet(`${COMPARE_PAIRS[1].id}~p12`);
      assert.equal(set.part1_2.questions.length, 3);
      assert.match(set.part1_2.questions[0], /compare/i);
    });

    test('Part 2 carries exactly three prompts and a preparation minute', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~p2`));
      const part2 = script.find((s) => s.part === '2');
      assert.equal(part2!.prompts?.length, 3);
      assert.equal(part2!.prepSec, CEFR_TIMING.part2Prep);
      assert.equal(part2!.maxSec, CEFR_TIMING.part2Talk);
    });

    test('Part 3 gives a two-sided statement with preparation time', () => {
      const script = buildCefrScript(composeCefrSet(`${COMPARE_PAIRS[0].id}~p3`));
      const part3 = script.find((s) => s.part === '3');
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

    test('the pool is large enough to be worth drawing from', () => {
      assert.ok(CEFR_POOL_SIZE.comparePairs >= 8);
      assert.ok(CEFR_POOL_SIZE.part2Tasks >= 8);
      assert.ok(CEFR_POOL_SIZE.part3Statements >= 8);
      assert.ok(CEFR_POOL_SIZE.personalQuestions >= 15);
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
