-- Ishlatilmagan AI suhbatdosh jadvallari olib tashlanadi.
--
-- ─── Nima bo'lgan edi ───────────────────────────────────────────────────────
-- 024_ai_partner.sql `ai_conversations` va `ai_messages` jadvallarini yaratgan,
-- 028_ai_modes.sql ularga `mode` va `feedback` ustunlarini qo'shgan. Lekin bu
-- jadvallarga yozadigan yoki o'qiydigan KOD hech qachon yozilmagan: `aiService`
-- yo'q, `/ai` route yo'q, mijozda ham chaqiruv yo'q. Ya'ni ular yaratilgan
-- kunidan beri bo'sh.
--
-- 030_premium_paywall.sql AI o'rniga IELTS mock qo'yilganini e'lon qildi va
-- `ai_daily_message_limit` sozlamasini o'chirdi, lekin jadvallarga tegmadi.
-- 029_ielts_mock.sql ni yozganda ular "keyin kerak bo'lar" degan hisobda
-- qoldirilgan edi.
--
-- ─── Nega endi o'chiriladi ──────────────────────────────────────────────────
-- Bo'sh jadval zararsizday ko'rinadi, lekin narxi bor: sxemani o'qigan har bir
-- odam (va har bir migratsiya muallifi) ilovada AI suhbat bor deb o'ylaydi.
-- Aynan shu chalkashlik interfeysda "AI Voice Tutor" degan yozuv paydo
-- bo'lishiga olib kelgan — holbuki tugma IELTS mockni ochardi.
--
-- Agar kelajakda haqiqiy AI suhbatdosh qurilsa, sxemasi baribir boshqacha
-- bo'ladi (ovoz, sessiya, xarajat hisobi) — bu jadvallarni "tayyor turibdi"
-- deb ishlatib bo'lmasdi.
--
-- ─── Xavfsizlik ─────────────────────────────────────────────────────────────
-- Avval bog'liq jadval (ai_messages -> ai_conversations FK), keyin asosiysi.
-- IF EXISTS — migrate.js har deployda BARCHA fayllarni qayta bajaradi, ya'ni
-- bu fayl ikkinchi marta ishlaganda ham xato bermasligi shart.
DROP TABLE IF EXISTS ai_messages;
DROP TABLE IF EXISTS ai_conversations;

-- 024 qo'shgan hisoblagich ustunlari ham shu bilan ketadi: ular faqat AI
-- xabarlarini sanash uchun edi va hech qachon oshirilmagan.
-- (ielts_daily_count / ielts_daily_date bilan ADASHTIRMANG — ular Premium
-- foydalanuvchining kunlik mock chegarasi uchun HALI HAM ishlatiladi.)
ALTER TABLE users DROP COLUMN IF EXISTS ai_daily_count;
ALTER TABLE users DROP COLUMN IF EXISTS ai_daily_date;
