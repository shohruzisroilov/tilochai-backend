import { Router, Request, Response } from 'express';
import { prisma } from '../db/prisma.js';
import { userSockets } from '../services/socketService.js';
import { getSpeakingHourInfo } from '../services/speakingHour.js';

/**
 * Ochiq landing sahifa uchun ijtimoiy dalil: haqiqiy raqamlar va tasdiqlangan sharhlar.
 * Autentifikatsiyasiz, chunki landing Telegram'dan tashqarida ochiladi.
 *
 * Maxfiylik: sharh muallifidan faqat ism va familiyaning bosh harfi ("Aziza K."), rasm va
 * username yo'q. Faqat admin tasdiqlagan, matni bor, 4–5 yulduzli sharhlar chiqadi.
 * 10 daqiqa keshlanadi: sahifani har ochishda bazaga og'ir COUNT so'rovlari ketmasin.
 */
const router = Router();

const CACHE_TTL_MS = 10 * 60 * 1000;
let cache: { at: number; data: unknown } | null = null;

export function shortName(displayName: string | null | undefined): string {
  const parts = String(displayName || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Tiloch user';
  const first = parts[0].slice(0, 20);
  return parts[1] ? `${first} ${parts[1][0].toUpperCase()}.` : first;
}

router.get('/public/landing', async (_req: Request, res: Response) => {
  try {
    if (!cache || Date.now() - cache.at > CACHE_TTL_MS) {
      const [statsRows, ratingRows, reviewRows] = await Promise.all([
        prisma.$queryRaw<Array<{ users: number; talks: number; minutes: number }>>`
          SELECT
            (SELECT count(*)::int FROM users WHERE has_onboarded) AS users,
            (SELECT count(*)::int FROM sessions WHERE status = 'ended' AND kind = 'human' AND started_at IS NOT NULL) AS talks,
            (SELECT COALESCE(SUM(GREATEST(LEAST(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60, 60), 0)), 0)::int
               FROM sessions WHERE status = 'ended' AND started_at IS NOT NULL AND ended_at IS NOT NULL) AS minutes
        `,
        prisma.$queryRaw<Array<{ total: number; avg: number | null }>>`
          SELECT count(*)::int AS total, ROUND(AVG(rating)::numeric, 1)::float AS avg
            FROM app_reviews WHERE is_approved = true
        `,
        prisma.$queryRaw<Array<{ rating: number; comment: string; display_name: string | null; level: number | null }>>`
          SELECT r.rating, r.comment, u.display_name, u.level
            FROM app_reviews r
            LEFT JOIN users u ON u.id = r.user_id
           WHERE r.is_approved = true
             AND length(trim(coalesce(r.comment, ''))) > 0
           ORDER BY r.created_at DESC
           LIMIT 20
        `,
      ]);
      cache = {
        at: Date.now(),
        data: {
          stats: statsRows[0] ?? { users: 0, talks: 0, minutes: 0 },
          rating: ratingRows[0] ?? { total: 0, avg: null },
          reviews: reviewRows.map((r) => ({
            rating: r.rating,
            comment: r.comment.trim().slice(0, 280),
            name: shortName(r.display_name),
            level: r.level ?? null,
          })),
        },
      };
    }
    // "48 online now" (mockup 12b): jonli raqam, keshdan tashqarida. Ulangan socketlar soni
    // (har foydalanuvchiga bitta). Brauzer keshi qisqa, shunda raqam eskirib qolmaydi.
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.json({ ...(cache.data as object), online: userSockets.size });
  } catch (err: any) {
    console.error('[public/landing]', err?.message);
    return res.status(500).json({ error: 'Unavailable' });
  }
});

/**
 * Speaking Hour: soati (admin `prime_time_hour`), hozir jonlimi, qancha qoldi va kunning mavzusi.
 * Shaxsiy ma'lumot yo'q, shuning uchun ochiq: Home kartasi va landing ishlatadi.
 * Hozir online odamlar soni ham qo'shiladi: "hozir 7 kishi gaplashyapti" kirishga undaydi.
 */
router.get('/public/speaking-hour', (_req: Request, res: Response) => {
  const info = getSpeakingHourInfo();
  res.setHeader('Cache-Control', 'public, max-age=60');
  return res.json({ ...info, onlineNow: userSockets.size });
});

export const publicRoutes = router;
