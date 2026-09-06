-- Index coverage moved into prisma/schema.prisma.
--
-- Why this file creates nothing:
--
-- The deploy runs `prisma db push`, which reconciles the database to schema.prisma and
-- DROPS any index that file does not describe. Every index in 009_perf_indexes.sql was
-- therefore deleted on the first push after it ran, and nothing ever recreated them —
-- 009 is not executed by any runner, and ensureDbSchema() does not repeat it.
--
-- The equivalents now live as `@@index` in schema.prisma, so `db push` creates them and
-- keeps them. This file is the record of that move.
--
--   idx_ratings_rated            -> Rating       @@index([ratedId, createdAt])
--   idx_app_reviews_approved     -> AppReview    @@index([isApproved, createdAt])
--   idx_sessions_status_started  -> Session      @@index([status, startedAt])
--   idx_sessions_ended           -> Session      @@index([userAId, endedAt]) +
--                                                @@index([userBId, endedAt])
--
-- Newly added at the same time, because Postgres does not index foreign keys on its
-- own and these columns are filtered on every read:
--
--   Session.user_a_id / user_b_id, Message.session_id, Block.blocked_id,
--   Payment.user_id, Referral.referrer_id, IeltsTest.user_id, CefrTest.user_id,
--   UserVocabularyBank.user_id
--
-- The stale index names from 009 are dropped here so a long-lived database does not
-- carry duplicates of what the schema now owns. IF EXISTS: a fresh database never had
-- them, and a pushed one has already lost them.
DROP INDEX IF EXISTS idx_ratings_rated;
DROP INDEX IF EXISTS idx_app_reviews_approved;
DROP INDEX IF EXISTS idx_sessions_status_started;
DROP INDEX IF EXISTS idx_sessions_ended;
