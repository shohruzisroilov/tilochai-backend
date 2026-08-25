-- Onboardingni tugatganligini aniqlash uchun ustun qo'shish
ALTER TABLE users ADD COLUMN IF NOT EXISTS has_onboarded BOOLEAN NOT NULL DEFAULT false;

-- Mavjud foydalanuvchilar qayta onboarding ko'rmasligi uchun ularga true qiymat o'rnatamiz
UPDATE users SET has_onboarded = true;
