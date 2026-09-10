-- 045_ai_conversations.sql
--
-- Saved AI partner conversations.
--
-- Until now a conversation with the AI partner lived only in the browser tab it
-- happened in: closing the mini app threw the whole thing away, and all that survived
-- was the two-sentence recap written into sessions.summary. That made the partner feel
-- like a stranger every time and gave a learner no way to read back what they had
-- practised. These two tables hold the threads themselves, the way a chat app does.
--
-- Note that nothing executes this directory — ensureDbSchema() in src/db/prisma.ts is
-- what actually runs on boot, and the same DDL lives there. This file is the record of
-- what changed and when.

CREATE TABLE IF NOT EXISTS ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Written from the first thing the user says, so the history list reads as a list of
  -- subjects rather than a column of timestamps.
  title VARCHAR(120),
  -- The topic picked at the start, if any. Carried into the system prompt on every turn
  -- of this thread rather than only the first.
  topic VARCHAR(120),
  -- Ordering key for the list. Distinct from created_at: a thread returned to last week
  -- belongs at the top, not where it was started.
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  -- 'user' or 'assistant'. No 'system' row: the prompt is rebuilt per turn from the
  -- user's current level and memory, so storing the one used at the time would go stale.
  role VARCHAR(10) NOT NULL,
  content TEXT NOT NULL,
  -- True when this turn was spoken rather than typed, so the transcript can show which
  -- was which and the end screen can count speaking practice separately.
  is_voice BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The two reads this feature makes: the sidebar list, and one thread in order.
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user ON ai_conversations (user_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages (conversation_id, created_at);
