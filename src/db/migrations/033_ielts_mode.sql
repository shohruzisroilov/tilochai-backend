-- IELTS mock rejimi imtihon qatorida saqlanadi.
--
-- ─── Nima buzilgan edi ──────────────────────────────────────────────────────
-- Mijoz "Quick (3 min)" ni tanlaganda POST /ielts/tests `mode: 'quick'` ni
-- yuborardi va server BIRINCHI savolni qisqa skriptdan qaytarardi. Lekin rejim
-- hech qayerda saqlanmasdi: keyingi har bir so'rovda loadTest() skriptni
-- `buildScript(set)` — ya'ni STANDART 'full' rejimida — qaytadan qurardi.
--
-- Natijada 3 daqiqalik test ikkinchi savoldan boshlab jimgina to'liq 14
-- daqiqalik imtihonga aylanardi: Part 2 cue card, tayyorgarlik daqiqasi,
-- Part 3 muhokamasi — hammasi "3 daqiqa" deb va'da qilingan ekrandan keyin.
-- Progress ko'rsatkichi ham noto'g'ri edi (6 o'rniga ~30 qadam).
--
-- ─── Nega ustun, sozlama emas ───────────────────────────────────────────────
-- Rejim aynan SHU imtihonning xossasi: u boshlanganda tanlanadi va imtihon
-- oxirigacha o'zgarmaydi. Uni mijoz har so'rovda qayta yuborishi ham mumkin
-- emas edi — u holda odam Part 2 ga kelganda 'quick' ga o'tib, uzun nutqni
-- tashlab keta olardi.
--
-- DEFAULT 'full': bu migratsiyagacha boshlangan imtihonlarning hammasi
-- amalda to'liq skript bo'yicha ketgan, ya'ni default ularning haqiqiy
-- holatini to'g'ri aks ettiradi.
ALTER TABLE ielts_tests
  ADD COLUMN IF NOT EXISTS mode VARCHAR(8) NOT NULL DEFAULT 'full';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ielts_tests_mode_check'
  ) THEN
    ALTER TABLE ielts_tests
      ADD CONSTRAINT ielts_tests_mode_check CHECK (mode IN ('quick', 'full'));
  END IF;
END $$;
