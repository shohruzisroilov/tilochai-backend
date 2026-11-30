-- AI suhbatdosh olib tashlandi (egasi qarori, 2026-12-01), ma'lumotlari ham o'chiriladi
-- (egasi tasdig'i, 2026-12-01). Deploy'da `prisma db push` dan OLDIN ishga tushadi: modellar
-- schema.prisma dan olib tashlangan, ma'lumot bo'lsa db push --accept-data-loss so'rab deploy'ni
-- to'xtatardi. Takror ishga tushirish xavfsiz.
--
-- Qoladi: sessions.kind va kind = 'ai' qatorlari. Ular foydalanuvchining umumiy mashq
-- daqiqalari tarixining bir qismi; ro'yxat va reytinglar ularni `kind <> 'ai'` bilan chiqaradi.
DROP TABLE IF EXISTS ai_messages;
DROP TABLE IF EXISTS ai_conversations;
DROP TABLE IF EXISTS user_vocabulary_bank;
DROP INDEX IF EXISTS idx_sessions_ai_recent;
ALTER TABLE sessions
  DROP COLUMN IF EXISTS summary,
  DROP COLUMN IF EXISTS turn_count,
  DROP COLUMN IF EXISTS words_spoken,
  DROP COLUMN IF EXISTS avg_wpm;
-- OpenAI kaliti ham shu yerda: endi hech narsa o'qimaydi, bazada turishi faqat xavf.
DELETE FROM app_settings
 WHERE key IN ('openai_api_key', 'openai_model', 'openai_grader_model', 'openai_transcribe_model',
               'openai_tts_model', 'openai_tts_voice', 'ai_enabled', 'ai_generated_questions',
               'premium_ai_daily_minutes', 'ai_daily_message_limit', 'examiner_gender',
               'examiner_tts_voice', 'examiner_name');
