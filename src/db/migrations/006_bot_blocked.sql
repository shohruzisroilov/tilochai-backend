-- Botni o'chirgan yoki blocklagan foydalanuvchilarni belgilash
ALTER TABLE users ADD COLUMN IF NOT EXISTS bot_blocked BOOLEAN NOT NULL DEFAULT false;
