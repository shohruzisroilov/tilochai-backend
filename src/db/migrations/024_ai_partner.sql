-- ⚠️  BEKOR QILINGAN — bu fayldagi hamma narsa 034_drop_ai_tables.sql da
--     o'chiriladi. Bu yerda tasvirlangan AI suhbatdosh HECH QACHON
--     qurilmagan: jadvallar yaratilgan, lekin ularga yozadigan kod yozilmagan.
--     Bo'sh navbatning javobi — IELTS mock (029_ielts_mock.sql).
--
--     Fayl o'chirilmaydi, chunki migrate.js ro'yxati tarixni ham bildiradi;
--     o'rniga keyingi migratsiya uni bekor qiladi (025 → 030 bilan bir xil
--     naqsh).
--
-- AI suhbatdosh — navbat bo'sh bo'lgandagi zaxira sherik.
--
-- Nega kerak: matching uchun bir vaqtda ikki kishi kerak. 16 ta yarim-faol
-- foydalanuvchi kun bo'yi tarqoq kirsa, ikkisi bir lahzada uchrashish ehtimoli
-- deyarli nol. Natijada odam kiradi, bo'sh navbatni ko'radi va ketadi — bu
-- mahsulotning asosiy uzilishi.
--
-- AI sherik shu uzilishni yopadi: yolg'iz kelgan odam ham darhol gapira
-- boshlaydi. Bu jonli suhbatning o'rnini bosmaydi, lekin "hech kim yo'q"
-- holatini "hozir mashq qil" holatiga aylantiradi.
--
-- Nega sessions jadvaliga qo'shilmadi: AI suhbatlari jonli suhbatlar
-- statistikasini buzmasligi kerak. "Jami suhbatlar" ko'rsatkichi haqiqiy
-- odamlar orasidagi suhbatni bildirishi kerak — likvidlik o'sayotganini
-- aynan shu son ko'rsatadi. Ikkisi aralashsa, o'sish yolg'on ko'rinadi.

CREATE TABLE IF NOT EXISTS ai_conversations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id) ON DELETE CASCADE,
  -- Suhbat mavzusi (speakingTopics.js dagi id) — kontekst uchun saqlanadi.
  topic       TEXT,
  started_at  TIMESTAMPTZ DEFAULT now(),
  ended_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID REFERENCES ai_conversations(id) ON DELETE CASCADE,
  -- Provayderdan mustaqil ichki qiymatlar. Gemini 'model' deydi, boshqasi
  -- 'assistant' — o'girish aiService'da bo'ladi, baza sxemasi tegilmaydi.
  role            VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  -- Model taklif qilgan tuzatish (bo'lsa). Javobdan alohida saqlanadi:
  -- UI uni boshqa uslubda ko'rsatadi va u suhbat oqimiga aralashmaydi.
  correction      TEXT,
  created_at      TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_conv_user ON ai_conversations(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_msg_conv  ON ai_messages(conversation_id, created_at);

-- Kunlik xabar hisoblagichi — xarajat tormozi.
--
-- Har bir AI javobi pul turadi. Daromad nolga teng bo'lgan bosqichda bitta
-- foydalanuvchi (yoki nosoz skript) hisobni bir kechada bo'shatib qo'yishi
-- mumkin. Limit app_settings'da, ya'ni panelidan o'zgartiriladi.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_daily_count INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_daily_date  DATE;

-- Kuniga bitta foydalanuvchi yubora oladigan maksimal AI xabari. 0 = AI o'chiq.
INSERT INTO app_settings (key, value) VALUES ('ai_daily_message_limit', '40')
ON CONFLICT (key) DO NOTHING;
