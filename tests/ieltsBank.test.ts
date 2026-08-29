import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  getSet,
  pickSet,
  composeSet,
  buildScript,
  TIMING,
  POOL_SIZE,
} from '../src/config/ieltsBank.js';
import { TEST_BLOCKS, PART1_POOL } from '../src/config/ieltsPool.js';

describe('IELTS Bank', () => {
  describe('composition', () => {
    test('a seed always rebuilds the same test', () => {
      const seed = `${TEST_BLOCKS[0].id}~abc123`;
      const a = composeSet(seed);
      const b = composeSet(seed);
      assert.deepEqual(a, b);
    });

    test('different seeds on the same card give different Part 1 questions', () => {
      const card = TEST_BLOCKS[0].id;
      const a = composeSet(`${card}~aaaa1111`);
      const b = composeSet(`${card}~bbbb2222`);

      assert.equal(a.part2.cue, b.part2.cue, 'same card was requested');

      const qa = a.part1.flatMap((t) => t.questions).join('|');
      const qb = b.part1.flatMap((t) => t.questions).join('|');
      assert.notEqual(qa, qb, 'Part 1 should be resampled per test');
    });

    test('a set id from before seeding still resolves', () => {
      const legacy = getSet(TEST_BLOCKS[0].id);
      assert.ok(legacy, 'legacy id must still build a test');
      assert.equal(legacy!.part2.cue, TEST_BLOCKS[0].part2.cue);
    });

    test('getSet returns null only for an empty id', () => {
      assert.equal(getSet(''), null);
    });
  });

  describe('shape', () => {
    test('draws three Part 1 topics with three questions each', () => {
      const set = composeSet(`${TEST_BLOCKS[1].id}~shape01`);
      assert.equal(set.part1.length, 3);
      for (const topic of set.part1) {
        assert.equal(topic.questions.length, 3);
      }
    });

    test('Part 1 topics are distinct within a test', () => {
      for (const block of TEST_BLOCKS) {
        const set = composeSet(`${block.id}~distinct`);
        const names = set.part1.map((t) => t.topic);
        assert.equal(new Set(names).size, names.length, `${block.id} repeated a topic`);
      }
    });

    test('asks five Part 3 questions', () => {
      const set = composeSet(`${TEST_BLOCKS[2].id}~p3count`);
      const total = set.part3.reduce((n, t) => n + t.questions.length, 0);
      assert.equal(total, 5);
    });

    test('Part 1 opens on the candidate\'s home, work or studies', () => {
      // The real test always starts Part 1 there before moving to anything else.
      for (const block of TEST_BLOCKS) {
        for (let n = 0; n < 5; n++) {
          const set = composeSet(`${block.id}~opener${n}`);
          const first = PART1_POOL.find((t) => t.topic === set.part1[0].topic);
          assert.ok(first?.opener, `Part 1 opened on ${set.part1[0].topic}`);
        }
      }
    });

    test('no two Part 1 topics cover the same ground', () => {
      // "Your home" and "Hometown" one after the other is one topic asked twice.
      for (const block of TEST_BLOCKS) {
        for (let n = 0; n < 8; n++) {
          const set = composeSet(`${block.id}~group${n}`);
          const groups = set.part1
            .map((t) => PART1_POOL.find((p) => p.topic === t.topic)?.group)
            .filter(Boolean);
          assert.equal(new Set(groups).size, groups.length, `${block.id}: overlapping topics`);
        }
      }
    });

    test('a topic is opened on its plain question', () => {
      for (const block of TEST_BLOCKS) {
        const set = composeSet(`${block.id}~opening`);
        for (const topic of set.part1) {
          const source = PART1_POOL.find((t) => t.topic === topic.topic)!;
          assert.equal(
            topic.questions[0],
            source.opening,
            `${topic.topic} did not open on its own opening question`
          );
        }
      }
    });

    test('no Part 1 question carries a transition of its own', () => {
      // Transitions live on the topic. Inside a sampled question one arrives wherever
      // that question lands — third, or not at all.
      const lead = /^(?:now\s+)?(?:first,\s*)?let'?s\b|^we'?ve been talking\b/i;
      for (const topic of PART1_POOL) {
        assert.doesNotMatch(topic.opening, lead, `${topic.topic}: opening carries a lead`);
        for (const q of topic.questions) {
          assert.doesNotMatch(q, lead, `${topic.topic}: "${q}" carries a lead`);
        }
      }
    });

    test('no Part 1 topic asks the same thing twice', () => {
      for (const topic of PART1_POOL) {
        const all = [topic.opening, ...topic.questions];
        assert.equal(new Set(all).size, all.length, `${topic.topic} repeats a question`);
      }
    });

    test('Part 3 keeps its themes and questions in the order they were written', () => {
      // A theme's questions build from the concrete to the abstract; sampling them
      // into one pot and regrouping afterwards scrambled both.
      for (const block of TEST_BLOCKS) {
        const set = composeSet(`${block.id}~p3order`);
        assert.deepEqual(
          set.part3.map((t) => t.theme),
          block.part3.slice(0, set.part3.length).map((t) => t.theme),
          `${block.id}: themes came out of order`
        );
        for (const theme of set.part3) {
          const source = block.part3.find((t) => t.theme === theme.theme)!;
          const positions = theme.questions.map((q) => source.questions.indexOf(q));
          assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'questions reordered');
          assert.equal(positions[0], 0, 'a theme must open on its own first question');
        }
      }
    });

    test('the pool is large enough to be worth sampling', () => {
      assert.ok(POOL_SIZE.part1Topics >= 15, 'need a real Part 1 pool');
      assert.ok(POOL_SIZE.blocks >= 8, 'need several Part 2 cards');
      for (const topic of PART1_POOL) {
        assert.ok(topic.questions.length >= 3, `${topic.topic} has too few questions`);
      }
    });
  });

  describe('pickSet', () => {
    test('avoids a recently used card', () => {
      const recent = TEST_BLOCKS[0].id;
      for (let i = 0; i < 20; i++) {
        const picked = pickSet([recent]);
        assert.notEqual(picked.id.split('~')[0], recent);
      }
    });

    test('still returns a test when every card has been seen', () => {
      const all = TEST_BLOCKS.map((b) => b.id);
      const picked = pickSet(all);
      assert.ok(picked.part2.cue, 'must fall back rather than fail');
    });

    test('seeds are unique across draws', () => {
      const seeds = new Set(Array.from({ length: 30 }, () => pickSet().id));
      assert.ok(seeds.size > 25, 'seeds should almost never collide');
    });
  });

  describe('buildScript', () => {
    test('quick mode is Part 1 only', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~quick`), 'quick');
      assert.ok(script.length > 0);
      assert.ok(script.every((s) => s.part === 1));
    });

    test('full mode covers all three parts in order', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~full`), 'full');
      const parts = [...new Set(script.map((s) => s.part))];
      assert.deepEqual(parts, [1, 2, 3]);
    });

    test('Part 2 carries the card, the preparation minute and the talk limit', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~card`), 'full');
      const cue = script.find((s) => s.kind === 'cue');
      assert.ok(cue, 'a cue step must exist');
      assert.ok(cue!.card?.bullets.length, 'the card needs its bullet prompts');
      assert.equal(cue!.prepSec, 60);
      assert.equal(cue!.maxSec, 120);
    });

    test('the discussion is framed as a move away from the card', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~frame`), 'full');
      const firstPart3 = script.find((s) => s.part === 3 && s.kind === 'question');
      assert.match(firstPart3!.say, /We've been talking about/i);
    });

    test('each topic and theme is announced once, where it starts', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[3].id}~leads`), 'full');
      const part1 = script.filter((s) => s.part === 1 && s.kind === 'question');
      // The three identity questions open the test and belong to no topic.
      const topicOpeners = part1.filter((s) => s.opensTopic);
      assert.equal(topicOpeners.length, 3, 'one opener per Part 1 topic');

      const part3 = script.filter((s) => s.part === 3 && s.kind === 'question');
      const themeOpeners = part3.filter((s) => s.opensTopic);
      assert.ok(themeOpeners.length >= 2, 'every Part 3 theme is announced');
      // Only the first one moves away from the card; the rest name the new theme.
      assert.match(themeOpeners[0].say, /We've been talking about/i);
      for (const step of themeOpeners.slice(1)) {
        assert.doesNotMatch(step.say, /We've been talking about/i);
        assert.match(step.say, /^let'?s\b/i);
      }
      for (const step of part3.filter((s) => !s.opensTopic)) {
        assert.doesNotMatch(step.say, /We've been talking about/i, 'the opening was asked twice');
      }
    });

    test('only the first Part 1 topic is introduced as the first', () => {
      // The connector depends on where the topic falls. Stored whole, a lead reading
      // "First, let's talk about what you do" still said "First" when that topic came
      // third.
      for (const block of TEST_BLOCKS) {
        const openers = buildScript(composeSet(`${block.id}~conn`), 'full').filter(
          (s) => s.part === 1 && s.opensTopic
        );
        assert.match(openers[0].say, /^Let's talk about /);
        for (const later of openers.slice(1)) {
          assert.match(later.say, /^Now let's move on to /, `${block.id}: ${later.say}`);
        }
      }
    });

    test('ends on the closing line', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~end`), 'full');
      assert.equal(script[script.length - 1].kind, 'closing');
    });
  });

  describe('timing', () => {
    test('a full test runs 11-14 minutes, like the real one', () => {
      const script = buildScript(composeSet(`${TEST_BLOCKS[0].id}~timing`), 'full');
      const seconds = script.reduce((sum, s) => sum + (s.prepSec || 0) + s.maxSec, 0);
      const minutes = seconds / 60;

      assert.ok(minutes >= 11, `too short: ${minutes.toFixed(1)} min`);
      assert.ok(minutes <= 14, `too long: ${minutes.toFixed(1)} min`);
    });

    test('Part 2 preparation is the official one minute', () => {
      assert.equal(TIMING.part2Prep, 60);
      assert.equal(TIMING.part2Talk, 120);
    });
  });
});
