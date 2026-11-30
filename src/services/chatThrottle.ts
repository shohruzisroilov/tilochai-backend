/**
 * Suhbat ichidagi matnli chat uchun oddiy sirpanuvchi oyna cheklovi.
 *
 * `send_message` har chaqiruvda `messages` jadvaliga qator yozadi. HTTP so'rovlaridan farqli
 * o'laroq socket hodisalari express-rate-limit'dan o'tmaydi, shuning uchun bitta mijoz
 * soniyasiga yuzlab 4000 belgili xabar yuborib bazani to'ldirishi va sherigini spam qilishi
 * mumkin edi. Oddiy odam 10 soniyada 15 tadan ko'p xabar yozmaydi.
 */
export const CHAT_WINDOW_MS = 10_000;
export const CHAT_MAX_IN_WINDOW = 15;

/**
 * `times` — shu socket'ning oxirgi xabar vaqtlari (joyida o'zgartiriladi).
 * Ruxsat bo'lsa vaqtni qo'shib `true` qaytaradi, aks holda `false` (xabar tashlab yuboriladi).
 */
export function allowChatMessage(times: number[], now: number = Date.now()): boolean {
  while (times.length && now - times[0] >= CHAT_WINDOW_MS) times.shift();
  if (times.length >= CHAT_MAX_IN_WINDOW) return false;
  times.push(now);
  return true;
}
