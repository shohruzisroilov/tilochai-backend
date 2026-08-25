import { Router, Response, Request } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { processAIPartnerTurn, generateTTSAudio, isAIEnabled } from '../services/aiPartnerService.js';
import { prisma } from '../db/prisma.js';

const router = Router();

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
  async (req: Request, res: Response) => {
    try {
      const { text, audioBase64, audioMimeType, history, topic, speakingMode } = req.body || {};

      let parsedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      if (history) {
        try {
          parsedHistory = typeof history === 'string' ? JSON.parse(history) : history;
        } catch {
          parsedHistory = [];
        }
      }

      const userLevel = req.body?.userLevel || (req as any).user?.level || 'b1';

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

// Save word or correction to user's vocabulary bank
router.post(
  ['/vocabulary', '/ai-partner/vocabulary'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const userId = (req as any).user?.id || (req as any).userId;
      const { word, meaning, example, category } = req.body || {};
      if (!word) return res.status(400).json({ ok: false, error: 'word is required' });

      await prisma.$executeRawUnsafe(
        `INSERT INTO user_vocabulary_bank (user_id, word, meaning, example, category) VALUES ($1, $2, $3, $4, $5)`,
        BigInt(userId),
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
      const userId = (req as any).user?.id || (req as any).userId;
      const items: any = await prisma.$queryRawUnsafe(
        `SELECT id, word, meaning, example, category, created_at FROM user_vocabulary_bank WHERE user_id = $1 ORDER BY id DESC`,
        BigInt(userId)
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
      const userId = (req as any).user?.id || (req as any).userId;
      const { id } = req.params;
      await prisma.$executeRawUnsafe(
        `DELETE FROM user_vocabulary_bank WHERE id = $1 AND user_id = $2`,
        parseInt(id, 10),
        BigInt(userId)
      );
      return res.json({ ok: true, message: 'Deleted from vocabulary bank' });
    } catch (err: any) {
      console.error('[vocabulary-delete] Error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to delete vocabulary item' });
    }
  }
);

// Convert text response to natural audio speech (TTS)
router.post(
  ['/tts', '/ai-partner/tts'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const { text } = req.body || {};
      if (!text) return res.status(400).json({ ok: false, error: 'text is required' });
      const audioUrl = await generateTTSAudio(text);
      return res.json({ ok: !!audioUrl, audioUrl });
    } catch (err: any) {
      console.error('[tts] Error:', err);
      return res.status(500).json({ ok: false, error: 'TTS generation failed' });
    }
  }
);

export default router;
