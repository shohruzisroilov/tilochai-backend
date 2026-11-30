import express, { Router, Response, Request } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import {
  processAIPartnerTurn,
  streamAIPartnerTurn,
  transcribeTurn,
  extractVocab,
  generateTTSAudio,
  isAIEnabled,
  summariseSession,
  recentSummaries,
} from '../services/aiPartnerService.js';
import {
  listConversations,
  createConversation,
  getConversation,
  deleteConversation,
  renameConversation,
  appendMessage,
  contextFor,
  autoTitle,
  isEmptyThread,
  conversationMeta,
  prepareRegeneration,
} from '../services/aiConversationService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { getExaminerVoice } from '../services/openaiClient.js';
import { countedMinutes, MAX_COUNTED_MINUTES } from '../services/sessionDuration.js';
import { sanitizeUser, getDailyResetDateString } from './authRoutes.js';
import { prisma } from '../db/prisma.js';
import { Prisma } from '@prisma/client';
import { tashkentToday } from '../utils/timezone.js';

const router = Router();

/**
 * This is the only JSON endpoint that carries a recording (base64, so ~1.37x the raw
 * bytes). The app-wide parser is capped at 256kb; a spoken turn needs more than that
 * and nothing else does, so the larger ceiling is declared here rather than globally.
 */
const MAX_TURN_AUDIO_BASE64 = '8mb';
const turnBodyParser = express.json({ limit: MAX_TURN_AUDIO_BASE64 });

router.get(
  ['/status', '/ai-partner/status'],
  async (_req: Request, res: Response) => {
    try {
      const enabled = await isAIEnabled();
      return res.json({ ok: true, enabled });
    } catch {
      return res.json({ ok: true, enabled: false });
    }
  }
);

router.post(
  ['/chat', '/ai-partner/chat'],
  authMiddleware,
  aiLimiter,
  turnBodyParser,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);

      let dbUser: any = null;
      if (userId) {
        dbUser = await prisma.user.findUnique({ where: { id: userId } });
        const limitMsg = await limitReason(dbUser);
        if (limitMsg) {
          return res.status(403).json({
            ok: false,
            limitReached: true,
            error: limitMsg,
            message: limitMsg,
          });
        }
      }

      const { text, audioBase64, audioMimeType, history, topic, speakingMode } = req.body || {};

      let parsedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      if (history) {
        try {
          parsedHistory = typeof history === 'string' ? JSON.parse(history) : history;
        } catch {
          parsedHistory = [];
        }
      }

      const userLevel = req.body?.userLevel || dbUser?.level || (req as any).user?.level || 'b1';

      // The partner used to meet everyone fresh: `topic` was accepted and dropped, and
      // there was no name and no memory of previous sessions. Only read the memory on
      // the first turn — after that the conversation itself carries the context.
      const isFirstTurn = parsedHistory.length === 0;
      const summaries = isFirstTurn && userId ? await recentSummaries(userId) : [];

      const result = await processAIPartnerTurn({
        userInputText: text,
        audioBase64,
        audioMimeType,
        history: parsedHistory,
        userLevel,
        userName: dbUser?.displayName || null,
        recentSummaries: summaries,
        topic: typeof topic === 'string' && topic.trim() ? topic.trim().slice(0, 120) : null,
      });

      return res.json({
        ok: true,
        ...result,
      });
    } catch (err: any) {
      console.error('[ai-partner-chat] Error:', err?.message || err);
      const isSpeechError = err?.message?.includes('No speech detected') || err?.message?.includes('Speech recognition');
      return res.status(isSpeechError ? 400 : 503).json({
        ok: false,
        error: err?.message || 'Suhbatdosh AI is currently unavailable. Please try again shortly.',
        message: err?.message || 'Suhbatdosh AI is currently unavailable. Please try again shortly.',
      });
    }
  }
);

/** Every route below asks the same two questions of the caller. */
function callerId(req: Request): string | null {
  return (req as any).user?.userId || (req as any).user?.id || (req as any).userId || null;
}

/**
 * Bugun AI bilan mashq qilish mumkinmi; mumkin bo'lmasa foydalanuvchiga ko'rsatiladigan sabab.
 *
 * Bepul foydalanuvchi: umumiy kunlik bepul daqiqalar (jonli + AI) va bonus. Hisoblagich
 * sanasini tekshiramiz: kechagi `daily_minutes` bugun bloklamasin.
 *
 * Premium: jonli suhbat cheksiz, AI esa kuniga `premium_ai_daily_minutes` (standart 30,
 * 0 = cheksiz). AI daqiqasi taxminan $0.02 turadi, cheksiz AI Premium narxidan qimmatga
 * tushardi (docs/biznes/audit.md, docs/qarorlar.md). daily_minutes jonli va AI uchun umumiy,
 * shuning uchun AI vaqti bugungi `kind='ai'` sessiyalardan hisoblanadi.
 */
async function limitReason(dbUser: any): Promise<string | null> {
  if (!dbUser) return null;
  if (dbUser.isPremium) {
    const aiCap = getSettingIntSync('premium_ai_daily_minutes');
    if (aiCap <= 0) return null;
    const rows = await prisma.$queryRaw<Array<{ minutes: number }>>`
      SELECT COALESCE(SUM(${COUNTED_AI_MINUTES}), 0)::int AS minutes
        FROM sessions s
       WHERE s.user_a_id = ${dbUser.id}::uuid
         AND s.kind = 'ai'
         AND s.started_at IS NOT NULL AND s.ended_at IS NOT NULL
         AND ((s.started_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tashkent')::date
             = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
    `.catch(() => [{ minutes: 0 }]);
    return (rows[0]?.minutes ?? 0) >= aiCap ? PREMIUM_AI_LIMIT_MESSAGE(aiCap) : null;
  }
  const dailyLimit = getSettingIntSync('daily_free_minutes');
  if (dailyLimit <= 0) return null;
  const todayStr = tashkentToday();
  const resetStr = getDailyResetDateString(dbUser.dailyResetAt);
  const usedMinutes = resetStr === todayStr ? (dbUser.dailyMinutes || 0) : 0;
  const bonusMinutes = dbUser.bonusMinutes || 0;
  const available = Math.max(0, dailyLimit - usedMinutes) + bonusMinutes;
  return available <= 0 ? LIMIT_MESSAGE : null;
}

const COUNTED_AI_MINUTES = Prisma.raw(
  'GREATEST(LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, 60), 0)'
);

const PREMIUM_AI_LIMIT_MESSAGE = (cap: number) =>
  `You used your ${cap} AI minutes for today. Talking with real partners is still unlimited.`;

const LIMIT_MESSAGE =
  'Daily free practice limit reached. Upgrade to Premium for unlimited talking.';

// ─── Saved conversations ───────────────────────────────────────────────────
//
// The history list, and the thread behind each row. A conversation id is a uuid, but
// that is obscurity rather than ownership, so every one of these is scoped by the
// caller's user id inside the service rather than trusting the id in the URL.

router.get(
  ['/conversations', '/ai-partner/conversations'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const conversations = await listConversations(userId);
      return res.json({ ok: true, conversations });
    } catch (err: any) {
      console.error('[ai-conversations-list]', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to load conversations' });
    }
  }
);

router.post(
  ['/conversations', '/ai-partner/conversations'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : null;
      const conversation = await createConversation(userId, topic || null);
      return res.json({ ok: true, conversation });
    } catch (err: any) {
      console.error('[ai-conversations-create]', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to start a new chat' });
    }
  }
);

router.get(
  ['/conversations/:id', '/ai-partner/conversations/:id'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const conversation = await getConversation(userId, req.params.id);
      if (!conversation) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      return res.json({ ok: true, conversation });
    } catch (err: any) {
      console.error('[ai-conversations-get]', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to load the conversation' });
    }
  }
);

router.patch(
  ['/conversations/:id', '/ai-partner/conversations/:id'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const title = String(req.body?.title || '').trim();
      if (!title) return res.status(400).json({ ok: false, error: 'title is required' });
      const renamed = await renameConversation(userId, req.params.id, title);
      if (!renamed) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      return res.json({ ok: true });
    } catch (err: any) {
      console.error('[ai-conversations-rename]', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to rename the conversation' });
    }
  }
);

router.delete(
  ['/conversations/:id', '/ai-partner/conversations/:id'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = callerId(req);
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const deleted = await deleteConversation(userId, req.params.id);
      if (!deleted) return res.status(404).json({ ok: false, error: 'Conversation not found' });
      return res.json({ ok: true });
    } catch (err: any) {
      console.error('[ai-conversations-delete]', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to delete the conversation' });
    }
  }
);

/**
 * Speech to text on its own.
 *
 * Voice mode puts the user's own words on screen before the reply exists, so the two
 * halves of a spoken turn are two requests now rather than one: this, then the stream
 * below. Splitting them is what lets the caption appear while the partner is still
 * thinking.
 */
router.post(
  ['/transcribe', '/ai-partner/transcribe'],
  authMiddleware,
  aiLimiter,
  turnBodyParser,
  async (req: Request, res: Response) => {
    try {
      const { audioBase64, audioMimeType } = req.body || {};
      if (!audioBase64) return res.status(400).json({ ok: false, error: 'audioBase64 is required' });

      const userId = callerId(req);
      const dbUser = userId
        ? await prisma.user.findUnique({ where: { id: userId } }).catch(() => null)
        : null;
      const limitMsg = await limitReason(dbUser);
      if (limitMsg) {
        return res
          .status(403)
          .json({ ok: false, limitReached: true, error: limitMsg, message: limitMsg });
      }

      const result = await transcribeTurn(String(audioBase64), audioMimeType || 'audio/webm');
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      const isSpeechError = /No speech detected|Speech recognition/i.test(err?.message || '');
      return res.status(isSpeechError ? 400 : 503).json({
        ok: false,
        error: err?.message || 'Could not hear that. Please try again.',
      });
    }
  }
);

/**
 * One turn of the conversation, streamed back as server-sent events.
 *
 * Event types:
 *   meta      — ids assigned to this turn, sent before any text
 *   delta     — one chunk of the reply, as it is generated
 *   sentence  — a finished sentence with its audio, voice mode only
 *   vocab     — the word worth keeping from this reply, if any
 *   title     — the thread's generated name, after the first exchange
 *   done      — the full reply text, once
 *   error     — something went wrong; the stream ends after this
 *
 * The response is not JSON, so an error after the headers are out cannot be a status
 * code — it goes down the stream as an `error` event and the client shows it in place
 * of the reply.
 */
router.post(
  ['/stream', '/ai-partner/stream'],
  authMiddleware,
  aiLimiter,
  async (req: Request, res: Response) => {
    const userId = callerId(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

    let conversation: Awaited<ReturnType<typeof conversationMeta>> = null;
    let dbUser: any = null;
    try {
      dbUser = await prisma.user.findUnique({ where: { id: userId } }).catch(() => null);
      const limitMsg = await limitReason(dbUser);
      if (limitMsg) {
        return res.status(403).json({ ok: false, limitReached: true, error: limitMsg, message: limitMsg });
      }

      const regenerating = req.body?.regenerate === true;
      const bodyText = String(req.body?.text || '').trim();
      if (!bodyText && !regenerating) {
        return res.status(400).json({ ok: false, error: 'text is required' });
      }

      const conversationId = String(req.body?.conversationId || '').trim();
      conversation = conversationId ? await conversationMeta(userId, conversationId) : null;
      if (!conversation) {
        return res.status(404).json({ ok: false, error: 'Conversation not found' });
      }
    } catch (err: any) {
      console.error('[ai-partner-stream] preflight error:', err?.message || err);
      return res.status(500).json({ ok: false, error: 'Failed to prepare stream' });
    }

    const regenerating = req.body?.regenerate === true;
    const bodyText = String(req.body?.text || '').trim();
    const conversationId = String(req.body?.conversationId || '').trim();

    const speakSentences = req.body?.voice === true;
    const isVoiceTurn = speakSentences;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // nginx buffers proxied responses by default, which holds every token until the
    // reply is finished — the exact thing streaming exists to avoid.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (event: string, data: any) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // A client that navigates away mid-reply should stop the generation, not pay for
    // the rest of it into a socket nobody is reading.
    //
    // Watched on the response, not the request. Since Node 16 the request emits
    // 'close' as soon as its body has been read — milliseconds in, on every single
    // call — so listening there aborted every reply after its first token. The
    // response emits 'close' once, at the real end, and `writableFinished` is what
    // separates "the reply was delivered" from "the client hung up".
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });

    try {
      let userText = bodyText;
      let history: Array<{ role: 'user' | 'assistant'; content: string }>;
      let firstTurn = false;

      if (regenerating) {
        const rewound = await prepareRegeneration(conversationId);
        if (!rewound) {
          send('error', { error: 'There is nothing to try again.' });
          return res.end();
        }
        userText = rewound.userText;
        history = rewound.history;
        send('meta', { conversationId, regenerated: true });
      } else {
        [firstTurn, history] = await Promise.all([
          isEmptyThread(conversationId),
          contextFor(conversationId),
        ]);
        const userMessage = await appendMessage(conversationId, 'user', userText, isVoiceTurn);
        send('meta', { userMessageId: userMessage.id, conversationId });
      }

      // Only the first turn reads the memory of past sessions — after that the thread
      // itself carries the context, and re-reading it every turn is wasted tokens.
      const summaries = firstTurn ? await recentSummaries(userId) : [];

      const reply = await streamAIPartnerTurn(
        {
          userText,
          history,
          userLevel: req.body?.userLevel || dbUser?.level || 'b1',
          userName: dbUser?.displayName || null,
          recentSummaries: summaries,
          topic: conversation?.topic || null,
          speakSentences,
          signal: abort.signal,
        },
        {
          onDelta: (delta) => send('delta', { delta }),
          onSentence: speakSentences
            ? (sentence, audioUrl) => send('sentence', { sentence, audioUrl })
            : undefined,
        }
      );

      if (!reply) {
        send('error', { error: 'The reply came back empty. Please try again.' });
        return res.end();
      }

      const assistantMessage = await appendMessage(conversationId, 'assistant', reply, isVoiceTurn);
      send('done', { text: reply, assistantMessageId: assistantMessage.id });

      // Both of these are extras that the reply does not wait on, and neither is worth
      // failing the turn over — they are sent if they arrive before the client hangs up.
      // A client that has already gone (a stopped reply, or a voice turn talked over)
      // gets neither: they are two more paid calls for output nobody will read.
      if (abort.signal.aborted) return res.end();

      const [vocab, title] = await Promise.all([
        extractVocab(reply, req.body?.userLevel || dbUser?.level),
        firstTurn ? autoTitle(conversationId, userText) : Promise.resolve(null),
      ]);
      if (vocab) send('vocab', { vocab });
      if (title) send('title', { title });

      return res.end();
    } catch (err: any) {
      console.error('[ai-partner-stream]', err?.message || err);
      send('error', {
        error: err?.message || 'Suhbatdosh AI is currently unavailable. Please try again shortly.',
      });
      return res.end();
    }
  }
);

// High-quality AI Voice TTS endpoint
router.post(
  ['/tts', '/ai-partner/tts'],
  authMiddleware,
  aiLimiter,
  async (req: Request, res: Response) => {
    try {
      const { text, role } = req.body || {};
      if (!text || !String(text).trim()) {
        return res.status(400).json({ ok: false, error: 'text is required' });
      }
      // The mock examiner speaks in the voice its own name implies. The voice is
      // resolved here rather than sent by the client, so the request cannot name an
      // arbitrary one.
      const voice = role === 'examiner' ? await getExaminerVoice() : undefined;
      const audioUrl = await generateTTSAudio(String(text).trim(), voice);
      if (!audioUrl) {
        return res.json({ ok: false, error: 'TTS audio generation failed' });
      }
      return res.json({ ok: true, audioUrl });
    } catch (err: any) {
      console.error('[ai-partner-tts] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to generate TTS audio' });
    }
  }
);


// Save word or correction to user's vocabulary bank
router.post(
  ['/vocabulary', '/ai-partner/vocabulary'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;
      const { word, meaning, example, category } = req.body || {};
      if (!word) return res.status(400).json({ ok: false, error: 'word is required' });
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

      await prisma.$executeRawUnsafe(
        `INSERT INTO user_vocabulary_bank (user_id, word, meaning, example, category) VALUES ($1::uuid, $2, $3, $4, $5)`,
        String(userId),
        String(word),
        String(meaning || ''),
        String(example || ''),
        String(category || 'vocab')
      );

      return res.json({ ok: true, message: 'Saved to vocabulary bank' });
    } catch (err: any) {
      console.error('[vocabulary-save] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to save to vocabulary bank' });
    }
  }
);

// Get user's saved vocabulary bank (cursor-paginated)
router.get(
  ['/vocabulary', '/ai-partner/vocabulary'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;
      const rawCursor = req.query.cursor ? Number(req.query.cursor) : null;
      const hasCursor = rawCursor !== null && Number.isInteger(rawCursor) && rawCursor > 0;

      const rows: any[] = hasCursor
        ? await prisma.$queryRawUnsafe(
            `SELECT id, word, meaning, example, category, created_at FROM user_vocabulary_bank WHERE user_id = $1::uuid AND id < $2 ORDER BY id DESC LIMIT $3`,
            String(userId),
            rawCursor,
            limit + 1
          )
        : await prisma.$queryRawUnsafe(
            `SELECT id, word, meaning, example, category, created_at FROM user_vocabulary_bank WHERE user_id = $1::uuid ORDER BY id DESC LIMIT $2`,
            String(userId),
            limit + 1
          );

      const list = Array.isArray(rows) ? rows : [];
      const hasMore = list.length > limit;
      const items = hasMore ? list.slice(0, limit) : list;
      const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;

      return res.json({ ok: true, items, pagination: { nextCursor, hasMore, limit } });
    } catch (err: any) {
      console.error('[vocabulary-list] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to fetch vocabulary bank' });
    }
  }
);

// Delete word from vocabulary bank
router.delete(
  ['/vocabulary/:id', '/ai-partner/vocabulary/:id'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
      const vocabId = Number(req.params.id);
      if (!Number.isInteger(vocabId) || vocabId <= 0) {
        return res.status(400).json({ ok: false, error: 'Invalid vocabulary id' });
      }

      await prisma.$executeRawUnsafe(
        `DELETE FROM user_vocabulary_bank WHERE id = $1 AND user_id = $2::uuid`,
        vocabId,
        String(userId)
      );
      return res.json({ ok: true, message: 'Deleted from vocabulary bank' });
    } catch (err: any) {
      console.error('[vocabulary-delete] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to delete vocabulary item' });
    }
  }
);

// Record AI partner session duration into user's daily minutes
router.post(
  ['/session-end', '/ai-partner/session-end'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;
      // The client reports this, so it cannot be trusted upward or downward: clamp it
      // through the same rule real sessions use (30s floor, 60min ceiling) rather than
      // recomputing the maths a second time and drifting from it.
      const { durationSeconds, history, wpmSamples } = req.body || {};
      const durSec = Math.min(
        Math.max(parseInt(durationSeconds || '0', 10) || 0, 0),
        MAX_COUNTED_MINUTES * 60
      );
      const minutesToAdd = countedMinutes(durSec);
      let sessionStats: { turnCount: number; wordsSpoken: number; avgWpm: number | null } | null = null;

      if (userId && minutesToAdd > 0) {
        const dailyLimit = Math.max(getSettingIntSync('daily_free_minutes'), 0);
        await prisma.$executeRaw`
          UPDATE users SET
             daily_minutes = CASE
               WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN ${minutesToAdd}
               ELSE COALESCE(daily_minutes, 0) + ${minutesToAdd}
             END,
             bonus_minutes = CASE
               WHEN ${dailyLimit} <= 0 THEN COALESCE(bonus_minutes, 0)
               ELSE GREATEST(
                 0,
                 COALESCE(bonus_minutes, 0) - GREATEST(
                   0,
                   (CASE WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(daily_minutes, 0) END + ${minutesToAdd})
                   - GREATEST(${dailyLimit}, CASE WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(daily_minutes, 0) END)
                 )
               )
             END,
             daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
           WHERE id = ${userId}::uuid
        `;

        // Record the practice as a session so it reaches the streak, the profile
        // stats and the recent-sessions list. Without this, half an hour with the AI
        // partner left no trace anywhere and looked like nothing had happened.
        const endedAt = new Date();
        const startedAt = new Date(endedAt.getTime() - durSec * 1000);

        const turns: Array<{ role: 'user' | 'assistant'; content: string }> = Array.isArray(history)
          ? history.filter((h: any) => h?.role && typeof h?.content === 'string').slice(-40)
          : [];

        const userTurns = turns.filter((h) => h.role === 'user');
        const wordsSpoken = userTurns.reduce(
          (sum, h) => sum + h.content.trim().split(/\s+/).filter(Boolean).length,
          0
        );

        const samples = (Array.isArray(wpmSamples) ? wpmSamples : [])
          .map((n: any) => Number(n))
          .filter((n: number) => Number.isFinite(n) && n > 0 && n < 400);
        const avgWpm = samples.length
          ? Math.round(samples.reduce((a: number, b: number) => a + b, 0) / samples.length)
          : null;

        const summary = turns.length ? await summariseSession(turns) : null;

        await prisma.session
          .create({
            data: {
              userAId: userId,
              // No second person; `kind` is what tells the queries this was the AI.
              userBId: null,
              kind: 'ai',
              status: 'ended',
              startedAt,
              endedAt,
              minutesCounted: true,
              summary,
              turnCount: userTurns.length,
              wordsSpoken,
              avgWpm,
            },
          })
          .catch((err: any) => console.error('[ai-partner-session-end] session insert:', err?.message));

        sessionStats = { turnCount: userTurns.length, wordsSpoken, avgWpm };
      }

      const dbUser = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
      return res.json({
        ok: true,
        user: dbUser ? sanitizeUser(dbUser) : null,
        addedMinutes: minutesToAdd,
        stats: sessionStats,
      });
    } catch (err: any) {
      console.error('[ai-partner-session-end] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to record session duration' });
    }
  }
);

export default router;
