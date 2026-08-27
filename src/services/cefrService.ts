import { chatJSON, getGraderModel, type Transcript } from './openaiClient.js';

/**
 * CEFR Multilevel Speaking grading, on OpenAI.
 *
 * Same two-stage shape as ieltsService: Whisper transcribes each answer, then the chat
 * model marks the transcripts together with the delivery metrics that survive
 * transcription (pace, hesitation, clarity). Pronunciation is marked on
 * intelligibility rather than accent, and the prompt says so.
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

const SYSTEM = `You are an official examiner evaluating the Multilevel Speaking examination.

You receive a transcript of each answer with delivery metrics measured from the recording:
wpm is words per minute (natural speech is roughly 120-160), pauses counts silences over
1.5 seconds, and clarity is how cleanly the speech was recognised (above -0.3 is clear,
below -0.6 means the recogniser struggled).

Follow the official evaluation principles:
1. Determine the estimated CEFR Level: A1, A2, B1, B2, or C1.
2. Determine the Estimated Speaking Score out of 75 (clearly label it as "AI ESTIMATED SPEAKING SCORE").
3. Evaluate Part 1.1 (A1/A2), Part 1.2 (B1), Part 2 (B2), and Part 3 (C1).
4. Evaluate four skills: Fluency & Coherence, Vocabulary, Grammar, Pronunciation.
   Mark Fluency from pace, pauses and coherence. Mark Pronunciation from clarity and any
   evidence of words being mis-recognised, and say in that comment that it was assessed on
   intelligibility from the recording, not on accent.
5. Provide 3-5 specific strengths, 3-5 main weaknesses, and 3-5 actionable improvement recommendations.

Evaluate accurately and objectively. Never invent an answer the candidate did not give.
No markdown, no bullet characters, no emoji — the app formats the output.

Reply with a JSON object and nothing else, in this exact shape:
{"cefrLevel":"B1","estimatedScore":"58 / 75 (AI ESTIMATED SPEAKING SCORE)",
"partPerformance":{"part1_1":{"score":"","comment":""},"part1_2":{"score":"","comment":""},
"part2":{"score":"","comment":""},"part3":{"score":"","comment":""}},
"skills":{"fluency":{"score":"","comment":""},"vocabulary":{"score":"","comment":""},
"grammar":{"score":"","comment":""},"pronunciation":{"score":"","comment":""}},
"strengths":[""],"weaknesses":[""],"improvementPlan":[""]}`;

const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];

/** The nearest valid level, or null when the model wrote something unusable. */
function normalizeLevel(raw: any): string | null {
  const found = String(raw ?? '').toUpperCase().match(/\b(A1|A2|B1|B2|C1|C2)\b/);
  if (!found) return null;
  // C2 is above what this exam reports; the ceiling here is C1.
  return found[1] === 'C2' ? 'C1' : found[1];
}

function parseBand(obj: any) {
  return {
    score: normalizeLevel(obj?.score) || '',
    comment: String(obj?.comment || '').slice(0, 1200),
  };
}

function parseList(raw: any): string[] {
  return Array.isArray(raw)
    ? raw.map((x: any) => String(x || '').slice(0, 400)).filter(Boolean).slice(0, 5)
    : [];
}

/**
 * Puts the model's reply into the exact shape the results screen reads.
 *
 * The screen walks into `partPerformance.part1_1.score` and friends, so a reply that
 * omits a section — or writes a level the exam does not use — would otherwise render
 * blank panels. IELTS has done this since the start; CEFR was passing the raw object
 * straight through.
 */
function parseCefrFeedback(obj: any) {
  const parts = obj?.partPerformance ?? {};
  const skills = obj?.skills ?? {};

  const level =
    normalizeLevel(obj?.cefrLevel) ||
    // Fall back to the strongest thing the model did manage to say about the parts.
    CEFR_LEVELS.filter((lvl) =>
      Object.values(parts).some((p: any) => normalizeLevel(p?.score) === lvl)
    ).pop() ||
    'A1';

  const score = String(obj?.estimatedScore || '').slice(0, 80);

  return {
    cefrLevel: level,
    estimatedScore: /\d/.test(score) ? score : `— / 75 (AI ESTIMATED SPEAKING SCORE)`,
    partPerformance: {
      part1_1: parseBand(parts.part1_1),
      part1_2: parseBand(parts.part1_2),
      part2: parseBand(parts.part2),
      part3: parseBand(parts.part3),
    },
    skills: {
      fluency: parseBand(skills.fluency),
      vocabulary: parseBand(skills.vocabulary),
      grammar: parseBand(skills.grammar),
      pronunciation: parseBand(skills.pronunciation),
    },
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

  lines.push('Evaluate the candidate now.');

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
  const flat = (comment: string) => ({ score: 'A1', comment });
  return {
    cefrLevel: 'A1',
    estimatedScore: '0 / 75 (AI ESTIMATED SPEAKING SCORE)',
    partPerformance: {
      part1_1: flat('No answer recorded.'),
      part1_2: flat('No answer recorded.'),
      part2: flat('No answer recorded.'),
      part3: flat('No answer recorded.'),
    },
    skills: {
      fluency: flat(reason),
      vocabulary: flat('Not enough vocabulary recorded to assess.'),
      grammar: flat('Not enough grammatical structures recorded to assess.'),
      pronunciation: flat('No audible speech to evaluate pronunciation.'),
    },
    strengths: [],
    weaknesses: ['Nothing was recorded, so no part of the test could be assessed.'],
    improvementPlan: [
      'Check that the microphone is allowed and not muted before starting.',
      'Speak close to the microphone, in a quiet room.',
      'Answer each question in full sentences rather than single words.',
    ],
  };
}
