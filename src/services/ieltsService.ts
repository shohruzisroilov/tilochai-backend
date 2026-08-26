import {
  chatJSON,
  chatText,
  transcribeAudio,
  getChatModel,
  describeError as describeOpenAiError,
  noteError,
  clearError,
  isAiEnabled as openAiEnabled,
  describeKey as openAiDescribeKey,
  listModels as openAiListModels,
  testConnection as openAiTestConnection,
  type Transcript,
} from './openaiClient.js';

/**
 * IELTS Speaking grading, on OpenAI.
 *
 * Runs in two stages because the chat models do not accept the webm/ogg the recorder
 * produces: Whisper transcribes each answer, then the chat model marks the transcripts.
 *
 * The transcript alone would lose everything about delivery, so transcribeAudio()
 * also returns pace, hesitation and clarity metrics, and those are handed to the
 * marker alongside the words. Pronunciation is therefore marked on intelligibility
 * — how cleanly the speech was recognised — rather than on accent or phoneme
 * accuracy, and the prompt says so explicitly so the band is honest about what it
 * measured.
 */

const BAND_VALUES = [
  '0.0', '1.0', '2.0', '2.5', '3.0', '3.5', '4.0', '4.5', '5.0',
  '5.5', '6.0', '6.5', '7.0', '7.5', '8.0', '8.5', '9.0',
];

/** Whisper is charged per second, so cap what a single test can send. */
const AUDIO_BUDGET_BYTES = 24 * 1024 * 1024;

export const isAiEnabled = openAiEnabled;
export const describeKey = openAiDescribeKey;
export const listModels = openAiListModels;
export const testConnection = openAiTestConnection;
export const getModel = getChatModel;

export function describeError(err: any) {
  return describeOpenAiError(err);
}

const SYSTEM = [
  'You are a certified IELTS Speaking examiner marking a practice test.',
  '',
  'You will receive a transcript of the candidate answering IELTS Speaking questions in',
  'order, each labelled with its part and the exact question asked. Alongside each answer',
  'you get delivery metrics measured from the recording.',
  '',
  '# Marking',
  'Mark the candidate on the four official IELTS Speaking criteria, each on the 0-9 band scale:',
  'Fluency and Coherence, Lexical Resource, Grammatical Range and Accuracy, and Pronunciation.',
  'Apply the public band descriptors as written. A band is a description of performance, not a reward for effort.',
  '',
  '# Using the metrics',
  'wpm is words per minute. Natural speech sits around 120-160; far below suggests hesitation,',
  'far above suggests rushing. pauses counts silences over 1.5 seconds. clarity is how cleanly',
  'the speech was recognised: above -0.3 is clear, below -0.6 means the recogniser struggled.',
  '',
  'Mark Fluency from pace, pauses and the coherence of the words themselves.',
  'Mark Pronunciation from clarity together with any evidence in the transcript of words being',
  'mis-recognised. State in the pronunciation comment that it was assessed on intelligibility',
  'from the recording, not on accent.',
  '',
  '# Rules you must not break',
  'Mark accurately, neither harshly nor generously.',
  'Every band must be justified by something the candidate actually said. Quote them.',
  'Never invent an answer the candidate did not give.',
  'No markdown, no bullet characters, no emoji — the app formats it.',
].join('\n');

const MODE_NOTE = {
  quick:
    '\n\n# This test\n' +
    'This is a short practice test: Part 1 only, three questions, about three minutes.',
  full:
    '\n\n# This test\n' +
    'This is a full test: Part 1, Part 2 and Part 3. Mark it as a complete Speaking test.',
};

const JSON_INSTRUCTION = [
  '',
  '# Output',
  'Reply with a JSON object and nothing else, in this exact shape:',
  '{"fluency":{"band":"6.0","comment":""},"lexical":{"band":"6.0","comment":""},' +
    '"grammar":{"band":"6.0","comment":""},"pronunciation":{"band":"6.0","comment":""},' +
    '"partNotes":{"part1":"","part2":"","part3":""},' +
    '"fixes":[{"said":"","better":"","why":""}],"advice":""}',
  'Every band must be one of: ' + BAND_VALUES.join(', ') + '.',
  'fixes holds up to five real quotes from the candidate with a stronger rewrite and a reason under twelve words.',
  'advice holds three to five specific, actionable recommendations.',
].join('\n');

export interface AnswerItem {
  part: number;
  question: string;
  audio?: Buffer | null;
  mime?: string;
  durationMs?: number;
}

function secs(ms?: number): number {
  return Math.max(0, Math.round((Number(ms) || 0) / 1000));
}

function normalizeBand(raw: any): string | null {
  const n = Number(String(raw ?? '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 9) return null;
  const halved = (Math.round(n * 2) / 2).toFixed(1);
  return BAND_VALUES.includes(halved) ? halved : null;
}

function overallBand(bands: Array<string | null>): string | null {
  const nums = bands.map((b) => Number(b)).filter((n) => Number.isFinite(n) && n > 0);
  if (!nums.length) return null;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  return (Math.round(mean * 2) / 2).toFixed(1);
}

function parseCriterion(obj: any) {
  return {
    band: normalizeBand(obj?.band) || '0.0',
    comment: String(obj?.comment || '').slice(0, 1200),
  };
}

function parseFeedback(obj: any) {
  const fluency = parseCriterion(obj?.fluency);
  const lexical = parseCriterion(obj?.lexical);
  const grammar = parseCriterion(obj?.grammar);
  const pronunciation = parseCriterion(obj?.pronunciation);

  return {
    overall: overallBand([fluency.band, lexical.band, grammar.band, pronunciation.band]) || '0.0',
    fluency,
    lexical,
    grammar,
    pronunciation,
    partNotes: {
      part1: String(obj?.partNotes?.part1 || ''),
      part2: String(obj?.partNotes?.part2 || ''),
      part3: String(obj?.partNotes?.part3 || ''),
    },
    fixes: Array.isArray(obj?.fixes)
      ? obj.fixes
          .slice(0, 5)
          .map((f: any) => ({
            said: String(f?.said || '').slice(0, 400),
            better: String(f?.better || '').slice(0, 400),
            why: String(f?.why || '').slice(0, 200),
          }))
          .filter((f: any) => f.said && f.better)
      : [],
    advice: String(obj?.advice || '').slice(0, 800),
  };
}

function metricLine(t: Transcript): string {
  const bits = [`${t.wordsPerMinute} wpm`, `${t.longPauses} long pause${t.longPauses === 1 ? '' : 's'}`];
  if (t.clarity !== null) bits.push(`clarity ${t.clarity}`);
  return bits.join(', ');
}

/**
 * Transcribes every answer. Runs sequentially rather than in parallel: a full test is
 * up to a dozen clips, and firing them at once is what trips OpenAI's per-minute limit.
 */
async function transcribeAnswers(answers: AnswerItem[]): Promise<Array<{ answer: AnswerItem; transcript: Transcript | null }>> {
  const out: Array<{ answer: AnswerItem; transcript: Transcript | null }> = [];
  let used = 0;
  let dropped = 0;

  for (const answer of answers) {
    if (!answer.audio || !answer.audio.length) {
      out.push({ answer, transcript: null });
      continue;
    }
    if (used + answer.audio.length > AUDIO_BUDGET_BYTES) {
      dropped += 1;
      out.push({ answer, transcript: null });
      continue;
    }

    used += answer.audio.length;

    try {
      const transcript = await transcribeAudio(answer.audio, answer.mime || 'audio/webm', {
        language: 'en',
        // Seeding with the question steers Whisper towards the expected vocabulary.
        prompt: answer.question,
      });
      out.push({ answer, transcript });
    } catch (err: any) {
      console.warn('[ielts] transcription failed for one answer:', err?.message);
      out.push({ answer, transcript: null });
    }
  }

  if (dropped) console.warn(`[ielts] ${dropped} recordings exceeded the audio budget`);
  return out;
}

export async function gradeTest({ answers, mode = 'full' }: { answers: AnswerItem[]; mode?: 'quick' | 'full' }) {
  const transcribed = await transcribeAnswers(answers);

  const spoken = transcribed.filter((t) => t.transcript?.text);
  if (!spoken.length) {
    throw new Error('No speech could be recognised in this test.');
  }

  const lines: string[] = [
    mode === 'quick'
      ? 'Here is the short Part 1 test, in order.'
      : 'Here is the full test, in order.',
    '',
  ];

  for (const { answer, transcript } of transcribed) {
    lines.push(`[Part ${answer.part}] EXAMINER: ${answer.question}`);
    if (!transcript?.text) {
      lines.push('CANDIDATE: (no answer recorded)', '');
      continue;
    }
    lines.push(
      `CANDIDATE (${secs(answer.durationMs)}s, ${metricLine(transcript)}): ${transcript.text}`,
      ''
    );
  }

  lines.push('Mark the candidate now.');

  try {
    const raw = await chatJSON({
      messages: [
        { role: 'system', content: SYSTEM + (MODE_NOTE[mode] || MODE_NOTE.full) + JSON_INSTRUCTION },
        { role: 'user', content: lines.join('\n') },
      ],
      maxTokens: 1800,
      temperature: 0.2,
    });

    clearError();
    return parseFeedback(raw);
  } catch (err: any) {
    noteError(describeOpenAiError(err).message);
    throw err;
  }
}

/**
 * Asks the examiner model for one follow-up question based on what the candidate just
 * said. Returns null on any failure so the caller falls back to the scripted question.
 */
export async function generateAdaptiveFollowUpQuestion(params: {
  part: number;
  currentQuestion: string;
  userAnswerAudio?: Buffer | null;
  mimeType?: string | null;
  topicTitle?: string;
}): Promise<string | null> {
  try {
    let answerText = '';
    if (params.userAnswerAudio && params.userAnswerAudio.length > 0) {
      try {
        const t = await transcribeAudio(params.userAnswerAudio, params.mimeType || 'audio/webm', {
          language: 'en',
          prompt: params.currentQuestion,
        });
        answerText = t.text;
      } catch (err: any) {
        console.warn('[ielts-adaptive-question] transcription failed:', err?.message);
      }
    }

    const partRules =
      params.part === 3
        ? 'Part 3 (Two-way Discussion): make the question abstract and analytical, calling for opinions, reasons, comparisons or future trends.'
        : 'Part 1 (Introduction & Interview): keep the question familiar, personal and simple.';

    const question = await chatText({
      messages: [
        {
          role: 'system',
          content: [
            `You are an official IELTS Speaking examiner conducting Part ${params.part}.`,
            partRules,
            'Be strictly neutral, polite and professional.',
            'Do not praise, do not correct mistakes, do not converse casually.',
            'Ask exactly one clear follow-up question, one sentence, at most 20 words.',
            'Output only the question text in natural international English. No quotation marks, no preamble.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: [
            `Topic: ${params.topicTitle || 'General Speaking'}`,
            `Previous question: "${params.currentQuestion}"`,
            answerText
              ? `The candidate answered: "${answerText.slice(0, 600)}"`
              : 'The candidate\'s answer could not be transcribed; follow up on the previous question itself.',
          ].join('\n'),
        },
      ],
      maxTokens: 60,
      temperature: 0.6,
    });

    const cleaned = question.trim().replace(/^["']|["']$/g, '');
    if (cleaned.length > 8 && cleaned.endsWith('?')) return cleaned;
    return null;
  } catch (err: any) {
    console.warn('[ielts-adaptive-question] fallback:', err?.message);
    return null;
  }
}
