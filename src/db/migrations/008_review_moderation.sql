-- Add is_approved column to app_reviews for moderation
ALTER TABLE app_reviews ADD COLUMN IF NOT EXISTS is_approved BOOLEAN DEFAULT false;

-- Create an index to quickly query approved reviews
CREATE INDEX IF NOT EXISTS idx_app_reviews_approved ON app_reviews(is_approved, created_at DESC);
