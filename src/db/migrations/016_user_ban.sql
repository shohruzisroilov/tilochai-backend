-- Moderatsiya: foydalanuvchini butunlay ban qilish.
-- Ban qilingan foydalanuvchi auth qila olmaydi va match'ga kira olmaydi.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_users_is_banned ON users(is_banned) WHERE is_banned = true;
