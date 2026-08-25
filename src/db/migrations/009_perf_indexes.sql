-- Unumdorlik uchun qo'shimcha indekslar

-- /me statistikasi: ratings ni rated_id bo'yicha qidiradi
CREATE INDEX IF NOT EXISTS idx_ratings_rated ON ratings(rated_id, session_id);

-- Tasdiqlangan reviewlar ro'yxati (GET /reviews) — is_approved + created_at
CREATE INDEX IF NOT EXISTS idx_app_reviews_approved ON app_reviews(is_approved, created_at DESC);

-- Stale-session sweeper va admin sessions ro'yxati: status + started_at
CREATE INDEX IF NOT EXISTS idx_sessions_status_started ON sessions(status, started_at);

-- /me oxirgi sessiyalar ro'yxati: tugagan sessiyalar ended_at bo'yicha
CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions(ended_at DESC) WHERE status = 'ended';
