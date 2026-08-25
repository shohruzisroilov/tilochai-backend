-- AI suhbatining rejimi: erkin suhbat yoki IELTS Speaking imtihoni.
--
-- Rejim suhbat boshida tanlanadi va o'zgarmaydi — tizim ko'rsatmasi shunga
-- qarab quriladi. Bazada saqlanadi, chunki har xabarda uni qaytadan yuborish
-- o'rniga suhbat qatoridan o'qigan ishonchliroq (mijoz uni almashtirib
-- yubora olmaydi).
ALTER TABLE ai_conversations
  ADD COLUMN IF NOT EXISTS mode VARCHAR(16) NOT NULL DEFAULT 'chat';

-- Eskilarini aniq belgilab qo'yamiz — DEFAULT faqat yangi qatorlarga tegishli
-- degan tushunmovchilik bo'lmasin.
UPDATE ai_conversations SET mode = 'chat' WHERE mode IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_conversations_mode_check'
  ) THEN
    ALTER TABLE ai_conversations
      ADD CONSTRAINT ai_conversations_mode_check CHECK (mode IN ('chat', 'ielts'));
  END IF;
END $$;

-- IELTS yakunidagi tahlil. Suhbat tugagach bir marta yoziladi va qayta
-- ochilganda qayta hisoblanmaydi — model chaqiruvi tejaladi.
ALTER TABLE ai_conversations
  ADD COLUMN IF NOT EXISTS feedback JSONB;
