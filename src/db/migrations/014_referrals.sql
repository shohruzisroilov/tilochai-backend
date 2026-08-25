-- Invite / referral tizimi
-- Har bir taklif qilingan do'st uchun taklif qiluvchiga +1 kun limitsiz (premium) beriladi.

-- Foydalanuvchiga referral ustunlari
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code  VARCHAR(16) UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by    UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_count INT DEFAULT 0;

-- Mavjud foydalanuvchilarga referral_code generatsiya qilamiz (10 belgili hex)
UPDATE users
SET referral_code = substr(md5(random()::text || id::text || clock_timestamp()::text), 1, 10)
WHERE referral_code IS NULL;

-- Yangi foydalanuvchilar uchun ham default (app o'zi ham beradi, bu zaxira sifatida)
ALTER TABLE users
  ALTER COLUMN referral_code
  SET DEFAULT substr(md5(random()::text || clock_timestamp()::text), 1, 10);

-- Tasdiqlangan takliflar — har bir referred_id faqat bir marta hisoblanadi
CREATE TABLE IF NOT EXISTS referrals (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMP DEFAULT now(),
  UNIQUE (referred_id)
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id);

-- Kutilayotgan takliflar — foydalanuvchi botni "?start=<code>" orqali ochsa,
-- lekin Mini App'ga hali kirmagan bo'lsa, kodni shu yerda saqlaymiz.
-- Birinchi auth'da bu kod ishlatiladi va o'chiriladi.
CREATE TABLE IF NOT EXISTS pending_referrals (
  telegram_id   BIGINT PRIMARY KEY,
  referral_code VARCHAR(16) NOT NULL,
  created_at    TIMESTAMP DEFAULT now()
);
