-- AI provayderi Claude'dan Gemini'ga o'tkazildi.
--
-- Eski kalitlar bazadan olib tashlanadi: ular endi hech qayerda o'qilmaydi va
-- app_settings'da qolib ketsa admin panelida chalkashlik yaratardi. Kalitning
-- o'zi ham bazada turaverishi kerak emas.
--
-- Idempotent: qatorlar bo'lmasa ham xato bermaydi.
DELETE FROM app_settings WHERE key IN ('anthropic_api_key', 'anthropic_model');
