import { Router, Request, Response } from 'express';
import express from 'express';
import z from 'zod';
import { authenticate } from '../middleware/auth.js';
import { buildCefrScript, pickCefrSet, getCefrSet } from '../config/cefrBank.js';
import { generateCefrPaper } from '../services/examGenerator.js';
import { prisma } from '../db/prisma.js';
import { cefrQuota, tryConsumeCefrQuota, refundCefrQuota, loadUser } from '../services/cefrQuotaService.js';
import { gradeCefrTest } from '../services/cefrService.js';
import { validateParams, validateQuery } from '../middleware/validate.js';
import { isAiEnabled } from '../services/ieltsService.js';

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
  return { ...test, set, script: buildCefrScript(set, examinerName) };
}

function progress(script: any[]) {
  const seconds = script.reduce((sum, s) => sum + (s.prepSec || 0) + (s.maxSec || 0), 0);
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
        return res.status(403).json({
          error: user.isPremium
            ? 'Bugungi CEFR Mock limiti tugadi (Kunlik limit: 3/3).'
            : 'CEFR Mock bepul limiti tugadi (3/3). Cheksiz imtihon uchun Premium ga o\'ting!',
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

      const generated = await generateCefrPaper(recentTitles);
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

    const scriptStep = test.script[step];
    const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : null;
    const audio = bodyBuffer && bodyBuffer.length ? bodyBuffer : null;
    const durationMs = Math.min(Math.max(ms || 0, 0), 600_000);
    const contentTypeHeader = (req.headers['content-type'] || 'audio/webm').slice(0, 80);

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

  const rawAnswers = await prisma.cefrAnswer.findMany({
    where: { testId: test.id },
    orderBy: { step: 'asc' },
  });

  const answersList = rawAnswers.map((a) => ({
    part: a.part,
    question: a.question,
    audio: a.audio,
    mime: a.audioMime ?? 'audio/webm',
    durationMs: a.durationMs,
  }));

  let gradingPromise = _grading.get(test.id);
  if (!gradingPromise) {
    gradingPromise = (async () => {
      try {
        const result = await gradeCefrTest(answersList);
        await prisma.cefrTest.update({
          where: { id: test.id },
          data: {
            status: 'finished',
            finishedAt: new Date(),
            feedback: result,
          },
        });
        return result;
      } finally {
        _grading.delete(test.id);
      }
    })();
    _grading.set(test.id, gradingPromise);
  }

  try {
    const feedback = await gradingPromise;
    return res.json({ feedback, cached: false });
  } catch (err: any) {
    console.error('[cefr-finish] grading error:', err);
    return res.status(500).json({ error: 'Evaluation failed' });
  }
});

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

  return res.json({ success: true, status: 'abandoned' });
});

export default router;
