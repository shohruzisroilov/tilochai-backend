-- Partner / ustoz / shogird e'lonlari taxtasi.
--
-- Jadval ensureDbSchema() ichida ham yaratiladi (prisma.ts), chunki deploy o'sha
-- yo'ldan yuradi. Bu fayl esa migratsiyalar ketma-ketligini to'liq saqlaydi: sxemani
-- nol holatdan tiklaganda 043 gacha bo'lgan hamma narsa shu papkada turishi kerak.
--
-- status: 'pending' -> admin ko'rib chiqadi -> 'approved' yoki 'rejected'.
-- is_active: muallif e'lonni vaqtincha to'xtatib turishi uchun (o'chirmasdan).
-- Ikkalasi ham TRUE/'approved' bo'lgandagina e'lon hammaga ko'rinadi.
CREATE TABLE IF NOT EXISTS partner_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type VARCHAR(20) NOT NULL,
  title VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  target_level VARCHAR(30),
  gender_preference VARCHAR(10) DEFAULT 'any',
  contact_info VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  admin_note TEXT,
  views_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Ommaviy lentaning aynan o'zi: approved + active, yangisidan eskisiga.
CREATE INDEX IF NOT EXISTS idx_partner_listings_status_active
  ON partner_listings(status, is_active, created_at DESC);

-- "Mening e'lonlarim" va bitta foydalanuvchidagi limitni sanash uchun.
CREATE INDEX IF NOT EXISTS idx_partner_listings_user ON partner_listings(user_id);

-- Moderator navbati: sidebar'dagi kutilayotganlar soni shu yerdan o'qiladi.
CREATE INDEX IF NOT EXISTS idx_partner_listings_pending
  ON partner_listings(created_at DESC) WHERE status = 'pending';
