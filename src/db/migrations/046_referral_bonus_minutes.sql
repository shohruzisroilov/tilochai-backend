-- Referal orqali +10 daqiqa bonus berish tizimi
ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_minutes INT DEFAULT 0;
