-- Kunlik "prime time" bildirishnomasi uchun idempotentlik qo'riqchisi.
--
-- Nega kerak: juftlashtirish uchun bir vaqtda kamida ikki kishi qidirayotgan
-- bo'lishi shart. Foydalanuvchilar kun bo'yi tarqoq qidirganda bir-birini
-- o'tkazib yuboradi. Belgilangan soatda hammani bir vaqtga chaqirsak,
-- navbatda doim bir necha kishi bo'ladi.
--
-- Scheduler har 15 daqiqada uyg'onadi, ya'ni bir soat ichida 4 marta ishga
-- tushadi. Bu ustun bir kunda bir martadan ko'p yuborilmasligini kafolatlaydi —
-- mavjud last_inactive_notified_at / last_weekly_at bilan bir xil naqsh.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_primetime_at TIMESTAMP;
