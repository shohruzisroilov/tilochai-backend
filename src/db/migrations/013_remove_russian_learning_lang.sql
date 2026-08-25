-- The app is now English-only: there is no language picker in Onboarding or
-- Settings, and new users are created with learning_lang = 'en'. But users who
-- registered under older versions still carry learning_lang = 'ru' (or 'uz').
-- Because matching requires both partners to share the same learning_lang
-- (see matchService.js / socketService.js), those users could never be paired
-- with the English-learning majority — they sat in the queue forever, and the
-- app exposes no way for them to fix it themselves. Normalise every learner to
-- 'en' so the whole pool can match.
--
-- Idempotent: once moved to 'en', rows no longer match the filter.
-- native_lang is intentionally left untouched — a user's mother tongue can
-- still legitimately be non-English; only the language they are *learning* changes.
UPDATE users
SET learning_lang = 'en'
WHERE learning_lang <> 'en';
