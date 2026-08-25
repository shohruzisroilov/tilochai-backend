-- Admin panelidan boshqariladigan sozlamalar.
--
-- Nega env emas: env o'zgartirish uchun serverga SSH bilan kirish, .env ni
-- tahrirlash va konteynerni qayta ishga tushirish kerak. Prime time soati
-- kabi narsalarni haqiqiy faollikka qarab moslash kerak bo'ladi — buni
-- panelga chiqarish to'g'riroq.
--
-- Kalit/qiymat jadvali: kelajakdagi sozlamalar uchun migratsiya talab
-- qilmaydi. Qiymat TEXT — o'qiyotgan tomon o'zi turini biladi.

CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMP DEFAULT now()
);

-- Boshlang'ich qiymat. ON CONFLICT — migratsiya har deployda qayta ishga
-- tushadi, admin o'zgartirgan qiymat ustidan yozilmasligi kerak.
INSERT INTO app_settings (key, value) VALUES ('prime_time_hour', '20')
ON CONFLICT (key) DO NOTHING;
