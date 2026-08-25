-- Bepul mock: "kuniga bitta" o'rniga "umrida bitta".
--
-- ─── Nega o'zgartirildi ─────────────────────────────────────────────────────
-- Kuniga 1 ta mock bepul foydalanuvchini QAYTALANUVCHI xarajatga aylantiradi:
-- 30 × $0.045 = oyiga $1.35, umrbod, bir tiyin to'lamay. Premium
-- foydalanuvchining sof marjasi esa oyiga ~$0.27 (premiumPlans.js dagi
-- hisobga qarang). Ya'ni bitta faol bepul foydalanuvchi besh nafar to'lovchi
-- mijozning marjasini yeb qo'yadi — mahsulot qanchalik ko'p odam jalb qilsa,
-- shuncha ko'p zarar ko'radi.
--
-- Umrbod bitta urinishda esa bu xarajat bir martalik: $0.045 — bu xarajat
-- emas, reklama byudjeti. Odam mahsulotni to'liq sinab ko'radi (to'liq
-- imtihon, haqiqiy band ball), keyin qaror qiladi. Konversiya 5% bo'lsa ham
-- bitta mijoz $0.90 ga tushadi, bu esa 1 oylik obuna narxidan arzon.
--
-- ─── Nega hisoblagich, bayroq emas ──────────────────────────────────────────
-- INT, BOOLEAN emas: `ielts_free_trial` sozlamasi kelajakda 2-3 ga
-- ko'tarilishi mumkin (masalan bitta mock ishontirmayapti degan xulosa
-- chiqsa). Bayroq bo'lsa buni qilish uchun yana migratsiya kerak bo'lardi.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_trial_used INT NOT NULL DEFAULT 0;

-- ─── Eski foydalanuvchilar ──────────────────────────────────────────────────
-- Allaqachon baholangan mock topshirganlar urinishini sarflagan hisoblanadi.
--
-- Nega hammaga yangi urinish berilmadi: ular mahsulotni ko'rgan va band
-- ballini olgan — trial o'z ishini bajargan. Hammaga qayta berish har bir
-- eski foydalanuvchi uchun yana $0.045 degani, evaziga esa hech narsa yo'q.
--
-- 'finished' — baho HAQIQATAN qo'yilgan holat. 'abandoned' hisobga olinmaydi:
-- yarim yo'lda tashlab ketgan odam natijani ko'rmagan, ya'ni sinab ko'rmagan.
UPDATE users u
SET ielts_trial_used = 1
WHERE EXISTS (
  SELECT 1 FROM ielts_tests t
  WHERE t.user_id = u.id AND t.status = 'finished'
);

-- ─── Sozlama ────────────────────────────────────────────────────────────────
-- Bepul foydalanuvchi UMRIDA nechta mock topshira oladi. 0 = mock butunlay
-- o'chiq (Premium ham ochmaydi) — bu kalitni o'chirmasdan mockni to'xtatish
-- uchun yagona tugma, 029-migratsiyadagi bilan bir xil ma'no.
INSERT INTO app_settings (key, value) VALUES ('ielts_free_trial', '1')
ON CONFLICT (key) DO NOTHING;

-- Eski kunlik sozlama endi ishlatilmaydi. O'chiriladi, aks holda panelda
-- ikkita o'xshash maydon qoladi va qaysi biri ishlayotgani noma'lum bo'ladi.
DELETE FROM app_settings WHERE key = 'ielts_daily_limit';

-- ielts_daily_count / ielts_daily_date ustunlari QOLDIRILADI: ular Premium
-- foydalanuvchining kunlik chegarasi uchun hali ham ishlatiladi.
