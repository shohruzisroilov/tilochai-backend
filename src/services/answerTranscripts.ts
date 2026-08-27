import { prisma } from '../db/prisma.js';
import { transcribeAudio, type Transcript } from './openaiClient.js';

/**
 * Transcribes answers while the test is still running. Shared by IELTS and CEFR.
 *
 * Marking used to transcribe every clip at the end, one after another. A full IELTS
 * test is nineteen answers, so the candidate sat on the grading screen for well over a
 * minute before a band appeared, and the IELTS follow-up question transcribed the same
 * clip a second time on the way past. Both problems are the same problem: the
 * transcript was being computed at the wrong moment.
 *
 * Each answer is now transcribed as it arrives, off the request's critical path, and
 * written to its row. By the time the candidate finishes, marking is one chat call.
 */

/** The two answer tables this serves. Interpolated into SQL, so it is a closed set. */
export type AnswerTable = 'ielts_answers' | 'cefr_answers';

export interface StoredTranscript {
  text: string;
  duration: number;
  wordsPerMinute: number;
  longPauses: number;
  clarity: number | null;
  /** Set when transcription failed outright, as opposed to hearing silence. */
  failed?: boolean;
}

const jobs = new Map<string, Promise<StoredTranscript | null>>();

const jobKey = (table: AnswerTable, testId: string, step: number) => `${table}:${testId}:${step}`;

/**
 * Starts transcribing one answer and returns the in-flight promise.
 *
 * Never rejects: a failed transcription is recorded as such and marking treats it as
 * a missing answer rather than as a reason to fail the whole test.
 */
export function startTranscription(params: {
  table: AnswerTable;
  testId: string;
  step: number;
  audio: Buffer;
  mime: string;
  question: string;
}): Promise<StoredTranscript | null> {
  const key = jobKey(params.table, params.testId, params.step);
  const existing = jobs.get(key);
  if (existing) return existing;

  const job = (async (): Promise<StoredTranscript | null> => {
    let stored: StoredTranscript;
    try {
      const t = await transcribeAudio(params.audio, params.mime, {
        language: 'en',
        // Seeding with the question steers the recogniser towards the expected vocabulary.
        prompt: params.question,
      });
      stored = {
        text: t.text,
        duration: t.duration,
        wordsPerMinute: t.wordsPerMinute,
        longPauses: t.longPauses,
        clarity: t.clarity,
      };
    } catch (err: any) {
      console.warn(`[transcripts] ${params.table} step ${params.step} failed:`, err?.message);
      stored = { text: '', duration: 0, wordsPerMinute: 0, longPauses: 0, clarity: null, failed: true };
    }

    // The table name cannot be a bind parameter, and it never comes from a request —
    // only from the two literals in AnswerTable.
    await prisma.$executeRawUnsafe(
      `UPDATE ${params.table} SET transcript = $1::jsonb WHERE test_id = $2::uuid AND step = $3`,
      JSON.stringify(stored),
      params.testId,
      params.step
    ).catch((e: any) => console.warn('[transcripts] save warning:', e?.message));

    return stored;
  })().finally(() => {
    // Held only long enough for a finish that overtakes it to await the same work.
    setTimeout(() => jobs.delete(key), 60_000).unref?.();
  });

  jobs.set(key, job);
  return job;
}

/** The in-flight job for one answer, if marking arrived before it finished. */
export function pendingTranscription(table: AnswerTable, testId: string, step: number) {
  return jobs.get(jobKey(table, testId, step));
}

/** Normalises whatever was stored on the row back into a usable transcript. */
export function readStored(raw: any): StoredTranscript | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    text: String(raw.text || ''),
    duration: Number(raw.duration) || 0,
    wordsPerMinute: Number(raw.wordsPerMinute) || 0,
    longPauses: Number(raw.longPauses) || 0,
    clarity: raw.clarity === null || raw.clarity === undefined ? null : Number(raw.clarity),
    failed: Boolean(raw.failed),
  };
}

/** Transcribes the answers that have no transcript yet, a few at a time. */
export async function fillMissing(
  items: Array<{ step: number; audio: Buffer; mime: string; question: string }>,
  table: AnswerTable,
  testId: string,
  concurrency = 3
): Promise<Map<number, StoredTranscript | null>> {
  const out = new Map<number, StoredTranscript | null>();
  const queue = [...items];

  // Bounded rather than parallel: firing a whole test's clips at once is what trips
  // the per-minute limit on the key, and a 429 mid-marking loses the whole test.
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const result = await startTranscription({ table, testId, ...next });
      out.set(next.step, result);
    }
  });

  await Promise.all(workers);
  return out;
}

export type { Transcript };
