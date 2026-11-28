-- Group Speaking Rooms (Audio-only small tables, 3-6 participants)
CREATE TABLE IF NOT EXISTS group_rooms (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                   VARCHAR(12) NOT NULL UNIQUE,
  title                  VARCHAR(80) NOT NULL,
  topic_id               VARCHAR(50) NOT NULL DEFAULT 'free_talk',
  level_band             VARCHAR(16) NOT NULL DEFAULT 'all',
  max_participants       SMALLINT NOT NULL DEFAULT 5,
  women_only             BOOLEAN NOT NULL DEFAULT FALSE,
  host_id                UUID REFERENCES users(id) ON DELETE SET NULL,
  livekit_room_name      VARCHAR(80) NOT NULL,
  current_part           SMALLINT NOT NULL DEFAULT 1,
  current_topic_id       VARCHAR(64),
  current_question_index INT NOT NULL DEFAULT 0,
  status                 VARCHAR(16) NOT NULL DEFAULT 'active',
  active_started_at      TIMESTAMPTZ,
  started_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at               TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_group_rooms_status_created ON group_rooms(status, created_at);
CREATE INDEX IF NOT EXISTS idx_group_rooms_host_status ON group_rooms(host_id, status);

CREATE TABLE IF NOT EXISTS group_room_participants (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id            UUID NOT NULL REFERENCES group_rooms(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role               VARCHAR(12) NOT NULL DEFAULT 'speaker',
  status             VARCHAR(16) NOT NULL DEFAULT 'active',
  is_muted_by_host   BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  billing_started_at TIMESTAMPTZ,
  left_at            TIMESTAMPTZ,
  minutes_counted    BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_group_room_participants_room_status ON group_room_participants(room_id, status);
CREATE INDEX IF NOT EXISTS idx_group_room_participants_user_status ON group_room_participants(user_id, status);
CREATE INDEX IF NOT EXISTS idx_group_room_participants_user_left ON group_room_participants(user_id, left_at);

CREATE TABLE IF NOT EXISTS group_room_messages (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id   UUID NOT NULL REFERENCES group_rooms(id) ON DELETE CASCADE,
  sender_id UUID REFERENCES users(id) ON DELETE SET NULL,
  content   TEXT NOT NULL,
  sent_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_group_room_messages_room_sent ON group_room_messages(room_id, sent_at);

ALTER TABLE reports ADD COLUMN IF NOT EXISTS group_room_id UUID REFERENCES group_rooms(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_reported_group_room_key
  ON reports (reporter_id, reported_id, group_room_id)
  WHERE reporter_id IS NOT NULL
    AND reported_id IS NOT NULL
    AND group_room_id IS NOT NULL;
