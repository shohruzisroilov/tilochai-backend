CREATE TABLE IF NOT EXISTS user_vocabulary_bank (
  id SERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL,
  word VARCHAR(255) NOT NULL,
  meaning TEXT,
  example TEXT,
  category VARCHAR(50) DEFAULT 'vocab',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_vocab_bank_user ON user_vocabulary_bank(user_id);
