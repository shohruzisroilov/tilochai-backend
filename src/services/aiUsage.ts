import { prisma } from '../db/prisma.js';
import { getSettingIntSync } from './settingsService.js';
import { countedMinutes, MAX_COUNTED_MINUTES } from './sessionDuration.js';

/**
 * AI suhbat daqiqalarini hisoblash.
 *
 * Ilgari daqiqalarni faqat ilova o'zi suhbat oxirida yuborardi (POST /session-end). Ilova yopilsa
 * yoki so'rov ketmasa, hech narsa yozilmasdi: bepul foydalanuvchi AI'dan cheksiz foydalanardi,
 * OpenAI xarajati esa hisoblanmasdi (docs/texnik/audit.md M-6).
 *
 * Endi server har bir AI murojaatini (touchAiActivity) xotirada kuzatadi. Suhbat IDLE_MS jim
 * qolsa va /session-end kelmagan bo'lsa, birinchi va oxirgi murojaat oralig'i serverning o'zi
 * tomonidan yoziladi. /session-end kelsa, kuzatuv o'chiriladi (takeAiActivity), shuning uchun
 * daqiqa ikki marta hisoblanmaydi. Server qayta ishga tushsa xotira yo'qoladi — kamdan-kam
 * holat, eski xatti-harakatdan yomon emas.
 */
const IDLE_MS = 5 * 60 * 1000;
/** Oxirgi murojaatdan keyingi javobni tinglash vaqti uchun qo'shimcha. */
const TAIL_SEC = 30;

const activity = new Map<string, { start: number; last: number }>();

export function touchAiActivity(userId: string | null | undefined): void {
  if (!userId) return;
  const now = Date.now();
  const cur = activity.get(userId);
  if (cur && now - cur.last < IDLE_MS) cur.last = now;
  else activity.set(userId, { start: now, last: now });
}

/** /session-end chaqirganda: kuzatuvni olib tashlaydi (ilova o'zi hisobot beradi). */
export function takeAiActivity(userId: string | null | undefined): void {
  if (userId) activity.delete(userId);
}

export async function addAiMinutes(userId: string, minutes: number): Promise<void> {
  if (!userId || minutes <= 0) return;
  const dailyLimit = Math.max(getSettingIntSync('daily_free_minutes'), 0);
  await prisma.$executeRaw`
          UPDATE users SET
             daily_minutes = CASE
               WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN ${minutes}
               ELSE COALESCE(daily_minutes, 0) + ${minutes}
             END,
             bonus_minutes = CASE
               WHEN ${dailyLimit} <= 0 THEN COALESCE(bonus_minutes, 0)
               ELSE GREATEST(
                 0,
                 COALESCE(bonus_minutes, 0) - GREATEST(
                   0,
                   (CASE WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(daily_minutes, 0) END + ${minutes})
                   - GREATEST(${dailyLimit}, CASE WHEN daily_reset_at IS NULL OR daily_reset_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date THEN 0 ELSE COALESCE(daily_minutes, 0) END)
                 )
               )
             END,
             daily_reset_at = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
           WHERE id = ${userId}::uuid
        `;
}

export async function sweepIdle(): Promise<void> {
  const now = Date.now();
  for (const [userId, a] of activity) {
    if (now - a.last < IDLE_MS) continue;
    activity.delete(userId);
    const durSec = Math.min((a.last - a.start) / 1000 + TAIL_SEC, MAX_COUNTED_MINUTES * 60);
    const minutes = countedMinutes(durSec);
    if (minutes <= 0) continue;
    try {
      await addAiMinutes(userId, minutes);
      await prisma.session.create({
        data: {
          userAId: userId,
          userBId: null,
          kind: 'ai',
          status: 'ended',
          startedAt: new Date(a.start),
          endedAt: new Date(a.start + durSec * 1000),
          minutesCounted: true,
        },
      });
    } catch (err: any) {
      console.error('[ai-usage] idle sweep:', err?.message);
    }
  }
}

export function startAiUsageSweeper(): () => void {
  const timer = setInterval(() => { sweepIdle().catch(() => {}); }, 60 * 1000);
  timer.unref?.();
  return () => clearInterval(timer);
}
