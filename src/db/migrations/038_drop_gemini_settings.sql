-- Gemini is no longer used anywhere; the app runs entirely on OpenAI.
--
-- These rows are already ignored (they are not in SETTING_DEFAULTS and the admin
-- panel no longer writes them), but leaving a stale API key in the database serves
-- no purpose. ai_provider goes too: there is only one provider to choose from.

DELETE FROM app_settings
 WHERE key IN ('gemini_api_key', 'gemini_model', 'ai_provider', 'auto_model');
