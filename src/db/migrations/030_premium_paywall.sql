-- Speaking Club olib tashlandi va Premium haqiqiy to'siqqa aylantirildi.
--
-- Nega klub olib tashlandi: u bir vaqtda bir necha odam kirishini talab
-- qiladi, ya'ni aynan matching'dagi likvidlik muammosining kattaroq shakli.
-- Belgilangan soatda 5 kishi yig'ilmasa xona bo'sh qoladi va odam "ilova
-- ishlamaydi" degan xulosaga keladi. IELTS mock esa yolg'iz odam uchun ham
-- ishlaydi — shu sababli bo'sh navbatning javobi endi o'sha.
--
-- Nega Premium yoqildi: bepul mock har safar Gemini chaqiruvi, ya'ni pul.
-- Cheklovsiz bepul ishlatish o'sish emas, oddiy zarar. Cheklov quyidagicha:
--   bepul  — kuniga 10 daqiqa suhbat + 1 ta mock
--   premium — cheksiz suhbat + kuniga 5 ta mock (fair use)

-- ─── Klub jadvallari ────────────────────────────────────────────────────────
-- 025_speaking_club.sql yaratganlari. Avval bog'liq jadval (attendance),
-- keyin asosiysi. IF EXISTS — migratsiya har deployda qayta ishlaydi.
DROP TABLE IF EXISTS club_attendance;
DROP TABLE IF EXISTS club_sessions;

DELETE FROM app_settings WHERE key IN ('club_hours', 'club_duration_min');

-- Ishlatilmaydigan eski AI suhbatdosh sozlamasi ham shu yerda ketadi:
-- u IELTS mock bilan almashtirilgan.
DELETE FROM app_settings WHERE key = 'ai_daily_message_limit';

-- ─── Bepul limitlar ─────────────────────────────────────────────────────────
-- Kuniga bepul suhbat daqiqasi. Ilgari 0 (cheksiz) edi.
--
-- Nega 10: bitta to'liq mashq seansi 5-10 daqiqa. Ya'ni bepul foydalanuvchi
-- har kuni bitta haqiqiy suhbat qila oladi — mahsulotning qiymatini his
-- qilish uchun yetarli, lekin serverni bepul minib yurish uchun emas.
--
-- UPDATE, INSERT emas: qator 023-migratsiyada allaqachon yaratilgan.
INSERT INTO app_settings (key, value) VALUES ('daily_free_minutes', '10')
ON CONFLICT (key) DO UPDATE SET value = '10', updated_at = now();

-- Kuniga bepul mock. Ilgari 2 edi.
INSERT INTO app_settings (key, value) VALUES ('ielts_daily_limit', '1')
ON CONFLICT (key) DO UPDATE SET value = '1', updated_at = now();

-- Premium uchun kunlik mock chegarasi.
--
-- Nega "cheksiz" emas: bitta mock ~$0.045 turadi. Kuniga 20 ta topshirilsa
-- oyiga $27 — bu obuna narxidan bir necha barobar ko'p. Chegara reklama
-- qilinmaydigan "fair use" bo'lib, faqat suiiste'molni to'xtatadi: haqiqiy
-- tayyorgarlik ko'rayotgan odam kuniga 5 tadan ortiq mock topshirmaydi.
INSERT INTO app_settings (key, value) VALUES ('ielts_premium_daily_limit', '5')
ON CONFLICT (key) DO NOTHING;
