-- Foydalanuvchi jinsi — jins bo'yicha xavfsizlik filtri uchun (ixtiyoriy, NULL = belgilanmagan).
-- Filtr BEPUL va assimetrik: faqat ayol foydalanuvchilar "faqat ayollar bilan" tanlab qidira oladi.
-- Erkaklar jins bo'yicha filtrlay olmaydi. Jinsi belgilanmagan ayol bu filtrdan foydalana olmaydi.
ALTER TABLE users ADD COLUMN IF NOT EXISTS gender VARCHAR(6) CHECK (gender IN ('male', 'female'));
