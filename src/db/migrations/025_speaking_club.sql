-- Speaking Club — belgilangan vaqtda ochiladigan guruh xonasi.
--
-- Nega guruh: 1:1 juftlashish uchun aynan ikki kishi bir lahzada navbatda
-- turishi shart. Guruh xonasi uchun bunday shart yo'q — kim kelsa, o'sha
-- xonaga qo'shiladi. 5 kishi online bo'lganda tasodifiy 1:1 ehtimol ikki juft
-- chiqaradi; guruh xonasi esa hamma qo'shiladigan bitta jonli xona beradi.
-- Kichik bazada bu likvidlik jihatidan bir necha barobar samarali.
--
-- Nega jadval bo'yicha: tarqoq talab hech qachon to'planmaydi. "Xohlagan
-- vaqtda kir" o'rniga aniq soat — bu kalendarga tushadigan odat va
-- O'zbekistonda "speaking club" formati allaqachon tanish.
--
-- Nega bo'lajak sessiyalar oldindan yaratilmaydi: jadval app_settings'dagi
-- soatlardan hisoblanadi, qator esa birinchi odam kirganda yaratiladi. Shunda
-- hech qachon bo'sh sessiyalar to'planmaydi va soatni o'zgartirish darhol
-- kuchga kiradi.

CREATE TABLE IF NOT EXISTS club_sessions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Slot identifikatori: bitta boshlanish vaqti = bitta xona.
  -- UNIQUE — ikki odam bir vaqtda kirsa ham ikkinchi xona yaratilmaydi.
  starts_at  TIMESTAMPTZ NOT NULL UNIQUE,
  ends_at    TIMESTAMPTZ NOT NULL,
  room_name  TEXT NOT NULL,
  topic      TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS club_attendance (
  club_session_id UUID REFERENCES club_sessions(id) ON DELETE CASCADE,
  user_id         UUID REFERENCES users(id) ON DELETE CASCADE,
  joined_at       TIMESTAMPTZ DEFAULT now(),
  left_at         TIMESTAMPTZ,
  PRIMARY KEY (club_session_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_club_starts ON club_sessions(starts_at DESC);
CREATE INDEX IF NOT EXISTS idx_club_att_user ON club_attendance(user_id, joined_at DESC);

-- Klub soatlari — Toshkent vaqti, vergul bilan ajratilgan.
-- Ikkita slot: kechki 20:00 va 21:00. Panelidan o'zgartiriladi.
INSERT INTO app_settings (key, value) VALUES ('club_hours', '20,21')
ON CONFLICT (key) DO NOTHING;

-- Bitta klub sessiyasi necha daqiqa ochiq turadi.
INSERT INTO app_settings (key, value) VALUES ('club_duration_min', '45')
ON CONFLICT (key) DO NOTHING;
