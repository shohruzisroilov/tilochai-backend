-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_id     BIGINT UNIQUE NOT NULL,
  username        VARCHAR(64),
  display_name    VARCHAR(100),
  avatar_url      TEXT,
  native_lang     VARCHAR(3) NOT NULL CHECK (native_lang IN ('uz', 'ru', 'en')),
  learning_lang   VARCHAR(3) NOT NULL CHECK (learning_lang IN ('uz', 'ru', 'en')),
  level           SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 3),
  is_online       BOOLEAN DEFAULT false,
  last_seen       TIMESTAMP,
  created_at      TIMESTAMP DEFAULT now()
);

-- Sessions table
CREATE TABLE IF NOT EXISTS sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_a_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  user_b_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'ended')),
  started_at      TIMESTAMP,
  ended_at        TIMESTAMP,
  daily_room_url  TEXT,
  daily_room_name TEXT,
  created_at      TIMESTAMP DEFAULT now()
);

-- Messages table
CREATE TABLE IF NOT EXISTS messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      UUID REFERENCES sessions(id) ON DELETE CASCADE,
  sender_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  content         TEXT NOT NULL,
  sent_at         TIMESTAMP DEFAULT now()
);

-- Ratings table
CREATE TABLE IF NOT EXISTS ratings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      UUID REFERENCES sessions(id) ON DELETE CASCADE,
  rater_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  rated_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  score           SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5),
  created_at      TIMESTAMP DEFAULT now(),
  UNIQUE (session_id, rater_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_users_telegram_id ON users(telegram_id);
CREATE INDEX IF NOT EXISTS idx_users_matching ON users(native_lang, learning_lang, level, is_online);
CREATE INDEX IF NOT EXISTS idx_sessions_user_a ON sessions(user_a_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user_b ON sessions(user_b_id);
CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, sent_at);
