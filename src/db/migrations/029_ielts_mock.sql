-- IELTS Speaking mock — to'liq imtihon simulyatsiyasi.
--
-- Nega alohida jadvallar, ai_conversations emas: eski jadval erkin suhbat
-- uchun qurilgan — unda "xabar" bor, "qadam" yo'q. Mock esa qat'iy skript
-- bo'yicha yuradi va har javob aniq bir savolga tegishli. Ikkalasini bitta
-- sxemaga tiqish savol-javob bog'lanishini yo'qotardi, baholash esa aynan shu
-- bog'lanishga tayanadi.
--
-- Eski ai_* jadvallari o'sha paytda tegilmagan edi. Ular 034_drop_ai_tables.sql
-- da o'chiriladi: bo'sh turgan jadval sxemani o'qigan odamni ilovada AI suhbat
-- bor deb o'ylashga majbur qilardi.

CREATE TABLE IF NOT EXISTS ielts_tests (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- ieltsBank.js dagi to'plam id'si. Skript shu id'dan qayta quriladi —
  -- savollarni bazaga nusxalash shart emas va bank yangilansa eski
  -- imtihonlar ham to'g'ri o'qiladi.
  set_id       TEXT NOT NULL,
  status       VARCHAR(16) NOT NULL DEFAULT 'active'
               CHECK (status IN ('active', 'finished', 'abandoned')),
  -- Keyingi kutilayotgan qadam indeksi. Server shu qiymatni tekshiradi:
  -- mijoz qadamni o'tkazib yuborolmaydi va Part 2 ni tashlab keta olmaydi.
  step         INT NOT NULL DEFAULT 0,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  -- Yakuniy baho. Bir marta hisoblanadi va shu yerda qoladi — ekran qayta
  -- ochilganda model qayta chaqirilmaydi.
  feedback     JSONB
);

CREATE INDEX IF NOT EXISTS idx_ielts_tests_user ON ielts_tests(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS ielts_answers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id     UUID NOT NULL REFERENCES ielts_tests(id) ON DELETE CASCADE,
  step        INT NOT NULL,
  part        SMALLINT NOT NULL,
  -- Savol matni javob bilan birga saqlanadi. Bank o'zgarsa ham baholash
  -- nomzod HAQIQATAN eshitgan savolni ko'radi.
  question    TEXT NOT NULL,
  -- Ovoz yozuvi. Talaffuzni baholash uchun shart: transkriptdan talaffuzga
  -- baho qo'yib bo'lmaydi, u esa IELTS'ning to'rt mezonidan biri.
  --
  -- Baholash tugagach o'chiriladi (routes/ielts.js) — bu shaxsiy ovoz yozuvi
  -- va uni kerak bo'lganidan uzoqroq saqlashning sababi yo'q.
  audio       BYTEA,
  audio_mime  TEXT,
  duration_ms INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Tarmoq uzilib qayta yuborilsa ikkinchi qator paydo bo'lmasin.
  UNIQUE (test_id, step)
);

CREATE INDEX IF NOT EXISTS idx_ielts_answers_test ON ielts_answers(test_id, step);

-- Kunlik mock hisoblagichi — xarajat tormozi.
--
-- Bitta to'liq mock ~10 daqiqa ovozni modelga yuboradi. Cheklovsiz qoldirilsa
-- bitta foydalanuvchi (yoki nosoz skript) kunlik hisobni bo'shatib qo'yishi
-- mumkin. Limit app_settings'da — panelidan o'zgartiriladi.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_daily_count INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_daily_date  DATE;

-- Kuniga nechta mock topshirsa bo'ladi. 0 = mock butunlay o'chiq.
INSERT INTO app_settings (key, value) VALUES ('ielts_daily_limit', '2')
ON CONFLICT (key) DO NOTHING;
