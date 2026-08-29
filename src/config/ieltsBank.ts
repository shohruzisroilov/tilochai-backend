import {
  PART1_POOL,
  TEST_BLOCKS,
  type Part1Topic,
  type Part2Card,
  type Part3Theme,
} from './ieltsPool.js';

export type { Part1Topic, Part2Card, Part3Theme };

/**
 * Draws an IELTS Speaking test from the question pool.
 *
 * A test is identified by a seed of the form `blockId~nonce`, stored as the test's
 * setId. Composition is a pure function of that seed, so a test can be rebuilt on any
 * later request without storing the questions themselves.
 *
 * This replaces eight fixed sets that each produced the same test every time. Drawing
 * three Part 1 topics from nineteen, and sampling the questions inside them, gives
 * roughly nine thousand distinct openings across the eight Part 2 cards.
 */

export interface IeltsSet {
  id: string;
  title: string;
  part1: Part1Topic[];
  part2: Part2Card;
  part3: Part3Theme[];
}

export interface ScriptStep {
  i: number;
  part: number;
  kind: 'frame' | 'question' | 'cue' | 'rounding' | 'closing';
  say: string;
  cardSay?: string;
  card?: { cue: string; bullets: string[] } | null;
  startSay?: string;
  prepSec?: number;
  maxSec: number;
  /**
   * This step's wording carries the examiner's move onto a new topic or theme.
   *
   * The examiner model may rewrite a question from what the candidate just said, but
   * not one of these: rewriting it drops the transition and the test changes subject
   * with no signal.
   */
  opensTopic?: boolean;
}

const getOpening = (examinerName: string = 'Sarah Jenkins') => [
  `Good day. My name is ${examinerName}. Can you tell me your full name, please?`,
  "And what can I call you?",
  "Can you tell me where you're from?",
];

const PART1_LEAD = "Now, in this first part, I'd like to ask you some questions about yourself.";

const PART2_FRAME =
  "Now, I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. " +
  "Before you talk, you'll have one minute to think about what you're going to say. " +
  "You can make some notes if you wish. Do you understand?";

const PART2_START = "All right? Remember, you have one to two minutes for this. Don't worry if I stop you. I'll tell you when the time is up. Can you start speaking now, please?";

const PART2_ROUND_LEAD = "Thank you.";

const CLOSING = "Thank you. That is the end of the speaking test.";

/**
 * Matches the real test: 4-5 minutes on Part 1, 3-4 on Part 2 including preparation,
 * 4-5 on Part 3 — 11 to 14 minutes in total.
 *
 * The previous timings ran to about eighteen minutes, mostly because Part 1 asked
 * twelve questions at 35 seconds each. A real Part 1 is nine to eleven short answers.
 */
export const TIMING = {
  /** Identity questions at the very start — name, what to call you, where from. */
  identity: 20,
  /** Examiner framing that is spoken but not answered. */
  frame: 0,
  part1: 30,
  part2Prep: 60,
  part2Talk: 120,
  part2Round: 25,
  part3: 55,
};

/** How much of the pool one test draws. */
const SHAPE = {
  part1Topics: 3,
  part1QuestionsPerTopic: 3,
  part3Questions: 5,
  quickPart1Topics: 1,
  quickPart1Questions: 3,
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

/** mulberry32 — small, fast, and good enough to shuffle a question list. */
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

// ── Composition ─────────────────────────────────────────────────────────────

function blockFor(seed: string) {
  const blockId = seed.split('~')[0];
  return TEST_BLOCKS.find((b) => b.id === blockId) || TEST_BLOCKS[hashSeed(seed) % TEST_BLOCKS.length];
}

/**
 * Rebuilds the exact test a seed refers to.
 *
 * A seed with no `~` is a set id from before this change; it still resolves, so tests
 * that were already in progress keep working.
 */
/**
 * The three Part 1 topics, in the order the examiner will ask them.
 *
 * The first is always one of the openers — the real test starts Part 1 on the
 * candidate's home, work or studies before it moves to anything else. After that no
 * two topics may come from the same group, so a candidate is not asked about their
 * home and then about where they live.
 */
function samplePart1Topics(rand: () => number, count: number): Part1Topic[] {
  const openers = PART1_POOL.filter((t) => t.opener);
  const first = openers[Math.floor(rand() * openers.length)] || PART1_POOL[0];

  const chosen: Part1Topic[] = [first];
  const groups = new Set<string>(first.group ? [first.group] : []);

  const rest = PART1_POOL.filter((t) => t !== first);
  for (const topic of sample(rest, rest.length, rand)) {
    if (chosen.length >= count) break;
    if (topic.group && groups.has(topic.group)) continue;
    chosen.push(topic);
    if (topic.group) groups.add(topic.group);
  }

  return chosen;
}

/**
 * The Part 3 questions, theme by theme.
 *
 * Sampling every question of every theme into one pot and grouping afterwards let the
 * themes interleave and shuffled the questions inside them — but a theme's questions
 * are written to build, from the concrete to the abstract. Themes are worked through
 * in the order the pool sets them, and within a theme the questions keep their order.
 */
function samplePart3(themes: Part3Theme[], total: number, rand: () => number): Part3Theme[] {
  // Handed out a question at a time, round by round, so the themes stay balanced and
  // the earlier ones take the remainder.
  const counts = themes.map(() => 0);
  let left = total;
  let handedOut = true;
  while (left > 0 && handedOut) {
    handedOut = false;
    for (let i = 0; i < themes.length && left > 0; i++) {
      if (counts[i] >= themes[i].questions.length) continue;
      counts[i]++;
      left--;
      handedOut = true;
    }
  }

  return themes
    .map((theme, i) => {
      // The theme's own first question always opens it — it is the one written to
      // follow the transition, and the rest develop from there.
      const followUps = theme.questions.map((_, qi) => qi).slice(1);
      const picked = sample(followUps, Math.max(counts[i] - 1, 0), rand).sort((a, b) => a - b);
      return {
        theme: theme.theme,
        lead: theme.lead,
        questions: (counts[i] > 0 ? [0, ...picked] : []).map((qi) => theme.questions[qi]),
      };
    })
    .filter((t) => t.questions.length > 0);
}

export function composeSet(seed: string): IeltsSet {
  const block = blockFor(seed);
  const rand = makeRandom(seed);

  const topics = samplePart1Topics(rand, SHAPE.part1Topics).map((topic) => ({
    topic: topic.topic,
    subject: topic.subject,
    group: topic.group,
    opener: topic.opener,
    opening: topic.opening,
    // The examiner opens a topic on its plain question and then goes deeper.
    questions: [
      topic.opening,
      ...sample(topic.questions, Math.max(SHAPE.part1QuestionsPerTopic - 1, 0), rand),
    ],
  }));

  // Part 3 stays tied to the card, but not every question is asked every time.
  const part3 = samplePart3(block.part3, SHAPE.part3Questions, rand);

  return { id: seed, title: block.title, part1: topics, part2: block.part2, part3 };
}

/** How many candidate seeds to weigh up before settling on one. */
const SEED_CANDIDATES = 16;

/**
 * A seed for a new test, avoiding what this person has seen recently.
 *
 * Two things are avoided, not one. Excluding the Part 2 card alone still repeated
 * Part 1 questions by the third test, because three topics drawn from nineteen
 * collide quickly and a repeated topic then re-draws from the same short question
 * list. So several candidate seeds are composed and the one that overlaps least with
 * the recent tests wins.
 *
 * Recomposing the recent seeds is what makes this cheap: composition is pure, so the
 * exact questions a past test asked can be recovered from its id alone — nothing
 * extra needs storing.
 */
export function pickSet(excludeIds?: string | string[]): IeltsSet {
  const recentIds = (Array.isArray(excludeIds) ? excludeIds : excludeIds ? [excludeIds] : [])
    .filter(Boolean)
    .map(String);

  const recentCards = recentIds.map((id) => id.split('~')[0]);

  const seenTopics = new Set<string>();
  const seenQuestions = new Set<string>();
  for (const id of recentIds) {
    try {
      for (const topic of composeSet(id).part1) {
        seenTopics.add(topic.topic);
        topic.questions.forEach((q) => seenQuestions.add(q));
      }
    } catch {
      // A malformed stored id should never stop a new test being handed out.
    }
  }

  const fresh = TEST_BLOCKS.filter((b) => !recentCards.includes(b.id));
  const pool = fresh.length ? fresh : TEST_BLOCKS.filter((b) => b.id !== recentCards[0]);
  const cards = pool.length ? pool : TEST_BLOCKS;

  let best: IeltsSet | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < SEED_CANDIDATES; i++) {
    const block = cards[Math.floor(Math.random() * cards.length)];
    const seed = `${block.id}~${Math.random().toString(36).slice(2, 10)}`;
    const candidate = composeSet(seed);

    // A repeated topic is worse than a repeated question inside a fresh topic.
    let score = 0;
    for (const topic of candidate.part1) {
      if (seenTopics.has(topic.topic)) score += 3;
      for (const q of topic.questions) if (seenQuestions.has(q)) score += 1;
    }

    if (score < bestScore) {
      bestScore = score;
      best = candidate;
      if (score === 0) break;
    }
  }

  return best || composeSet(`${cards[0].id}~${Math.random().toString(36).slice(2, 10)}`);
}

export function getSet(id: string): IeltsSet | null {
  if (!id) return null;
  return composeSet(id);
}

export const SET_COUNT = TEST_BLOCKS.length;

/** Exposed for the tests, which assert the pool is big enough to be worth drawing from. */
export const POOL_SIZE = {
  part1Topics: PART1_POOL.length,
  blocks: TEST_BLOCKS.length,
};

// ── Script ──────────────────────────────────────────────────────────────────

function topicTail(cue: string): string {
  return cue.replace(/^Describe\s+/i, '').replace(/\.$/, '');
}

/**
 * Overlays the follow-up questions the examiner model wrote onto a rebuilt script.
 *
 * The script is recomposed from the paper on every read, so a generated question would
 * otherwise exist only in the one response that first carried it: the candidate heard
 * it, a resumed test asked the scripted line instead, and the marker was shown a third
 * version. Storing the overrides and replaying them here keeps all three the same.
 */
export function applyAdaptive(
  script: ScriptStep[],
  adaptive: Record<string, unknown> | null | undefined
): ScriptStep[] {
  if (!adaptive || typeof adaptive !== 'object') return script;

  const out = [...script];
  for (const [index, say] of Object.entries(adaptive)) {
    const i = Number(index);
    if (!Number.isInteger(i) || !out[i]) continue;
    if (typeof say !== 'string' || !say.trim()) continue;
    out[i] = { ...out[i], say: say.trim() };
  }
  return out;
}

export function buildScript(
  set: IeltsSet,
  mode: 'full' | 'quick' = 'full',
  examinerName: string = 'Sarah Jenkins'
): ScriptStep[] {
  const steps: ScriptStep[] = [];
  const push = (s: Omit<ScriptStep, 'i'>) => steps.push({ ...s, i: steps.length });
  const opening = getOpening(examinerName);

  /**
   * The examiner names the topic before its first question and then just asks.
   *
   * The lead used to live inside the question text, and questions are sampled — so it
   * arrived wherever that question landed, or not at all.
   */
  let topicsAsked = 0;
  const askTopic = (topic: Part1Topic, questions: string[]) => {
    // A paper written by the examiner model names no subject of its own, and without
    // a fallback its Part 1 ran nine questions with no sign of the topic changing.
    const subject = topic.subject || topic.topic.toLowerCase();
    const lead =
      topicsAsked++ === 0
        ? `Let's talk about ${subject}.`
        : `Now let's move on to ${subject}.`;

    questions.forEach((say, idx) => {
      push({
        part: 1,
        kind: 'question',
        say: idx === 0 ? `${lead} ${say}` : say,
        maxSec: TIMING.part1,
        opensTopic: idx === 0,
      });
    });
  };

  if (mode === 'quick') {
    opening.slice(0, 2).forEach((say) =>
      push({ part: 1, kind: 'question', say, maxSec: TIMING.identity })
    );
    push({ part: 1, kind: 'frame', say: PART1_LEAD, maxSec: TIMING.frame });

    set.part1.slice(0, SHAPE.quickPart1Topics).forEach((topic) => {
      askTopic(topic, topic.questions.slice(0, SHAPE.quickPart1Questions));
    });

    push({ part: 1, kind: 'closing', say: CLOSING, maxSec: 0 });
    return steps;
  }

  opening.forEach((say) => push({ part: 1, kind: 'question', say, maxSec: TIMING.identity }));
  push({ part: 1, kind: 'frame', say: PART1_LEAD, maxSec: TIMING.frame });

  set.part1.forEach((topic) => askTopic(topic, topic.questions));

  push({
    part: 2,
    kind: 'cue',
    say: PART2_FRAME,
    cardSay: `Here is your topic. ${set.part2.cue}`,
    card: { cue: set.part2.cue, bullets: set.part2.bullets },
    startSay: PART2_START,
    prepSec: TIMING.part2Prep,
    maxSec: TIMING.part2Talk,
  });

  set.part2.rounding.forEach((say, idx) => {
    push({
      part: 2,
      kind: 'rounding',
      say: idx === 0 ? `${PART2_ROUND_LEAD} ${say}` : say,
      maxSec: TIMING.part2Round,
    });
  });

  set.part3.forEach((block, idx) => {
    block.questions.forEach((say, qIdx) => {
      let framed = say;
      if (qIdx === 0) {
        // The discussion opens as a move away from the card, the way an examiner
        // opens it; every theme after the first is announced as a change of subject.
        framed =
          idx === 0
            ? `We've been talking about ${topicTail(set.part2.cue)}, and I'd like to discuss one or two more general questions related to this. ${say}`
            : `${block.lead || `Let's move on to talk about ${block.theme.toLowerCase()}.`} ${say}`;
      }
      push({ part: 3, kind: 'question', say: framed, maxSec: TIMING.part3, opensTopic: qIdx === 0 });
    });
  });

  push({ part: 3, kind: 'closing', say: CLOSING, maxSec: 0 });
  return steps;
}
