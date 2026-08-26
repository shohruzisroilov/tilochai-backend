import { Router, Response, Request } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { processAIPartnerTurn, generateTTSAudio, isAIEnabled } from '../services/aiPartnerService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import { countedMinutes, MAX_COUNTED_MINUTES } from '../services/sessionDuration.js';
import { sanitizeUser, getDailyResetDateString } from './authRoutes.js';
import { prisma } from '../db/prisma.js';

const router = Router();

router.get(
  ['/status', '/ai-partner/status'],
  authMiddleware,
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
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;

      let dbUser: any = null;
      if (userId) {
        dbUser = await prisma.user.findUnique({ where: { id: userId } });
        if (dbUser && !dbUser.isPremium) {
          const todayStr = new Date().toISOString().slice(0, 10);
          const resetStr = getDailyResetDateString(dbUser.dailyResetAt);
          const usedMinutes = resetStr === todayStr ? (dbUser.dailyMinutes || 0) : 0;
          const dailyLimit = getSettingIntSync('daily_free_minutes');
          if (usedMinutes >= dailyLimit) {
            return res.status(403).json({
              ok: false,
              limitReached: true,
              error: 'Daily free practice limit reached. Upgrade to Premium for unlimited talking.',
              message: 'Daily free practice limit reached. Upgrade to Premium for unlimited talking.',
            });
          }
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

      const result = await processAIPartnerTurn({
        userInputText: text,
        audioBase64,
        audioMimeType,
        history: parsedHistory,
        userLevel,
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

// High-quality AI Voice TTS endpoint
router.post(
  ['/tts', '/ai-partner/tts'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const { text } = req.body || {};
      if (!text || !String(text).trim()) {
        return res.status(400).json({ ok: false, error: 'text is required' });
      }
      const audioUrl = await generateTTSAudio(String(text).trim());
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

// Get user's saved vocabulary bank
router.get(
  ['/vocabulary', '/ai-partner/vocabulary'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.userId || (req as any).user?.id || (req as any).userId;
      if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

      const items: any = await prisma.$queryRawUnsafe(
        `SELECT id, word, meaning, example, category, created_at FROM user_vocabulary_bank WHERE user_id = $1::uuid ORDER BY id DESC`,
        String(userId)
      );
      return res.json({ ok: true, items: items || [] });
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
      const { id } = req.params;

      await prisma.$executeRawUnsafe(
        `DELETE FROM user_vocabulary_bank WHERE id = $1 AND user_id = $2::uuid`,
        parseInt(id, 10),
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
      const { durationSeconds } = req.body || {};
      const durSec = Math.min(
        Math.max(parseInt(durationSeconds || '0', 10) || 0, 0),
        MAX_COUNTED_MINUTES * 60
      );
      const minutesToAdd = countedMinutes(durSec);

      if (userId && minutesToAdd > 0) {
        await prisma.$executeRaw`
          UPDATE users SET
             daily_minutes = CASE
               WHEN daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN ${minutesToAdd}
               ELSE daily_minutes + ${minutesToAdd}
             END,
             daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
           WHERE id = ${userId}::uuid
        `;
      }

      const dbUser = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
      return res.json({ ok: true, user: dbUser ? sanitizeUser(dbUser) : null, addedMinutes: minutesToAdd });
    } catch (err: any) {
      console.error('[ai-partner-session-end] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to record session duration' });
    }
  }
);

export default router;
