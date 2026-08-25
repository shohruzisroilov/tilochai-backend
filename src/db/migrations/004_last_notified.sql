-- Partner qidirilayotganda offline userlarga notification yuborish uchun
-- Spam oldini olish: oxirgi notification vaqtini saqlaymiz
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS last_notified_at TIMESTAMPTZ DEFAULT NULL;
