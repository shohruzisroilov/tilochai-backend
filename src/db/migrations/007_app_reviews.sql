-- App reviews (foydalanuvchilar app haqida fikr qoldiradi)
CREATE TABLE IF NOT EXISTS app_reviews (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  rating      SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment     TEXT,
  created_at  TIMESTAMP DEFAULT now(),
  UNIQUE (user_id)  -- har bir foydalanuvchi faqat bitta review
);

CREATE INDEX IF NOT EXISTS idx_app_reviews_created ON app_reviews(created_at DESC);
