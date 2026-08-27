import {
  PERSONAL_QUESTIONS,
  COMPARE_PAIRS,
  PART2_TASKS,
  PART3_STATEMENTS,
} from './cefrPool.js';

/**
 * Draws a Multilevel Speaking test (O'zbekiston Milliy Sertifikat) from the pool.
 *
 * Follows the exam's four parts: 1.1 short personal questions, 1.2 compare two scenes,
 * 2 talk on a topic against three prompts, 3 argue both sides of a statement.
 *
 * A test is identified by a seed and rebuilt deterministically from it, so nothing
 * needs storing beyond that string. Each part is drawn independently — three fixed
 * sets meant a second attempt repeated the first.
 */

export interface CefrSet {
  id: string;
  title: string;
  part1_1: { questions: string[] };
  part1_2: {
    topic: string;
    picture1Url?: string;
    picture2Url?: string;
    picture1Alt: string;
    picture2Alt: string;
    questions: string[];
  };
  part2: {
    topic: string;
    pictureUrl?: string;
    pictureAlt: string;
    prompts: string[];
  };
  part3: { statement: string };
}

export interface CefrScriptStep {
  i: number;
  part: '1.1' | '1.2' | '2' | '3' | 'intro' | 'closing';
  kind: 'frame' | 'question' | 'task' | 'closing';
  say: string;
  pictures?: {
    type: 'comparison' | 'contextual';
    pic1Url?: string;
    pic2Url?: string;
    pic1Alt?: string;
    pic2Alt?: string;
  };
  prompts?: string[];
  prepSec?: number;
  maxSec: number;
}

export const CEFR_TIMING = {
  part1_1: 30,
  part1_2_q4: 45,
  part1_2_q5: 30,
  part1_2_q6: 30,
  part2Prep: 60,
  part2Talk: 120,
  part3Prep: 60,
  part3Talk: 120,
};

const SHAPE = {
  personalQuestions: 3,
  compareFollowUps: 2,
};

// ── Deterministic sampling ──────────────────────────────────────────────────

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRandom(seed: string): () => number {
  let a = hashSeed(seed) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample<T>(items: readonly T[], count: number, rand: () => number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < count && pool.length) {
    out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  }
  return out;
}

function pickOne<T>(items: readonly T[], rand: () => number): T {
  return items[Math.floor(rand() * items.length)];
}

// ── Composition ─────────────────────────────────────────────────────────────

/**
 * Rebuilds the exact test a seed refers to.
 *
 * Seeds are `pairId~nonce`. An id from before this change resolves to whichever pair
 * hashes from it, so tests already in progress keep working.
 */
export function composeCefrSet(seed: string): CefrSet {
  const rand = makeRandom(seed);

  const pairId = seed.split('~')[0];
  const pair =
    COMPARE_PAIRS.find((p) => p.id === pairId) ||
    COMPARE_PAIRS[hashSeed(seed) % COMPARE_PAIRS.length];

  const personal = sample(PERSONAL_QUESTIONS, SHAPE.personalQuestions, rand);
  const followUps = sample(pair.followUps, SHAPE.compareFollowUps, rand);
  const task = pickOne(PART2_TASKS, rand);
  const statement = pickOne(PART3_STATEMENTS, rand);

  // Without a real image the candidate is comparing two described situations, so the
  // question has to say that. Calling them pictures when none are shown is the reason
  // "describe what you can see" used to have nothing to describe.
  const hasImages = Boolean(pair.left.imageUrl && pair.right.imageUrl);
  const compareQuestion = hasImages
    ? 'Describe and compare what you can see in these two pictures.'
    : 'Compare these two situations. What are the main differences between them?';

  return {
    id: seed,
    title: pair.topic,
    part1_1: { questions: personal },
    part1_2: {
      topic: pair.topic,
      picture1Url: pair.left.imageUrl,
      picture2Url: pair.right.imageUrl,
      picture1Alt: pair.left.caption,
      picture2Alt: pair.right.caption,
      questions: [compareQuestion, ...followUps],
    },
    part2: {
      topic: task.topic,
      pictureUrl: task.scene.imageUrl,
      pictureAlt: task.scene.caption,
      prompts: task.prompts,
    },
    part3: { statement: statement.statement },
  };
}

/** How many candidate seeds to weigh up before settling on one. */
const SEED_CANDIDATES = 16;

/**
 * A seed for a new test, avoiding what this person has seen recently.
 *
 * Avoiding only the comparison still repeated the Part 2 topic and the Part 3
 * statement, since those are drawn independently. Several candidates are composed and
 * the one overlapping least with recent tests wins. Recomposing the recent seeds is
 * cheap because composition is pure — a past test's content is recoverable from its
 * id alone.
 */
export function pickCefrSet(excludeIds?: string | string[]): CefrSet {
  const recentIds = (Array.isArray(excludeIds) ? excludeIds : excludeIds ? [excludeIds] : [])
    .filter(Boolean)
    .map(String);

  const recentPairs = recentIds.map((id) => id.split('~')[0]);

  const seenTasks = new Set<string>();
  const seenStatements = new Set<string>();
  const seenQuestions = new Set<string>();
  for (const id of recentIds) {
    try {
      const past = composeCefrSet(id);
      seenTasks.add(past.part2.topic);
      seenStatements.add(past.part3.statement);
      past.part1_1.questions.forEach((q) => seenQuestions.add(q));
    } catch {
      // A malformed stored id must not stop a new test being handed out.
    }
  }

  const fresh = COMPARE_PAIRS.filter((p) => !recentPairs.includes(p.id));
  const pool = fresh.length ? fresh : COMPARE_PAIRS.filter((p) => p.id !== recentPairs[0]);
  const pairs = pool.length ? pool : COMPARE_PAIRS;

  let best: CefrSet | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < SEED_CANDIDATES; i++) {
    const pair = pairs[Math.floor(Math.random() * pairs.length)];
    const candidate = composeCefrSet(`${pair.id}~${Math.random().toString(36).slice(2, 10)}`);

    // A repeated long task weighs more than a repeated one-line opener.
    let score = 0;
    if (seenTasks.has(candidate.part2.topic)) score += 4;
    if (seenStatements.has(candidate.part3.statement)) score += 4;
    for (const q of candidate.part1_1.questions) if (seenQuestions.has(q)) score += 1;

    if (score < bestScore) {
      bestScore = score;
      best = candidate;
      if (score === 0) break;
    }
  }

  return best || composeCefrSet(`${pairs[0].id}~${Math.random().toString(36).slice(2, 10)}`);
}

export function getCefrSet(id: string): CefrSet | null {
  if (!id) return null;
  return composeCefrSet(id);
}

export const CEFR_POOL_SIZE = {
  personalQuestions: PERSONAL_QUESTIONS.length,
  comparePairs: COMPARE_PAIRS.length,
  part2Tasks: PART2_TASKS.length,
  part3Statements: PART3_STATEMENTS.length,
};

// ── Script ──────────────────────────────────────────────────────────────────

export function buildCefrScript(set: CefrSet, examinerName: string = 'Sarah'): CefrScriptStep[] {
  const steps: CefrScriptStep[] = [];
  let i = 0;

  steps.push({
    i: i++,
    part: 'intro',
    kind: 'frame',
    say: `Good morning. My name is ${examinerName}, your examiner. We are going to conduct a mock Multilevel Speaking test. Let's begin.`,
    maxSec: 0,
  });

  // Part 1.1 — short personal questions.
  set.part1_1.questions.forEach((q) => {
    steps.push({ i: i++, part: '1.1', kind: 'question', say: q, maxSec: CEFR_TIMING.part1_1 });
  });

  // Part 1.2 — compare, then two follow-ups.
  set.part1_2.questions.forEach((q, idx) => {
    steps.push({
      i: i++,
      part: '1.2',
      kind: 'question',
      say: q,
      pictures: {
        type: 'comparison',
        pic1Url: set.part1_2.picture1Url,
        pic2Url: set.part1_2.picture2Url,
        pic1Alt: set.part1_2.picture1Alt,
        pic2Alt: set.part1_2.picture2Alt,
      },
      maxSec: idx === 0 ? CEFR_TIMING.part1_2_q4 : CEFR_TIMING.part1_2_q5,
    });
  });

  // Part 2 — topic with three prompts.
  steps.push({
    i: i++,
    part: '2',
    kind: 'task',
    say: `Topic: ${set.part2.topic}. Please address the following three points:`,
    pictures: {
      type: 'contextual',
      pic1Url: set.part2.pictureUrl,
      pic1Alt: set.part2.pictureAlt,
    },
    prompts: set.part2.prompts,
    prepSec: CEFR_TIMING.part2Prep,
    maxSec: CEFR_TIMING.part2Talk,
  });

  // Part 3 — both sides of a statement.
  steps.push({
    i: i++,
    part: '3',
    kind: 'task',
    say: set.part3.statement,
    prepSec: CEFR_TIMING.part3Prep,
    maxSec: CEFR_TIMING.part3Talk,
  });

  steps.push({
    i: i++,
    part: 'closing',
    kind: 'closing',
    say: 'Thank you. That is the end of your Multilevel Speaking test.',
    maxSec: 0,
  });

  return steps;
}
