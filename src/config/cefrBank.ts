import {
  PERSONAL_QUESTIONS,
  PERSONAL_QUESTION_THEMES,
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
  /**
   * Position within Part 1, which the real exam numbers 1 to 6 straight through both
   * of its sections rather than restarting at 1.2. The screen shows this, so a
   * candidate knows where they are the way they would in the exam hall.
   */
  qNo?: number;
  /** Total questions in Part 1, so the screen can say "4 of 6" without counting. */
  qTotal?: number;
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

/**
 * What each part is worth, and the level it is written to test.
 *
 * The Multilevel Speaking section is marked out of 21 raw marks — five for each of the
 * first three parts and six for Part 3 — and that total is converted to the 0-75 score
 * printed on the certificate. Marking used to ask the model for a level per part and a
 * total out of 75 in the same breath, with no arithmetic tying the two together.
 */
export const CEFR_MARKS = {
  part1_1: { max: 5, target: 'A2' },
  part1_2: { max: 5, target: 'B1' },
  part2: { max: 5, target: 'B2' },
  part3: { max: 6, target: 'C1' },
} as const;

/** The raw total the four parts add up to. */
export const CEFR_RAW_MAX =
  CEFR_MARKS.part1_1.max + CEFR_MARKS.part1_2.max + CEFR_MARKS.part2.max + CEFR_MARKS.part3.max;

/** The score the certificate reports. */
export const CEFR_SCALED_MAX = 75;

/**
 * Where each CEFR band starts on the reported 0-75 scale.
 *
 * Ordered high to low: the first threshold a score clears is its band.
 */
export const CEFR_BANDS = [
  { level: 'C1', min: 65 },
  { level: 'B2', min: 51 },
  { level: 'B1', min: 38 },
  { level: 'A2', min: 20 },
  { level: 'A1', min: 0 },
] as const;

export function cefrBandFor(score: number): string {
  return CEFR_BANDS.find((b) => score >= b.min)?.level || 'A1';
}

const SHAPE = {
  personalQuestions: 3,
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

  // One question from each of three different themes, so a candidate is not asked
  // about their free time three times over.
  const themes = sample(PERSONAL_QUESTION_THEMES, SHAPE.personalQuestions, rand);
  const personal = themes.map((t) => pickOne(t.questions, rand));
  // Question 5 is always the preference, question 6 a wider question on the same
  // subject. Drawing both at random could ask "why do you prefer it?" of a candidate
  // who had never been asked which they preferred — or ask the two in that order.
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
      questions: [compareQuestion, pair.preference, pickOne(pair.extensions, rand)],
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

/**
 * What the examiner says between the parts.
 *
 * The real test is run by a recording that briefs the candidate before each part —
 * how many questions are coming, how long they have, whether there is preparation
 * time. This mock said one sentence at the very start and then jumped straight into
 * questions, so a candidate met Part 2's two-minute turn with no warning that it was
 * coming or that a preparation minute went with it.
 */
const FRAMES = {
  intro: (name: string) =>
    `Good morning. My name is ${name}, and I am your examiner today. This is the Speaking section of the Multilevel examination. There are four parts and the whole test takes about fifteen minutes. Your answers are being recorded. Let us begin.`,
  part1_1:
    'Part one, section one. I am going to ask you three short questions about yourself. There is no preparation time, and you have thirty seconds to answer each question.',
  part1_2: (topic: string) =>
    `Part one, section two. In front of you are two contrasting situations: ${topic}. I am going to ask you three questions about them. You have forty-five seconds for the first question, and thirty seconds for each of the other two.`,
  part2:
    'Part two. You are going to speak on one topic for two minutes. You must cover all three points shown in front of you. You have one minute to prepare, and you may make notes.',
  part3:
    'Part three. I am going to give you a statement that presents two opposing views. You should discuss both points of view and then give your own opinion. You have one minute to prepare and two minutes to speak.',
  closing:
    'Thank you. That is the end of the Speaking section of the Multilevel examination.',
};

export function buildCefrScript(set: CefrSet, examinerName: string = 'Sarah'): CefrScriptStep[] {
  const steps: CefrScriptStep[] = [];
  let i = 0;

  const comparison = {
    type: 'comparison' as const,
    pic1Url: set.part1_2.picture1Url,
    pic2Url: set.part1_2.picture2Url,
    pic1Alt: set.part1_2.picture1Alt,
    pic2Alt: set.part1_2.picture2Alt,
  };
  const contextual = {
    type: 'contextual' as const,
    pic1Url: set.part2.pictureUrl,
    pic1Alt: set.part2.pictureAlt,
  };

  // Part 1 is numbered straight through both sections in the real exam.
  const qTotal = set.part1_1.questions.length + set.part1_2.questions.length;
  let qNo = 0;

  steps.push({
    i: i++,
    part: 'intro',
    kind: 'frame',
    say: FRAMES.intro(examinerName),
    maxSec: 0,
  });

  // Part 1.1 — short personal questions, no preparation.
  steps.push({ i: i++, part: '1.1', kind: 'frame', say: FRAMES.part1_1, maxSec: 0 });
  set.part1_1.questions.forEach((q) => {
    steps.push({
      i: i++,
      part: '1.1',
      kind: 'question',
      say: q,
      maxSec: CEFR_TIMING.part1_1,
      qNo: ++qNo,
      qTotal,
    });
  });

  // Part 1.2 — compare the two situations, then two follow-ups. The material is on
  // screen from the briefing onwards, as it is in the exam hall.
  steps.push({
    i: i++,
    part: '1.2',
    kind: 'frame',
    say: FRAMES.part1_2(set.part1_2.topic),
    pictures: comparison,
    maxSec: 0,
  });
  set.part1_2.questions.forEach((q, idx) => {
    steps.push({
      i: i++,
      part: '1.2',
      kind: 'question',
      say: q,
      pictures: comparison,
      maxSec: idx === 0 ? CEFR_TIMING.part1_2_q4 : CEFR_TIMING.part1_2_q5,
      qNo: ++qNo,
      qTotal,
    });
  });

  // Part 2 — two minutes on one topic, covering three given points.
  steps.push({
    i: i++,
    part: '2',
    kind: 'frame',
    say: FRAMES.part2,
    pictures: contextual,
    maxSec: 0,
  });
  steps.push({
    i: i++,
    part: '2',
    kind: 'task',
    say: `Your topic is: ${set.part2.topic}. Please cover the following three points.`,
    pictures: contextual,
    prompts: set.part2.prompts,
    prepSec: CEFR_TIMING.part2Prep,
    maxSec: CEFR_TIMING.part2Talk,
  });

  // Part 3 — both sides of a statement, then the candidate's own opinion.
  steps.push({ i: i++, part: '3', kind: 'frame', say: FRAMES.part3, maxSec: 0 });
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
    say: FRAMES.closing,
    maxSec: 0,
  });

  return steps;
}
