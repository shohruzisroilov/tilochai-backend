-- Bepul sinov: umriga 1 ta mock o'rniga 3 ta.
--
-- ─── Nega ko'tarildi ────────────────────────────────────────────────────────
-- Bitta mock odamga mahsulotni KO'RSATADI, lekin foyda BERMAYDI: u bitta band
-- ball oladi va taqqoslaydigan hech narsasi qolmaydi. Uchta urinishda esa
-- birinchi ball — boshlang'ich nuqta, uchinchisi — o'sish (yoki o'smaganini
-- ko'rish). Aynan shu farq odamni "qiziq ekan" dan "menga kerak" ga o'tkazadi,
-- ya'ni obunani sotadigan narsa — ikkinchi va uchinchi urinish.
--
-- ─── Nimaga tushadi ─────────────────────────────────────────────────────────
-- Bitta mock ≈ $0.045, ya'ni bepul foydalanuvchi endi umriga $0.135 turadi.
-- Bu hali ham BIR MARTALIK xarajat (kunlik emas), lekin mijoz jalb qilish
-- narxi uch barobar oshadi:
--
--   konversiya 5%  -> bitta to'lovchi mijoz $2.70 ga tushadi
--   konversiya 10% -> $1.35
--   konversiya 15% -> $0.90
--
-- 1 oylik obunaning sof daromadi $1.30 (premiumPlans.js). Ya'ni birinchi
-- oyning o'zidayoq qoplanishi uchun konversiya ~10% dan yuqori bo'lishi kerak;
-- 1 ta urinishda bu chegara ~3.5% edi. Bu qimor emas, garov: uchta urinish
-- konversiyani uch barobar oshirmasa, xarajat qoplanmaydi.
--
-- SHUNING UCHUN buni kuzatish shart. Admin panelda "Topshirilgan / 30 kunda"
-- va to'lovlar soni yonma-yon turadi. Agar bir necha oydan keyin to'lovlar
-- soni mockdan sezilarli ortda qolsa, sozlamani qaytarib 1 ga tushirish
-- kerak — kod o'zgarishi shart emas, bitta maydon.
--
-- ─── Nega bunchalik ehtiyotkorlik ───────────────────────────────────────────
-- migrate.js har ishga tushishda BARCHA fayllarni qaytadan bajaradi, ya'ni bu
-- fayl har deployda ishlaydi. Oddiy UPDATE bo'lsa: admin qiymatni 1 ga
-- (yoki 0 ga) tushiradi, keyingi deploy uni jimgina 3 ga qaytaradi va hech
-- kim buni sezmaydi. Shu sababli ikki qavat himoya:
--
--   1) marker kaliti — bu blok umrida FAQAT BIR MARTA ishlaydi. Marker
--      qo'yilmagan bo'lsa (ya'ni birinchi ishga tushish) INSERT qator
--      qaytaradi, keyingi safar ON CONFLICT tufayli hech nima qaytmaydi va
--      UPDATE ham bajarilmaydi.
--   2) value = '1' — faqat ESKI STANDART qiymat ko'tariladi. Admin allaqachon
--      boshqa raqam qo'ygan bo'lsa (ayniqsa 0 — mock butunlay o'chiq,
--      xarajat kesilgan) migratsiya unga tegmaydi.
WITH once AS (
  INSERT INTO app_settings (key, value) VALUES ('_migr_032_free_trial_three', 'done')
  ON CONFLICT (key) DO NOTHING
  RETURNING key
)
UPDATE app_settings SET value = '3', updated_at = now()
WHERE key = 'ielts_free_trial'
  AND value = '1'
  AND EXISTS (SELECT 1 FROM once);

-- Sozlama umuman yo'q bo'lsa (031 dan oldingi baza tiklangan holat) yaratamiz.
INSERT INTO app_settings (key, value) VALUES ('ielts_free_trial', '3')
ON CONFLICT (key) DO NOTHING;

-- users.ielts_trial_used TEGILMAYDI. Bu hisoblagich, bayroq emas: chegara
-- 3 ga ko'tarilishi bilan 1 marta ishlatgan eski foydalanuvchida avtomatik
-- yana 2 ta urinish paydo bo'ladi. Hech narsani nolga tushirish kerak emas —
-- va tushirilmasligi ham kerak, aks holda 3 ta ishlatganlar 6 ta olardi.
