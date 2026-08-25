-- Double-counting oldini olish uchun: HTTP /end orqali minutes hisoblangan bo'lsa belgilaymiz
ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS minutes_counted BOOLEAN NOT NULL DEFAULT false;
