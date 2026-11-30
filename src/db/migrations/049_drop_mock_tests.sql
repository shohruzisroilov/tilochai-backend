-- IELTS/CEFR mock testlari olib tashlandi (egasi qarori, 2026-11-30). Deploy'da `prisma db push`
-- dan oldin ishga tushadi: jadvallar schema.prisma dan olib tashlangan, ma'lumot bo'lsa db push
-- --accept-data-loss so'rab deploy'ni to'xtatardi. Takror ishga tushirish xavfsiz.
DROP TABLE IF EXISTS ielts_answers;
DROP TABLE IF EXISTS ielts_tests;
DROP TABLE IF EXISTS cefr_answers;
DROP TABLE IF EXISTS cefr_tests;
ALTER TABLE users
  DROP COLUMN IF EXISTS ielts_daily_count,
  DROP COLUMN IF EXISTS ielts_daily_date,
  DROP COLUMN IF EXISTS ielts_trial_used,
  DROP COLUMN IF EXISTS cefr_daily_count,
  DROP COLUMN IF EXISTS cefr_daily_date,
  DROP COLUMN IF EXISTS cefr_trial_used;
DELETE FROM app_settings
 WHERE key IN ('ielts_free_trial', 'ielts_premium_daily_limit', 'cefr_free_trial',
               'cefr_premium_daily_limit', 'quota_defaults_lowered_to_3');
