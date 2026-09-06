import { Router, Request, Response } from 'express';
import express from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { buildCefrScript, pickCefrSet, getCefrSet } from '../config/cefrBank.js';
import { generateCefrPaper } from '../services/examGenerator.js';
import { prisma } from '../db/prisma.js';
import { cefrQuota, tryConsumeCefrQuota, refundCefrQuota, loadUser } from '../services/cefrQuotaService.js';
import { gradeCefrTest, cefrNoSpeechFeedback } from '../services/cefrService.js';
import { validateParams, validateQuery } from '../middleware/validate.js';
import { isAiEnabled, describeError } from '../services/ieltsService.js';
import { startTranscription, pendingTranscription, readStored, fillMissing } from '../services/answerTranscripts.js';
import type { CefrSet } from '../config/cefrBank.js';

import { getSetting } from '../services/settingsService.js';

const router = Router();
router.use(authenticate);

const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
const MAX_TEST_BYTES = 25 * 1024 * 1024;

const _grading = new Map<string, Promise<any>>();

async function getExaminerName(): Promise<string> {
  const customName = await getSetting('examiner_name');
  const gender = await getSetting('examiner_gender');
  if (gender === 'male' && (!customName || customName === 'Sarah')) {
    return 'Alex';
  }
  return customName || 'Sarah';
}

async function loadTest(testId: string, userId: string) {
  const test = await prisma.cefrTest.findFirst({
    where: { id: testId, userId },
  });
  if (!test) return null;

  // Stored papers cannot be recomposed from a seed; bank-drawn ones can.
  const set = (test.questions as any) || getCefrSet(test.setId);
  if (!set) return null;

  const examinerName = await getExaminerName();
  // Sent so the browser's own speech fallback can pick a voice that matches the name
  // the examiner introduces itself with.
  const examinerGender = (await getSetting('examiner_gender')) === 'male' ? 'male' : 'female';
  return { ...test, set, examinerGender, script: buildCefrScript(set, examinerName) };
}

/**
 * Resolves a value, or null once the budget runs out. The work is not cancelled — only
 * the candidate's wait is bounded.
 */
function withBudget<T>(ms: number, work: Promise<T>): Promise<T | null> {
  return Promise.race([
    work.catch(() => null),
    new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      timer.unref?.();
    }),
  ]);
}

/** How long starting a test may wait for a freshly written paper before using the bank. */
const PAPER_BUDGET_MS = 15_000;

/**
 * Papers that finished generating after the candidate had already started on a bank
 * paper. Their next test opens instantly on one of these.
 */
const warmPapers = new Map<string, CefrSet>();
const WARM_PAPER_LIMIT = 500;

function storeWarmPaper(userId: string, paper: CefrSet | null) {
  if (!paper) return;
  if (warmPapers.size >= WARM_PAPER_LIMIT) {
    const oldest = warmPapers.keys().next().value;
    if (oldest) warmPapers.delete(oldest);
  }
  warmPapers.set(userId, paper);
}

/**
 * A paper for this candidate, without making them wait for one.
 *
 * Generation is two attempts at 45 seconds, far longer than anyone holds a start
 * button — and the client gave up at 25 seconds, reporting a failure for a test that
 * had been created. Give generation a short window, fall back to the bank, and keep
 * whatever arrives late for next time.
 */
async function takePaper(userId: string, recentTitles: string[]): Promise<CefrSet | null> {
  const warm = warmPapers.get(userId);
  if (warm) {
    warmPapers.delete(userId);
    void generateCefrPaper([warm.title, ...recentTitles])
      .then((paper) => storeWarmPaper(userId, paper))
      .catch(() => {});
    return warm;
  }

  const pending = generateCefrPaper(recentTitles);
  const paper = await withBudget(PAPER_BUDGET_MS, pending);
  if (paper) return paper;

  void pending.then((late) => storeWarmPaper(userId, late)).catch(() => {});
  return null;
}

/**
 * Roughly how long the exam takes, and how many steps it runs to.
 *
 * Counting only preparation and answer time put a fifteen-minute exam at nine minutes,
 * because everything the examiner says — the briefing before each part, every question
 * — takes time the candidate spends listening. Estimated from the length of the line
 * at an examiner's pace, so adding or shortening framing keeps the figure honest.
 */
const EXAMINER_CHARS_PER_SEC = 14;

function progress(script: any[]) {
  const seconds = script.reduce((sum, s) => {
    const spoken = String(s.say || '').length / EXAMINER_CHARS_PER_SEC;
    return sum + spoken + (s.prepSec || 0) + (s.maxSec || 0);
  }, 0);
  return {
    totalSteps: script.length,
    estimatedMinutes: Math.round(seconds / 60),
  };
}

function stepPayload(script: any[], index: number) {
  if (index >= script.length) return null;
  const s = script[index];
  return {
    i: s.i,
    part: s.part,
    kind: s.kind,
    say: s.say,
    pictures: s.pictures ?? null,
    prompts: s.prompts ?? null,
    prepSec: s.prepSec ?? null,
    maxSec: s.maxSec ?? 60,
    qNo: s.qNo ?? null,
    qTotal: s.qTotal ?? null,
  };
}

router.get('/status', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const user = await loadUser(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const q = await cefrQuota(user);
    const activeTest = await prisma.cefrTest.findFirst({
      where: { userId, status: 'active' },
      select: { id: true, step: true, setId: true, startedAt: true },
    });

    return res.json({
      aiEnabled: await isAiEnabled(),
      quota: q,
      activeTest: activeTest ?? null,
    });
  } catch (err: any) {
    console.error('[cefr-status] error:', err);
    return res.status(500).json({ error: 'Failed to fetch status' });
  }
});

router.post('/tests', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const user = await loadUser(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    let test = await prisma.cefrTest.findFirst({
      where: { userId, status: 'active' },
    });

    if (!test) {
      // Claim the quota unit first: the check and the increment happen in one
      // statement, so parallel requests cannot both pass.
      const claimed = await tryConsumeCefrQuota(user);
      if (!claimed) {
        const q = await cefrQuota(user);
        return res.status(403).json({
          error: user.isPremium
            ? `You have used all ${q.limit} of today's Multilevel tests. They come back tomorrow.`
            : `You have used your ${q.limit} free Multilevel tests. Get Premium for more tests every day.`,
          limitReached: true,
        });
      }

      const previous = await prisma.cefrTest.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        // Wide enough for the overlap scoring in pickSet to have something to work
        // from; narrow enough that the pool never runs out of fresh cards.
        take: 8,
        select: { setId: true, questions: true },
      });
      const recentTitles = previous
        .map((t) => (t.questions as any)?.title)
        .filter(Boolean) as string[];

      const generated = await takePaper(userId, recentTitles);
      const set = generated || pickCefrSet(previous.map((t) => t.setId));
      try {
        test = await prisma.cefrTest.create({
          data: {
            userId,
            setId: generated ? `gen~${Date.now().toString(36)}` : set.id,
            questions: generated ? (generated as any) : undefined,
            mode: 'full',
            status: 'active',
            step: 0,
          },
        });
      } catch (err: any) {
        // A concurrent request won the "one active test per user" index. Give the
        // quota back and resume their test rather than charging for both.
        await refundCefrQuota(user);
        if (err?.code === 'P2002') {
          test = await prisma.cefrTest.findFirst({ where: { userId, status: 'active' } });
          if (!test) throw err;
        } else {
          throw err;
        }
      }
    }

    const fullTest = await loadTest(test.id, userId);
    if (!fullTest) return res.status(500).json({ error: 'Failed to load test' });

    return res.json({
      testId: fullTest.id,
      setId: fullTest.setId,
      title: fullTest.set.title,
      status: fullTest.status,
      mode: fullTest.mode,
      examinerGender: fullTest.examinerGender,
      ...progress(fullTest.script),
      step: stepPayload(fullTest.script, fullTest.step),
    });
  } catch (err: any) {
    console.error('[cefr-create-test] error:', err);
    return res.status(500).json({ error: 'Failed to start CEFR test' });
  }
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

router.get('/tests/:id', validateParams(idParamSchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const test = await loadTest(id, userId);
  if (!test) return res.status(404).json({ error: 'Test not found' });

  return res.json({
    testId: test.id,
    setId: test.setId,
    title: test.set.title,
    status: test.status,
    mode: test.mode,
    examinerGender: test.examinerGender,
    ...progress(test.script),
    step: test.status === 'active' ? stepPayload(test.script, test.step) : null,
    feedback: test.feedback ?? null,
  });
});

const answerQuerySchema = z.object({
  step: z.coerce.number().int().min(0),
  ms: z.coerce.number().int().optional().default(0),
});

router.post(
  '/tests/:id/answers',
  validateParams(idParamSchema),
  validateQuery(answerQuerySchema),
  express.raw({ type: 'audio/*', limit: MAX_ANSWER_BYTES }),
  async (req: Request, res: Response) => {
    const userId = req.user!.userId;
    const { id } = req.params as { id: string };
    const step = Number(req.query.step);
    const ms = Number(req.query.ms) || 0;

    const test = await loadTest(id, userId);
    if (!test) return res.status(404).json({ error: 'Test not found' });
    if (test.status !== 'active') return res.status(409).json({ error: 'Test is not active' });

    if (step < 0 || step >= test.script.length) {
      return res.status(400).json({ error: 'Invalid step' });
    }

    if (step < test.step) {
      return res.json({
        step: stepPayload(test.script, test.step),
        done: test.step >= test.script.length,
        duplicate: true,
      });
    }

    // A step ahead of the server's was silently accepted: the advance matched nothing,
    // the response handed back the step the candidate had just been on, and the test
    // walked in a circle. Say so instead, the way IELTS does.
    if (step > test.step) {
      return res.status(409).json({ error: 'Out of order', expected: test.step });
    }

    const scriptStep = test.script[step];
    const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : null;
    const audio = bodyBuffer && bodyBuffer.length ? bodyBuffer : null;
    const durationMs = Math.min(Math.max(ms || 0, 0), 600_000);
    const contentTypeHeader = (req.headers['content-type'] || 'audio/webm').slice(0, 80);

    if (audio) {
      // MAX_TEST_BYTES was declared and never checked, so one test could store as much
      // audio as it liked, five megabytes at a time.
      const totalRow = await prisma.$queryRaw<Array<{ total: bigint }>>`
        SELECT COALESCE(sum(octet_length(audio)), 0)::bigint AS total
         FROM cefr_answers WHERE test_id = ${test.id}::uuid
      `;
      if (Number(totalRow[0]?.total || 0) + audio.length > MAX_TEST_BYTES) {
        return res.status(413).json({ error: 'Recording quota for this test exceeded' });
      }
    }

    await prisma.$executeRaw`
      INSERT INTO cefr_answers (test_id, step, part, question, audio, audio_mime, duration_ms)
       VALUES (${test.id}::uuid, ${step}, ${String(scriptStep.part)}, ${scriptStep.say}, ${audio}, ${audio ? contentTypeHeader : null}, ${durationMs})
       ON CONFLICT (test_id, step) DO NOTHING
    `;

    const advance = await prisma.$queryRaw<Array<{ step: number }>>`
      UPDATE cefr_tests SET step = step + 1
       WHERE id = ${test.id}::uuid AND step = ${step}
       RETURNING step
    `;
    const next = advance[0]?.step ?? test.step;
    const nextStep = stepPayload(test.script, next);

    // Transcribed here, while the candidate moves on to the next question, rather than
    // all at once at the end. Deliberately not awaited: the next question is already
    // known and nothing in this response depends on the words.
    if (audio) {
      void startTranscription({
        table: 'cefr_answers',
        testId: test.id,
        step,
        audio,
        mime: contentTypeHeader,
        question: scriptStep.say,
      });
    }

    return res.json({
      step: nextStep,
      done: next >= test.script.length,
    });
  }
);

router.post('/tests/:id/finish', validateParams(idParamSchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const test = await loadTest(id, userId);
  if (!test) return res.status(404).json({ error: 'Test not found' });
  if (test.feedback) return res.json({ feedback: test.feedback, cached: true });

  if (!(await isAiEnabled())) {
    return res.status(503).json({ error: 'Marking is unavailable right now' });
  }

  let gradingPromise = _grading.get(test.id);
  if (!gradingPromise) {
    gradingPromise = markCefrTest(test).finally(() => _grading.delete(test.id));
    _grading.set(test.id, gradingPromise);
  }

  try {
    const feedback = await gradingPromise;
    return res.json({ feedback, cached: false });
  } catch (err: any) {
    console.error('[cefr-finish] grading error:', err);
    // "Evaluation failed" told the candidate nothing and gave the client nothing to
    // decide with — a rate limit and a bad key looked identical.
    const { status, message, retryAfter } = describeError(err);
    if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
    return res.status(status).json({ error: message });
  }
});

async function markCefrTest(test: any) {
  const rows = await prisma.$queryRaw<Array<{ step: number; part: string; question: string; audio: Buffer | null; audio_mime: string | null; duration_ms: number; transcript: any }>>`
    SELECT step, part, question, audio, audio_mime, duration_ms, transcript
     FROM cefr_answers WHERE test_id = ${test.id}::uuid ORDER BY step ASC
  `;

  // Framing and the closing line are spoken at the candidate, not asked of them. They
  // still get a row, so without this the marker was handed "EXAMINER: that is the end
  // of your test / CANDIDATE: (no answer recorded)" and asked to make something of it.
  const graded = rows.filter((r) => {
    const kind = test.script[r.step]?.kind;
    return kind !== 'frame' && kind !== 'closing';
  });
  const transcripts = new Map<number, any>();

  for (const row of graded) {
    // A job still in flight is joined rather than duplicated: the last answer is
    // normally still being transcribed when finish arrives.
    const inFlight = pendingTranscription('cefr_answers', test.id, row.step);
    if (inFlight) {
      transcripts.set(row.step, await inFlight);
      continue;
    }
    const stored = readStored(row.transcript);
    if (stored) transcripts.set(row.step, stored);
  }

  const missing = graded.filter((r) => r.audio && r.audio.length && !transcripts.has(r.step));
  if (missing.length) {
    console.warn(`[cefr] catching up ${missing.length} untranscribed answers for ${test.id}`);
    const caught = await fillMissing(
      missing.map((r) => ({
        step: r.step,
        audio: r.audio as Buffer,
        mime: r.audio_mime || 'audio/webm',
        question: r.question,
      })),
      'cefr_answers',
      test.id
    );
    for (const [step, value] of caught) transcripts.set(step, value);
  }

  const heard = graded.filter((r) => transcripts.get(r.step)?.text);
  const attempted = graded.filter((r) => r.audio && r.audio.length && r.duration_ms > 1500);
  const allFailed = attempted.length > 0 && attempted.every((r) => transcripts.get(r.step)?.failed);

  // Transcription failing outright is a service problem, not an A1 performance — say
  // so and let the candidate retry rather than handing them a fabricated level.
  if (allFailed) {
    throw new Error('Could not transcribe this test. Please try marking it again.');
  }

  const feedback = heard.length
    ? await gradeCefrTest(
        graded.map((r) => ({
          part: r.part,
          question: r.question,
          durationMs: r.duration_ms,
          transcript: transcripts.get(r.step)?.text ? transcripts.get(r.step) : null,
        }))
      )
    : cefrNoSpeechFeedback(
        attempted.length
          ? 'Nothing audible could be made out in the recordings. Check the microphone level and speak close to it.'
          : 'No speech was recorded during the test. Please speak clearly for each question.'
      );

  await prisma.cefrTest.update({
    where: { id: test.id },
    data: { status: 'finished', finishedAt: new Date(), feedback },
  });

  // The audio has done its job. Left behind, every finished test kept up to
  // twenty-five megabytes of it in the database for good.
  await prisma.$executeRaw`
    UPDATE cefr_answers SET audio = NULL WHERE test_id = ${test.id}::uuid
  `.catch((e: any) => console.warn('[cefr] audio cleanup warning:', e?.message));

  return feedback;
}

router.post('/tests/:id/abandon', validateParams(idParamSchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  const test = await prisma.cefrTest.findFirst({
    where: { id, userId, status: 'active' },
  });

  if (!test) return res.status(404).json({ error: 'Active test not found' });

  await prisma.cefrTest.update({
    where: { id: test.id },
    data: { status: 'abandoned', finishedAt: new Date() },
  });

  await prisma.$executeRaw`
    UPDATE cefr_answers SET audio = NULL WHERE test_id = ${test.id}::uuid
  `.catch(() => {});

  return res.json({ success: true, status: 'abandoned' });
});

export default router;
