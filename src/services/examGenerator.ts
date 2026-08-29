import { chatJSON } from './openaiClient.js';
import { getSetting } from './settingsService.js';
import type { IeltsSet } from '../config/ieltsBank.js';
import type { CefrSet } from '../config/cefrBank.js';

/**
 * Writes a fresh exam paper for one candidate.
 *
 * The static bank can only ever be shuffled; a heavy user meets every card eventually.
 * Generating each paper removes that ceiling.
 *
 * The thing that separates this from asking a general assistant for practice questions
 * is that the shape is not a request — it is checked. A general chat drifts: it gives
 * four questions where the format wants three, slides into teaching, adds commentary,
 * or turns Part 3 into more of Part 1. Here the prompt states the format exactly and
 * then `validate*` rejects anything that does not match, and a rejected paper falls
 * back to the bank rather than reaching the candidate. Prompt wording alone would not
 * hold; the check is what holds.
 *
 * Generation is best-effort throughout. Any failure — the model, the network, the
 * shape — returns null and the caller uses the bank.
 */

/** Shared rules. Everything the model must not do is stated as a rule, not a hope. */
const HOUSE_RULES = [
  'You are writing an exam paper, not talking to the candidate.',
  'Output only the questions themselves. No preamble, no numbering, no commentary,',
  'no explanations of what you wrote, no encouragement, no markdown.',
  'Never address the reader as a teacher would. Never mention that you are an AI.',
  'Every question must be answerable by speaking. Nothing requiring a written answer,',
  'a calculation, or specialist knowledge.',
  'Use natural international English, in the register of a real examiner.',
].join('\n');

const IELTS_PROMPT = `${HOUSE_RULES}

Write one IELTS Speaking paper.

PART 1 — three topics, exactly three questions each.
The first topic must be the candidate's home, work or studies — that is where the real
test always begins. The other two are familiar personal subjects: daily life, food,
travel, hobbies, weather, music, reading. All three must be different subjects.
Short, direct, answerable in twenty to thirty seconds. Present or habitual, not abstract.
The first question of each topic is the plain one that opens it ("Do you work, or are
you a student?"); the other two go deeper.
Every question must stand on its own. No question may depend on an earlier one for its
subject — never "What do you mainly use it for?", always "What do you mainly use the
internet for?" — and none may carry a transition such as "Let's talk about ...", which
the examiner says separately.

PART 2 — one cue card.
"cue" begins with "Describe". Exactly four "bullets": the first three begin with
"what", "where", "when", "who", "how" or "why"; the fourth begins with "and explain".
One "rounding" question, short, following on from the card.

PART 3 — exactly five questions that develop the Part 2 topic into general discussion.
Abstract and societal: causes, comparisons, consequences, the future, opinions about
people in general. Never about the candidate's own life — that is Part 1's job.

Reply with JSON in exactly this shape:
{"title":"short label for the paper",
 "part1":[{"topic":"","questions":["","",""]}],
 "part2":{"cue":"Describe ...","bullets":["","","","and explain ..."],"rounding":[""]},
 "part3":[{"theme":"","questions":["","","","",""]}]}`;

const CEFR_PROMPT = `${HOUSE_RULES}

Write one Multilevel Speaking paper (O'zbekiston Milliy Sertifikat format).

PART 1.1 — exactly three short personal questions. One sentence each, answerable in
thirty seconds.

PART 1.2 — two contrasting everyday situations the candidate compares.
They must be the same everyday activity done two different ways, so that a genuine
comparison is possible: studying two ways, travelling two ways, shopping two ways.
Two unrelated scenes give the candidate nothing to compare.
"leftCaption" and "rightCaption" name each scene in at most five words. They name it;
they do not describe it, because describing it would be the candidate's answer.
Then exactly two follow-up questions, in this order. The first asks which of the two
the candidate prefers or would choose, and why — both in one question, as the exam asks
it. The second is a wider question on the same subject: the drawbacks of the other one,
who it suits better, or what is changing about it. The second must stand on its own,
because it is asked after the candidate has already answered the first.

PART 2 — one topic with exactly three prompts.
The prompts move from description to problems to the future or to opinion, and together
they must fill two minutes of speaking. Not three ways of asking the same thing.

PART 3 — one statement presenting two opposing views, ending by asking the candidate
to discuss both sides and give their own opinion. One paragraph. The two views must be
genuinely arguable — a statement only one side of which can be defended gives the
candidate nothing to balance.

Reply with JSON in exactly this shape:
{"title":"short label for the paper",
 "part1_1":["","",""],
 "part1_2":{"topic":"","leftCaption":"","rightCaption":"","followUps":["",""]},
 "part2":{"topic":"","sceneCaption":"","prompts":["","",""]},
 "part3":{"statement":""}}`;

const isText = (v: any, min = 4, max = 400) =>
  typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;

const arrayOfText = (v: any, count: number, min = 4, max = 400) =>
  Array.isArray(v) && v.length === count && v.every((x) => isText(x, min, max));

function clean(v: any): string {
  return String(v || '')
    .trim()
    // Models like to number things even when told not to.
    .replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '')
    .replace(/\s+/g, ' ');
}

/** True only for a paper that matches the IELTS format exactly. */
function validateIelts(raw: any): IeltsSet | null {
  if (!raw || typeof raw !== 'object') return null;

  if (!Array.isArray(raw.part1) || raw.part1.length !== 3) return null;
  const part1 = raw.part1.map((t: any) => ({
    topic: clean(t?.topic),
    questions: Array.isArray(t?.questions) ? t.questions.map(clean) : [],
  }));
  if (!part1.every((t: any) => isText(t.topic, 2, 60) && arrayOfText(t.questions, 3, 8, 220))) {
    return null;
  }
  // Three identical topics would technically pass the shape check.
  if (new Set(part1.map((t: any) => t.topic.toLowerCase())).size !== 3) return null;

  // The examiner announces the topic; a question that announces it too says it twice,
  // and the announcement lands wherever that question is asked.
  const carriesLead = /^(?:now\s+)?(?:first,\s*)?let'?s\b|^we'?ve been talking\b/i;
  const part1Questions: string[] = part1.flatMap((t: any) => t.questions as string[]);
  if (part1Questions.some((q) => carriesLead.test(q))) return null;
  if (new Set(part1Questions.map((q) => q.toLowerCase())).size !== part1Questions.length) {
    return null;
  }

  const cue = clean(raw.part2?.cue);
  const bullets = Array.isArray(raw.part2?.bullets) ? raw.part2.bullets.map(clean) : [];
  const rounding = Array.isArray(raw.part2?.rounding) ? raw.part2.rounding.map(clean) : [];
  if (!/^describe\b/i.test(cue)) return null;
  if (!arrayOfText(bullets, 4, 4, 160)) return null;
  if (!/^and explain\b/i.test(bullets[3])) return null;
  if (!rounding.length || !isText(rounding[0], 8, 200)) return null;

  const themes = Array.isArray(raw.part3) ? raw.part3 : [];
  const part3 = themes.map((t: any) => ({
    theme: clean(t?.theme),
    questions: Array.isArray(t?.questions) ? t.questions.map(clean) : [],
  }));
  const totalPart3 = part3.reduce((n: number, t: any) => n + t.questions.length, 0);
  if (totalPart3 !== 5) return null;
  if (!part3.every((t: any) => isText(t.theme, 2, 60) && t.questions.every((q: any) => isText(q, 10, 260)))) {
    return null;
  }

  return {
    id: '',
    title: clean(raw.title) || 'Speaking practice',
    part1,
    part2: { cue, bullets, rounding: rounding.slice(0, 1) },
    part3,
  };
}

/** True only for a paper that matches the Multilevel format exactly. */
function validateCefr(raw: any): CefrSet | null {
  if (!raw || typeof raw !== 'object') return null;

  const personal = Array.isArray(raw.part1_1) ? raw.part1_1.map(clean) : [];
  if (!arrayOfText(personal, 3, 8, 160)) return null;

  const p12 = raw.part1_2 || {};
  const left = clean(p12.leftCaption);
  const right = clean(p12.rightCaption);
  const followUps = Array.isArray(p12.followUps) ? p12.followUps.map(clean) : [];
  // A long caption is a description, and a description is the candidate's answer.
  if (!isText(left, 3, 48) || !isText(right, 3, 48)) return null;
  if (left.split(/\s+/).length > 6 || right.split(/\s+/).length > 6) return null;
  if (!arrayOfText(followUps, 2, 8, 200)) return null;
  // Two follow-ups that are the same question pass the shape check and waste a minute
  // of the candidate's test.
  if (followUps[0].toLowerCase() === followUps[1].toLowerCase()) return null;

  const p2 = raw.part2 || {};
  const prompts = Array.isArray(p2.prompts) ? p2.prompts.map(clean) : [];
  if (!isText(p2.topic ? clean(p2.topic) : '', 3, 80)) return null;
  if (!arrayOfText(prompts, 3, 10, 240)) return null;
  if (new Set(prompts.map((q: string) => q.toLowerCase())).size !== 3) return null;

  const statement = clean(raw.part3?.statement);
  if (!isText(statement, 60, 700)) return null;
  if (!/\bopinion\b/i.test(statement)) return null;

  return {
    id: '',
    title: clean(raw.title) || clean(p12.topic) || 'Speaking practice',
    part1_1: { questions: personal },
    part1_2: {
      topic: clean(p12.topic) || `${left} and ${right}`,
      picture1Alt: left,
      picture2Alt: right,
      // No image was generated, so the question must ask about situations.
      questions: [
        'Compare these two situations. What are the main differences between them?',
        ...followUps,
      ],
    },
    part2: {
      topic: clean(p2.topic),
      pictureAlt: clean(p2.sceneCaption) || clean(p2.topic),
      prompts,
    },
    part3: { statement },
  };
}

async function generationEnabled(): Promise<boolean> {
  // Defaults on; an admin can switch back to the bank if cost or quality demands it.
  return (await getSetting('ai_generated_questions')) !== 'false';
}

function avoidLine(recentTitles: string[]): string {
  const seen = recentTitles.filter(Boolean).slice(0, 6);
  if (!seen.length) return '';
  return `\n\nThis candidate has recently been given papers on: ${seen.join('; ')}.\nChoose clearly different subject matter.`;
}

/**
 * One attempt, then one retry. A second failure means falling back to the bank, which
 * is cheaper and faster than arguing with the model.
 */
async function generate<T>(
  prompt: string,
  validate: (raw: any) => T | null,
  label: string
): Promise<T | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await chatJSON({
        messages: [
          { role: 'system', content: prompt },
          { role: 'user', content: 'Write the paper.' },
        ],
        // High enough for genuine variety, low enough to stay inside the format.
        temperature: 1,
        maxTokens: 1400,
        timeoutMs: 45_000,
      });

      const valid = validate(raw);
      if (valid) return valid;

      console.warn(`[exam-generator] ${label}: attempt ${attempt} did not match the format`);
    } catch (err: any) {
      console.warn(`[exam-generator] ${label}: attempt ${attempt} failed — ${err?.message}`);
    }
  }
  return null;
}

export async function generateIeltsPaper(recentTitles: string[] = []): Promise<IeltsSet | null> {
  if (!(await generationEnabled())) return null;
  return generate(IELTS_PROMPT + avoidLine(recentTitles), validateIelts, 'ielts');
}

export async function generateCefrPaper(recentTitles: string[] = []): Promise<CefrSet | null> {
  if (!(await generationEnabled())) return null;
  return generate(CEFR_PROMPT + avoidLine(recentTitles), validateCefr, 'cefr');
}

/** Exposed for the tests, which check the format guard rather than the model. */
export const __validators = { validateIelts, validateCefr };
