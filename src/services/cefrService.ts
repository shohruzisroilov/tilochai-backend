import { chatJSON, getGraderModel, type Transcript } from './openaiClient.js';
import {
  CEFR_MARKS,
  CEFR_RAW_MAX,
  CEFR_SCALED_MAX,
  CEFR_BANDS,
  cefrBandFor,
} from '../config/cefrBank.js';

/**
 * Multilevel Speaking marking (O'zbekiston Milliy Sertifikat), on OpenAI.
 *
 * Same two-stage shape as ieltsService: Whisper transcribes each answer, then the chat
 * model marks the transcripts together with the delivery metrics that survive
 * transcription (pace, hesitation, clarity).
 *
 * What the model is asked for, and what it is not, matters here. The real exam awards
 * raw marks — five for each of Parts 1.1, 1.2 and 2, six for Part 3 — and converts the
 * 21-mark total to the 0-75 score on the certificate. This used to ask the model for a
 * CEFR letter per part and, separately, a total out of 75, with nothing tying the two
 * together: a paper marked B2 on every part could come back as 41, which is B1. The
 * model now supplies only the raw marks and the comments. The total, the scaled score
 * and the band are arithmetic, done here.
 *
 * The criteria are the exam's own four — grammatical range and accuracy, vocabulary,
 * fluency, coherence and cohesion. Pronunciation is not one of them, so it is no
 * longer scored; it is reported separately as an unmarked note, because a candidate
 * practising for the exam still benefits from hearing about it.
 */

export interface CefrAnswerItem {
  part: string;
  question: string;
  audio?: Buffer | null;
  mime?: string;
  durationMs?: number;
  /**
   * Transcribed while the test was running. Present for every answer in a normal test;
   * absent only when that work failed, in which case the answer is reported as
   * unrecorded rather than transcribed a second time here.
   */
  transcript?: Transcript | null;
}

const SYSTEM = `You are a certified examiner marking the Speaking section of the Uzbekistan
Multilevel examination (O'zbekiston Milliy Sertifikat).

THE FORMAT YOU ARE MARKING
Part 1.1 — three short personal questions, thirty seconds each. Written to test A2.
Part 1.2 — compare two contrasting situations, then two follow-up questions. Tests B1.
Part 2 — a two-minute talk on one topic covering three given points. Tests B2.
Part 3 — two minutes discussing both sides of a statement, then the candidate's own
opinion. Tests C1.

HOW TO AWARD THE MARKS
Part 1.1 out of ${CEFR_MARKS.part1_1.max}. Part 1.2 out of ${CEFR_MARKS.part1_2.max}.
Part 2 out of ${CEFR_MARKS.part2.max}. Part 3 out of ${CEFR_MARKS.part3.max}.
Half marks are allowed. Mark each part against the level that part is written to test:
 - Full marks: the candidate performs comfortably at that level throughout.
 - Around two thirds: the task is completed, but below the target level.
 - Around a third: a relevant answer that is short, halting or off the point.
 - Zero: no answer, or nothing usable.
A candidate who ignores the task set — describes instead of comparing, gives one side
where both were asked for, skips the three points — cannot score in the top band of
that part however fluent they sound.

THE FOUR CRITERIA
Grammatical Range and Accuracy, Vocabulary, Fluency, Coherence and Cohesion.
Mark each out of 5 across the test as a whole. There is no pronunciation mark in this
exam; comment on pronunciation separately in "pronunciationNote", and say there that it
is not part of the official score and was judged on intelligibility from the recording,
not on accent.

READING THE DELIVERY METRICS
Each answer carries metrics measured from the recording: wpm is words per minute
(natural speech is roughly 120-160), pauses counts silences over 1.5 seconds, and
clarity is how cleanly the speech was recognised (above -0.3 is clear, below -0.6 means
the recogniser struggled). Use pace and pauses for Fluency. Use clarity, and any sign of
words being mis-recognised, for the pronunciation note only.

DO NOT total the marks, work out a score out of 75, or name a CEFR level. That is
calculated from your marks.

Never invent an answer the candidate did not give. Every comment must point at
something actually said, and name it. Write in plain English, no markdown, no bullet
characters, no emoji — the app formats the output.

Also pick the single answer that would gain the most from being said better, quote it
in "betterAnswer.original" exactly as the candidate said it, rewrite it at the level the
part is testing in "betterAnswer.improved", and say in one sentence what changed and why
in "betterAnswer.explanation".

Reply with a JSON object and nothing else, in this exact shape:
{"partPerformance":{"part1_1":{"mark":0,"comment":""},"part1_2":{"mark":0,"comment":""},
"part2":{"mark":0,"comment":""},"part3":{"mark":0,"comment":""}},
"criteria":{"grammar":{"mark":0,"comment":""},"vocabulary":{"mark":0,"comment":""},
"fluency":{"mark":0,"comment":""},"coherence":{"mark":0,"comment":""}},
"pronunciationNote":"",
"betterAnswer":{"original":"","improved":"","explanation":""},
"strengths":[""],"weaknesses":[""],"improvementPlan":[""]}`;

/** A mark, cleaned to something the exam could actually award. */
function parseMark(raw: any, max: number): number {
  const n = Number(String(raw ?? '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n)) return 0;
  // Half marks are awarded; a third of a mark is not.
  return Math.min(Math.max(Math.round(n * 2) / 2, 0), max);
}

function parsePart(obj: any, max: number, target: string, fallback: string) {
  const mark = parseMark(obj?.mark, max);
  return {
    mark,
    max,
    /** The level this part is written to test — a label, not a mark. */
    target,
    comment: String(obj?.comment || '').slice(0, 1200) || fallback,
  };
}

function parseCriterion(obj: any, fallback: string) {
  return {
    mark: parseMark(obj?.mark, 5),
    max: 5,
    comment: String(obj?.comment || '').slice(0, 1200) || fallback,
  };
}

function parseList(raw: any): string[] {
  return Array.isArray(raw)
    ? raw.map((x: any) => String(x || '').slice(0, 400)).filter(Boolean).slice(0, 5)
    : [];
}

/**
 * The 0-75 score the certificate reports, from the 21 raw marks.
 *
 * The agency publishes a conversion table rather than a formula. This scales the raw
 * total linearly, which lands every band boundary within a mark of the published
 * thresholds — full marks give 75, and the 65 / 51 / 38 / 20 band edges fall at raw
 * 18.2 / 14.3 / 10.6 / 5.6. Swap this one function for the table if the official one
 * becomes available; nothing else needs to change.
 */
export function scaleCefrScore(rawTotal: number): number {
  const clamped = Math.min(Math.max(rawTotal, 0), CEFR_RAW_MAX);
  return Math.round((clamped / CEFR_RAW_MAX) * CEFR_SCALED_MAX);
}

/**
 * Puts the model's reply into the exact shape the results screen reads, and does the
 * arithmetic the model was told not to attempt.
 *
 * The screen walks into `partPerformance.part1_1.mark` and friends, so a reply that
 * omits a section would otherwise render blank panels.
 */
function parseCefrFeedback(obj: any) {
  const parts = obj?.partPerformance ?? {};
  const criteriaRaw = obj?.criteria ?? obj?.skills ?? {};
  const noComment = 'The examiner left no comment on this section.';

  const partPerformance = {
    part1_1: parsePart(parts.part1_1, CEFR_MARKS.part1_1.max, CEFR_MARKS.part1_1.target, noComment),
    part1_2: parsePart(parts.part1_2, CEFR_MARKS.part1_2.max, CEFR_MARKS.part1_2.target, noComment),
    part2: parsePart(parts.part2, CEFR_MARKS.part2.max, CEFR_MARKS.part2.target, noComment),
    part3: parsePart(parts.part3, CEFR_MARKS.part3.max, CEFR_MARKS.part3.target, noComment),
  };

  const rawTotal =
    partPerformance.part1_1.mark +
    partPerformance.part1_2.mark +
    partPerformance.part2.mark +
    partPerformance.part3.mark;

  const overallScore = scaleCefrScore(rawTotal);
  const better = obj?.betterAnswer ?? {};

  return {
    cefrLevel: cefrBandFor(overallScore),
    overallScore,
    rawTotal,
    rawMax: CEFR_RAW_MAX,
    scaledMax: CEFR_SCALED_MAX,
    /** Kept as a string because older results were stored this way. */
    estimatedScore: `${overallScore} / ${CEFR_SCALED_MAX}`,
    partPerformance,
    criteria: {
      grammar: parseCriterion(criteriaRaw.grammar, noComment),
      vocabulary: parseCriterion(criteriaRaw.vocabulary, noComment),
      fluency: parseCriterion(criteriaRaw.fluency, noComment),
      coherence: parseCriterion(criteriaRaw.coherence, noComment),
    },
    /** Not part of the official score; reported because it is worth practising. */
    pronunciationNote: String(obj?.pronunciationNote || '').slice(0, 800),
    betterAnswer:
      better?.original && better?.improved
        ? {
            original: String(better.original).slice(0, 600),
            improved: String(better.improved).slice(0, 800),
            explanation: String(better.explanation || '').slice(0, 500),
          }
        : null,
    strengths: parseList(obj?.strengths),
    weaknesses: parseList(obj?.weaknesses),
    improvementPlan: parseList(obj?.improvementPlan),
  };
}

function metricLine(t: Transcript): string {
  const bits = [`${t.wordsPerMinute} wpm`, `${t.longPauses} long pause${t.longPauses === 1 ? '' : 's'}`];
  if (t.clarity !== null) bits.push(`clarity ${t.clarity}`);
  return bits.join(', ');
}

export async function gradeCefrTest(answers: CefrAnswerItem[]): Promise<any> {
  const transcribed = answers.map((answer) => ({ answer, transcript: answer.transcript ?? null }));

  if (!transcribed.some((t) => t.transcript?.text)) {
    throw new Error('No speech could be recognised in this test.');
  }

  const lines: string[] = [];

  transcribed.forEach(({ answer, transcript }, idx) => {
    lines.push(`--- Answer #${idx + 1} (Part ${answer.part}) ---`);
    lines.push(`Question: "${answer.question}"`);
    if (!transcript?.text) {
      lines.push('Candidate: (no answer recorded)', '');
      return;
    }
    lines.push(
      `Duration: ${Math.round((answer.durationMs || 0) / 1000)} seconds, ${metricLine(transcript)}`,
      `Candidate: ${transcript.text}`,
      ''
    );
  });

  lines.push('Mark the candidate now.');

  const graderModel = await getGraderModel();
  const raw = await chatJSON({
    model: graderModel,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: lines.join('\n') },
    ],
    maxTokens: 2500,
    temperature: 0.2,
  });

  return parseCefrFeedback(raw);
}

/**
 * What the candidate is shown when nothing they said could be made out.
 *
 * Marking used to throw here, which reached the client as a bare "Evaluation failed"
 * on a test that had in fact run to the end. A candidate whose microphone was muted
 * deserves to be told that, not an error.
 */
export function cefrNoSpeechFeedback(reason: string) {
  const part = (max: number, target: string) => ({
    mark: 0,
    max,
    target,
    comment: 'No answer recorded.',
  });
  const criterion = (comment: string) => ({ mark: 0, max: 5, comment });

  return {
    cefrLevel: 'A1',
    overallScore: 0,
    rawTotal: 0,
    rawMax: CEFR_RAW_MAX,
    scaledMax: CEFR_SCALED_MAX,
    estimatedScore: `0 / ${CEFR_SCALED_MAX}`,
    partPerformance: {
      part1_1: part(CEFR_MARKS.part1_1.max, CEFR_MARKS.part1_1.target),
      part1_2: part(CEFR_MARKS.part1_2.max, CEFR_MARKS.part1_2.target),
      part2: part(CEFR_MARKS.part2.max, CEFR_MARKS.part2.target),
      part3: part(CEFR_MARKS.part3.max, CEFR_MARKS.part3.target),
    },
    criteria: {
      grammar: criterion('Not enough grammatical structures recorded to assess.'),
      vocabulary: criterion('Not enough vocabulary recorded to assess.'),
      fluency: criterion(reason),
      coherence: criterion('Nothing was recorded, so coherence could not be judged.'),
    },
    pronunciationNote: 'No audible speech, so pronunciation could not be judged.',
    betterAnswer: null,
    strengths: [],
    weaknesses: ['Nothing was recorded, so no part of the test could be assessed.'],
    improvementPlan: [
      'Check that the microphone is allowed and not muted before starting.',
      'Speak close to the microphone, in a quiet room.',
      'Answer each question in full sentences rather than single words.',
    ],
  };
}

/** Exposed for the tests and for the results screen's band table. */
export const CEFR_BAND_TABLE = CEFR_BANDS;

/**
 * Exposed for the tests, which check the arithmetic and the shape guard rather than
 * the model.
 */
export const __marking = { parseCefrFeedback };
