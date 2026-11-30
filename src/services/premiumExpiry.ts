import { prisma } from '../db/prisma.js';

/**
 * Premium muddati tugaganda `is_premium` belgisini o'chiradi.
 *
 * Nega kerak: `premium_until` faqat kirishda (`sanitizeUser`) tekshirilardi. Kunlik limit
 * (socketService), AI limiti (aiPartnerRoutes), juftlashtirishdagi ustuvorlik (matchingService),
 * /me dagi `isUnlimited` va reyting nishonlari esa faqat `is_premium` ga qaraydi. Bu belgini hech
 * narsa o'chirmagani uchun bir oylik Premium amalda abadiy ishlab qolardi.
 *
 * Har bir o'qish joyiga sana tekshiruvini qo'shish o'rniga bitta manbani to'g'rilaymiz: belgining
 * o'zi muddat bilan mos tursin. `premium_until` NULL bo'lgan qatorlar (muddatsiz berilgan
 * Premium) tegilmaydi.
 */
export async function expireLapsedPremium(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE users
       SET is_premium = false
     WHERE is_premium = true
       AND premium_until IS NOT NULL
       AND premium_until <= now()
  `;
}

/** 10 daqiqa: muddat tugagach Premium ko'pi bilan shuncha vaqt ortiqcha ishlaydi. */
const INTERVAL_MS = 10 * 60 * 1000;

export function startPremiumExpiryScheduler(): () => void {
  const run = () => {
    expireLapsedPremium()
      .then((n) => {
        if (n > 0) console.log(`[premium] ${n} ta foydalanuvchining Premium muddati tugadi`);
      })
      .catch((err) => console.error('[premium] muddatni tekshirib bo\'lmadi:', err));
  };
  run(); // server ishga tushganda darhol: to'xtab turgan paytda tugaganlarni ham yopadi
  const timer = setInterval(run, INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
