import { prisma } from '../db/prisma.js';

/**
 * Yangi foydalanuvchi qayerdan kelganini aniqlaydi (reklama samarasini o'lchash uchun).
 *
 * Manba havolada `src_` bilan beriladi, masalan:
 *   https://t.me/tilochaibot?start=src_instagram       (bot /start payload, pending_referrals ga tushadi)
 *   https://t.me/tilochaibot/app?startapp=src_tgads_dec (Mini App start_param)
 * Natija: "instagram", "tgads_dec". Referal kodi bilan kelgan bo'lsa "referral", hech narsasiz
 * kelgan bo'lsa "organic", boshqa noma'lum parametr bo'lsa "other".
 *
 * Bu funksiya attributeReferral() dan OLDIN chaqirilishi kerak: u pending_referrals yozuvini
 * o'chiradi, bot orqali kelgan manba esa aynan o'sha yozuvda turadi.
 */
const SRC_PATTERN = /^src_([a-z0-9_-]{1,40})$/i;

export function parseSourceParam(raw: string | null | undefined): string | null {
  const m = SRC_PATTERN.exec((raw || '').trim());
  return m ? m[1].toLowerCase() : null;
}

export async function resolveAcquisitionSource(
  telegramId: bigint,
  startParam: string | null,
): Promise<string> {
  let candidate = (startParam || '').trim();
  if (!candidate) {
    const pending = await prisma.pendingReferral
      .findUnique({ where: { telegramId } })
      .catch(() => null);
    candidate = pending?.referralCode?.trim() || '';
  }
  if (!candidate) return 'organic';

  const src = parseSourceParam(candidate);
  if (src) return src;

  const referrer = await prisma.user
    .findUnique({ where: { referralCode: candidate }, select: { id: true } })
    .catch(() => null);
  return referrer ? 'referral' : 'other';
}
