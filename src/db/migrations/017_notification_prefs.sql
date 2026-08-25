-- Bildirishnoma sozlamalari (foydalanuvchi o'chirib qo'yishi mumkin)
--  match_pings_enabled  — "kimdir sizni qidirmoqda" pinglari
--  reminders_enabled    — streak/inactivity/weekly eslatmalari
ALTER TABLE users ADD COLUMN IF NOT EXISTS match_pings_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS reminders_enabled   BOOLEAN NOT NULL DEFAULT true;
