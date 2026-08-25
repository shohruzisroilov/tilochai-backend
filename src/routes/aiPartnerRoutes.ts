import { Router, Response, Request } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { processAIPartnerTurn } from '../services/aiPartnerService.js';

const router = Router();

router.post(
  ['/chat', '/ai-partner/chat'],
  authMiddleware,
  async (req: Request, res: Response) => {
    try {
      const { text, audioBase64, audioMimeType, history } = req.body || {};

      let parsedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      if (history) {
        try {
          parsedHistory = typeof history === 'string' ? JSON.parse(history) : history;
        } catch {
          parsedHistory = [];
        }
      }

      const result = await processAIPartnerTurn({
        userInputText: text,
        audioBase64,
        audioMimeType,
        history: parsedHistory,
      });

      return res.json({
        ok: true,
        ...result,
      });
    } catch (err: any) {
      console.error('[ai-partner-chat] Technical Error:', err?.message || err);
      return res.status(503).json({
        ok: false,
        error: 'Hozirda Suhbatdosh AI vaqtincha band. Iltimos, birozdan so‘ng qayta urinib ko‘ring.',
        message: 'Suhbatdosh AI is currently unavailable. Please try again shortly.',
      });
    }
  }
);

export default router;
