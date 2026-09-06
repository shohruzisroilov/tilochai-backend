import { Router, Request, Response } from 'express';
import express from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { gradeTest, isAiEnabled, describeError, generateAdaptiveFollowUpQuestion } from '../services/ieltsService.js';
import { buildScript, pickSet, getSet, applyAdaptive } from '../config/ieltsBank.js';
import { generateIeltsPaper } from '../services/examGenerator.js';
import { startTranscription, pendingTranscription, readStored, fillMissing } from '../services/answerTranscripts.js';
import type { IeltsSet } from '../config/ieltsBank.js';
import { prisma } from '../db/prisma.js';
import { quota, tryConsumeQuota, refundQuota, loadUser } from '../services/ieltsQuotaService.js';
import { validateBody, validateParams, validateQuery } from '../middleware/validate.js';

import { getSetting } from '../services/settingsService.js';

const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
const MAX_TEST_BYTES = 25 * 1024 * 1024;

async function getIeltsExaminerName(): Promise<string> {
  const customName = await getSetting('examiner_name');
  const gender = await getSetting('examiner_gender');
  if (gender === 'male' && (!customName || customName === 'Sarah')) {
    return 'Alex Jenkins';
  }
  if (customName && customName !== 'Sarah') {
    return customName.includes(' ') ? customName : `${customName} Jenkins`;
  }
  return 'Sarah Jenkins';
}

async function loadTest(testId: string, userId: string) {
  const test = await prisma.ieltsTest.findFirst({
    where: { id: testId, userId },
  });
  if (!test) return null;

  // A generated paper is stored on the row because it cannot be recomposed from a
  // seed. Rows without one were drawn from the bank and rebuild from setId.
  const set = (test.questions as any) || getSet(test.setId);
  if (!set) return null;

  const examinerName = await getIeltsExaminerName();
  const script = applyAdaptive(
    buildScript(set, test.mode as 'quick' | 'full', examinerName),
    test.adaptive as Record<string, unknown> | null
  );

  // Sent so the browser's own speech fallback can pick a voice that matches the name
  // the examiner introduces itself with.
  const examinerGender = (await getSetting('examiner_gender')) === 'male' ? 'male' : 'female';
  return { ...test, set, examinerGender, script };
}

/** Remembers a generated follow-up so every later read of the script agrees with it. */
async function saveAdaptiveQuestion(testId: string, step: number, say: string) {
  await prisma.$executeRaw`
    UPDATE ielts_tests
       SET adaptive = COALESCE(adaptive, '{}'::jsonb) || jsonb_build_object(${String(step)}, ${say}::text)
     WHERE id = ${testId}::uuid
  `.catch((e: any) => console.warn('[ielts] adaptive save warning:', e?.message));
}

/**
 * Resolves a value, or null once the budget runs out.
 *
 * The work is not cancelled — a transcription that misses the budget still lands on
 * its row for marking to use. Only the candidate's wait is bounded.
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

/**
 * How long the candidate may be kept waiting for a follow-up written from what they
 * just said. Past this the scripted question is asked instead — a slightly less
 * tailored test beats a candidate staring at a spinner.
 */
const ADAPTIVE_BUDGET_MS = 6_000;

/** How long starting a test may wait for a freshly written paper before using the bank. */
const PAPER_BUDGET_MS = 15_000;

/**
 * Papers that finished generating after the candidate had already started on a bank
 * paper. Their next test opens instantly on one of these.
 */
const warmPapers = new Map<string, IeltsSet>();
const WARM_PAPER_LIMIT = 500;

function storeWarmPaper(userId: string, paper: IeltsSet | null) {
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
 * Generation takes as long as it takes, and two attempts at 45 seconds each is far
 * longer than anyone will hold a start button. So: use a paper left warm by the last
 * run if there is one, otherwise give generation a short window and fall back to the
 * bank, keeping whatever arrives late for next time.
 */
async function takePaper(userId: string, recentTitles: string[]): Promise<IeltsSet | null> {
  const warm = warmPapers.get(userId);
  if (warm) {
    warmPapers.delete(userId);
    // Refill in the background so the run after this one is instant too.
    void generateIeltsPaper([warm.title, ...recentTitles])
      .then((paper) => storeWarmPaper(userId, paper))
      .catch(() => {});
    return warm;
  }

  const pending = generateIeltsPaper(recentTitles);
  const paper = await withBudget(PAPER_BUDGET_MS, pending);
  if (paper) return paper;

  void pending.then((late) => storeWarmPaper(userId, late)).catch(() => {});
  return null;
}

function stepPayload(script: any[], index: number) {
  if (index >= script.length) return null;
  const s = script[index];
  return {
    i: s.i,
    part: s.part,
    kind: s.kind,
    say: s.say,
    card: s.card ?? null,
    cardSay: s.cardSay ?? null,
    startSay: s.startSay ?? null,
    prepSec: s.prepSec ?? 0,
    maxSec: s.maxSec,
    // Carried through because the follow-up check reads it off this payload, not off
    // the script row it came from.
    opensTopic: Boolean(s.opensTopic),
  };
}

function progress(script: any[]) {
  const seconds = script.reduce((sum, s) => sum + (s.prepSec || 0) + (s.maxSec || 0), 0);
  return {
    total: script.length,
    answerable: script.filter((s) => s.kind !== 'closing').length,
    // Derived from the script rather than hardcoded in the UI, which advertised
    // 11-14 minutes while the test actually ran to eighteen.
    estimatedMinutes: Math.round(seconds / 60),
  };
}

const _grading = new Map<string, Promise<any>>();

const router = Router();
router.use(authenticate);

router.get('/status', async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    const user = await loadUser(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const enabled = await isAiEnabled();
    const q = await quota(user);

    const activeTest = await prisma.ieltsTest.findFirst({
      where: { userId, status: 'active' },
      select: { id: true },
    });

    return res.json({
      enabled,
      remaining: q.remaining,
      limit: q.limit,
      lifetime: q.lifetime,
      isPremium: user.isPremium,
      active: activeTest ? activeTest.id : null,
    });
  } catch (err: any) {
    console.error('[ielts-status] error:', err);
    return res.status(500).json({ error: 'Failed to fetch IELTS status' });
  }
});

const createTestSchema = z.object({
  mode: z.enum(['quick', 'full']).optional(),
}).optional();

router.post('/tests', validateBody(createTestSchema as any), async (req: Request, res: Response) => {
  try {
    const userId = req.user!.userId;
    if (!(await isAiEnabled())) {
      return res.status(503).json({ error: 'IELTS Mock Exam is currently unavailable' });
    }

    const user = await loadUser(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Resuming an active test is always allowed: its quota was claimed when it started.
    let test = await prisma.ieltsTest.findFirst({
      where: { userId, status: 'active' },
    });

    if (!test) {
      // Claim the unit BEFORE writing a paper. Generation is the expensive call, and
      // charging at the end let start/abandon loops run it for free. Check and
      // increment happen in one statement, so parallel requests cannot both pass.
      const claimed = await tryConsumeQuota(user);
      if (!claimed) {
        const q = await quota(user);
        return res.status(403).json({
          error: user.isPremium
            ? `Bugungi IELTS Mock limiti tugadi (Kunlik limit: ${q.limit}/${q.limit}).`
            : `IELTS Mock bepul limiti tugadi (${q.limit}/${q.limit}). Cheksiz imtihon uchun Premium ga o\'ting!`,
          limitReached: true,
        });
      }

      const mode = (req.body?.mode as 'quick' | 'full') || 'full';

      // pickSet has always accepted the ids to avoid, but nothing ever passed them,
      // so a repeat of the same Part 2 card was pure chance. Feed it what this person
      // has actually had recently.
      const previous = await prisma.ieltsTest.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        // Wide enough for the overlap scoring in pickSet to have something to work
        // from; narrow enough that the pool never runs out of fresh cards.
        take: 8,
        select: { setId: true, questions: true },
      });
      const recentIds = previous.map((t) => t.setId);

      // Try for a paper written for this candidate; fall back to the bank on any
      // failure so a slow or unavailable model never blocks a test from starting.
      const recentTitles = previous
        .map((t) => (t.questions as any)?.title)
        .filter(Boolean) as string[];

      const generated = await takePaper(userId, recentTitles);
      const set = generated || pickSet(recentIds);

      try {
        test = await prisma.ieltsTest.create({
          data: {
            userId,
            // Keeps a readable marker of where the paper came from.
            setId: generated ? `gen~${Date.now().toString(36)}` : set.id,
            questions: generated ? (generated as any) : undefined,
            mode,
            status: 'active',
            step: 0,
          },
        });
      } catch (err: any) {
        // The test row never came into being, so the unit claimed above bought
        // nothing. Give it back before deciding what to do with the error.
        await refundQuota(user);

        // A concurrent request already created the user's active test — the
        // "one active test per user" partial index rejected this one. Resume theirs
        // rather than handing back two tests.
        if (err?.code === 'P2002') {
          test = await prisma.ieltsTest.findFirst({ where: { userId, status: 'active' } });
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
    console.error('[ielts-create-test] error:', err);
    return res.status(500).json({ error: 'Failed to start IELTS test' });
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

    if (step > test.step) {
      return res.status(409).json({ error: 'Out of order', expected: test.step });
    }

    const scriptStep = test.script[step];
    const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : null;
    const audio = bodyBuffer && bodyBuffer.length ? bodyBuffer : null;
    const durationMs = Math.min(Math.max(ms || 0, 0), 600_000);

    if (audio) {
      const totalRow = await prisma.$queryRaw<Array<{ total: bigint }>>`
        SELECT COALESCE(sum(octet_length(audio)), 0)::bigint AS total
         FROM ielts_answers WHERE test_id = ${test.id}::uuid
      `;
      if (Number(totalRow[0]?.total || 0) + audio.length > MAX_TEST_BYTES) {
        return res.status(413).json({ error: 'Recording quota for this test exceeded' });
      }
    }

    const contentTypeHeader = (req.headers['content-type'] || 'audio/webm').slice(0, 80);

    await prisma.$executeRaw`
      INSERT INTO ielts_answers (test_id, step, part, question, audio, audio_mime, duration_ms)
       VALUES (${test.id}::uuid, ${step}, ${scriptStep.part}, ${scriptStep.say}, ${audio}, ${audio ? contentTypeHeader : null}, ${durationMs})
       ON CONFLICT (test_id, step) DO NOTHING
    `;

    const advance = await prisma.$queryRaw<Array<{ step: number }>>`
      UPDATE ielts_tests SET step = step + 1
       WHERE id = ${test.id}::uuid AND step = ${step}
       RETURNING step
    `;
    const next = advance[0]?.step ?? test.step;
    const nextStep = stepPayload(test.script, next);

    // Transcribe now, not at marking time. The words are wanted twice — once for the
    // follow-up question below, once for the band at the end — and starting here
    // means the second use costs nothing, because it happens while the candidate is
    // busy answering. This promise is deliberately not awaited on its own.
    const transcribing = audio
      ? startTranscription({
          table: 'ielts_answers',
          testId: test.id,
          step,
          audio,
          mime: contentTypeHeader,
          question: scriptStep.say,
        })
      : null;

    // Part 1 keeps the paper it was given. A real Part 1 works through set topics, and
    // the generator builds three of them with three questions each precisely so the
    // candidate is asked about a spread of subjects; replacing each one with a
    // follow-up to the last answer collapsed that into a single chain. Probing what
    // the candidate actually said is what Parts 2 and 3 are for, so that is where the
    // examiner model is allowed to write.
    // A step that opens a topic carries the examiner's move onto it — the shift away
    // from the cue card that starts Part 3, and the change of theme partway through
    // it. Overwriting one drops the transition and the discussion changes subject out
    // of nowhere. The script marks them.
    const canFollowUp =
      !!nextStep &&
      nextStep.part >= 2 &&
      (nextStep.kind === 'question' || nextStep.kind === 'rounding') &&
      !nextStep.opensTopic;

    if (nextStep && canFollowUp && transcribing) {
      const followUp = await withBudget(
        ADAPTIVE_BUDGET_MS,
        (async () => {
          const t = await transcribing;
          if (!t?.text) return null;
          return generateAdaptiveFollowUpQuestion({
            part: nextStep.part,
            currentQuestion: scriptStep.say,
            answerText: t.text,
            topicTitle: test.set.title,
          });
        })()
      );

      if (followUp) {
        nextStep.say = followUp;
        await saveAdaptiveQuestion(test.id, next, followUp);
      }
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

  const running = _grading.get(test.id);
  if (running) {
    try {
      return res.json({ feedback: await running, cached: false });
    } catch (err: any) {
      const { status, message, retryAfter } = describeError(err);
      if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
      return res.status(status).json({ error: message });
    }
  }

  const job = markTest(test).finally(() => _grading.delete(test.id));
  _grading.set(test.id, job);

  try {
    return res.json({ feedback: await job, cached: false });
  } catch (err: any) {
    const { status, message, retryAfter } = describeError(err);
    if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
    return res.status(status).json({ error: message });
  }
});

router.post('/tests/:id/abandon', validateParams(idParamSchema), async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const { id } = req.params as { id: string };

  await prisma.ieltsTest.updateMany({
    where: { id, userId, status: 'active' },
    data: { status: 'abandoned', finishedAt: new Date() },
  });

  await prisma.$executeRaw`
    UPDATE ielts_answers SET audio = NULL WHERE test_id = ${id}::uuid
  `.catch(() => {});

  return res.json({ ok: true });
});

function noSpeechFeedback(test: any, reason: string) {
  return {
    overall: '2.0',
    fluency: { band: '2.0', comment: reason },
    lexical: { band: '2.0', comment: 'Not enough vocabulary recorded to assess.' },
    grammar: { band: '2.0', comment: 'Not enough grammatical structures recorded to assess.' },
    pronunciation: { band: '2.0', comment: 'No audible speech to evaluate pronunciation.' },
    partNotes: test.mode === 'quick'
      ? { part1: 'No answers recorded.', part2: '', part3: '' }
      : {
          part1: 'No answers recorded.',
          part2: 'No cue card talk recorded.',
          part3: 'No answers recorded.',
        },
    fixes: [],
    advice: 'Check your microphone and answer each question in full sentences to receive a full band evaluation.',
  };
}

async function markTest(test: any) {
  const rows = await prisma.$queryRaw<Array<{ step: number; part: number; question: string; audio: Buffer | null; audio_mime: string | null; duration_ms: number; transcript: any }>>`
    SELECT step, part, question, audio, audio_mime, duration_ms, transcript
     FROM ielts_answers WHERE test_id = ${test.id}::uuid ORDER BY step ASC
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
    // A job still in flight is joined rather than duplicated: finishing the moment
    // the last answer lands is the normal case, not the exception.
    const inFlight = pendingTranscription('ielts_answers', test.id, row.step);
    if (inFlight) {
      transcripts.set(row.step, await inFlight);
      continue;
    }
    const stored = readStored(row.transcript);
    if (stored) transcripts.set(row.step, stored);
  }

  // Anything transcription never reached — a restart mid-test, an answer stored
  // before this ran — is caught up here rather than silently marked as silence.
  const missing = graded.filter((r) => r.audio && r.audio.length && !transcripts.has(r.step));
  if (missing.length) {
    console.warn(`[ielts] catching up ${missing.length} untranscribed answers for ${test.id}`);
    const caught = await fillMissing(
      missing.map((r) => ({
        step: r.step,
        audio: r.audio as Buffer,
        mime: r.audio_mime || 'audio/webm',
        question: r.question,
      })),
      'ielts_answers',
      test.id
    );
    for (const [step, value] of caught) transcripts.set(step, value);
  }

  const heard = graded.filter((r) => transcripts.get(r.step)?.text);
  const attempted = graded.filter((r) => r.audio && r.audio.length && r.duration_ms > 1500);
  const allFailed =
    attempted.length > 0 && attempted.every((r) => transcripts.get(r.step)?.failed);

  // Transcription failing outright is a service problem, not a band 2 performance —
  // say so and let the candidate retry rather than handing them a fabricated score.
  if (allFailed) {
    throw new Error('Could not transcribe this test. Please try marking it again.');
  }

  const feedback = heard.length
    ? await gradeTest({
        mode: test.mode === 'quick' ? 'quick' : 'full',
        answers: graded.map((r) => ({
          part: r.part,
          question: r.question,
          durationMs: r.duration_ms,
          transcript: transcripts.get(r.step)?.text ? transcripts.get(r.step) : null,
        })),
      })
    : noSpeechFeedback(
        test,
        attempted.length
          ? 'Nothing audible could be made out in the recordings. Check the microphone level and speak close to it.'
          : 'No speech was recorded during the test. Please speak clearly for each question.'
      );

  await prisma.ieltsTest.update({
    where: { id: test.id },
    data: {
      feedback,
      status: 'finished',
      finishedAt: new Date(),
    },
  });

  // The quota was claimed when the test started; marking does not charge again.
  await prisma.$executeRaw`
    UPDATE ielts_answers SET audio = NULL WHERE test_id = ${test.id}::uuid
  `.catch((e: any) => console.warn('[ielts] audio cleanup warning:', e?.message));

  return feedback;
}

export { router as ieltsRoutes };
