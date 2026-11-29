import { PrismaClient } from '@prisma/client';
import { clearSettingsCache } from '../services/settingsService.js';

export const prisma = new PrismaClient();

/**
 * Lets `res.json()` serialise the BigInt columns (telegram_id) instead of throwing.
 *
 * Telegram account ids are well inside Number.MAX_SAFE_INTEGER — the largest are around
 * 2^40 — so the narrowing is lossless for the values this actually sees.
 */
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

/**
 * Splits a SQL script into the individual statements it is made of.
 *
 * `$executeRawUnsafe` sends its string as a prepared statement, and Postgres refuses
 * more than one command in one of those. So a script passed in whole failed on arrival
 * with "cannot insert multiple commands into a prepared statement" — and because the
 * caller only logged a warning, every statement in it was skipped, silently, on every
 * boot. Splitting here keeps the migration readable as one script while sending it the
 * way the driver actually accepts.
 *
 * Quoting and comments are tracked because a semicolon inside either does not end a
 * statement.
 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;

  const push = () => {
    const trimmed = current.trim();
    if (trimmed) out.push(trimmed);
    current = '';
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Comments are dropped rather than carried: the statement is sent on its own and
    // the explanation belongs in this file, not in the wire traffic.
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }

    if (ch === "'" || ch === '"') {
      current += ch;
      i += 1;
      while (i < sql.length) {
        current += sql[i];
        if (sql[i] === ch) {
          // A doubled quote inside a literal is an escaped quote, not its end.
          if (sql[i + 1] === ch) {
            current += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Dollar quoting, so a function body full of semicolons survives intact.
    if (ch === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        const end = close === -1 ? sql.length : close + tag[0].length;
        current += sql.slice(i, end);
        i = end;
        continue;
      }
    }

    if (ch === ';') {
      push();
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  push();
  return out;
}

/**
 * Runs a migration script one statement at a time.
 *
 * A statement that fails is reported and the rest still run: an ALTER for a table this
 * deployment does not have yet must not cost it every migration that follows.
 */
async function runScript(label: string, sql: string): Promise<void> {
  for (const statement of splitSqlStatements(sql)) {
    try {
      await prisma.$executeRawUnsafe(statement);
    } catch (err: any) {
      console.error(
        `[DB] ${label}: statement failed — ${err?.message}\n      ${statement.replace(/\s+/g, ' ').slice(0, 140)}`
      );
    }
  }
}

export async function ensureDbSchema(): Promise<void> {
  try {
    await runScript('core schema', `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_daily_count INT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS bio VARCHAR(80);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_daily_date DATE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_trial_used INT DEFAULT 0;

      ALTER TABLE users ADD COLUMN IF NOT EXISTS cefr_daily_count INT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS cefr_daily_date DATE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS cefr_trial_used INT DEFAULT 0;

      UPDATE users SET cefr_trial_used = 0 WHERE cefr_trial_used IS NULL;
      UPDATE users SET cefr_daily_count = 0 WHERE cefr_daily_count IS NULL;
      UPDATE users SET ielts_trial_used = 0 WHERE ielts_trial_used IS NULL;
      UPDATE users SET ielts_daily_count = 0 WHERE ielts_daily_count IS NULL;

      INSERT INTO app_settings (key, value, updated_at)
      VALUES 
        ('ielts_free_trial', '3', NOW()),
        ('ielts_premium_daily_limit', '3', NOW()),
        ('cefr_free_trial', '3', NOW()),
        ('cefr_premium_daily_limit', '3', NOW())
      ON CONFLICT (key) DO NOTHING;

      -- The four quota keys above shipped as 5 before the limit was lowered to 3, and
      -- the insert only seeds a fresh database, so one created back then still serves
      -- 5. Correct the stale value once. The marker row keeps this from running again,
      -- so a limit an admin sets from the panel later is never stomped on the next boot.
      UPDATE app_settings SET value = '3', updated_at = NOW()
       WHERE key IN ('ielts_free_trial', 'ielts_premium_daily_limit',
                     'cefr_free_trial', 'cefr_premium_daily_limit')
         AND value = '5'
         AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'quota_defaults_lowered_to_3');

      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('quota_defaults_lowered_to_3', '1', NOW())
      ON CONFLICT (key) DO NOTHING;

      ALTER TABLE ielts_answers ADD COLUMN IF NOT EXISTS transcript JSONB;
      ALTER TABLE ielts_tests ADD COLUMN IF NOT EXISTS adaptive JSONB;

      CREATE TABLE IF NOT EXISTS cefr_tests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        set_id VARCHAR NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'active',
        step INT NOT NULL DEFAULT 0,
        mode VARCHAR(8) NOT NULL DEFAULT 'full',
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ,
        feedback JSONB
      );

      CREATE TABLE IF NOT EXISTS cefr_answers (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        test_id UUID NOT NULL REFERENCES cefr_tests(id) ON DELETE CASCADE,
        step INT NOT NULL,
        part VARCHAR(16) NOT NULL,
        question TEXT NOT NULL,
        audio BYTEA,
        audio_mime VARCHAR,
        duration_ms INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT cefr_answers_test_id_step_key UNIQUE (test_id, step)
      );

      -- Added after the table shipped, so it needs its own statement for a database
      -- that already has the table.
      ALTER TABLE cefr_answers ADD COLUMN IF NOT EXISTS transcript JSONB;

      CREATE TABLE IF NOT EXISTS user_vocabulary_bank (
        id SERIAL PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        word VARCHAR(255) NOT NULL,
        meaning TEXT,
        example TEXT,
        category VARCHAR(50) DEFAULT 'vocab',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- See migrations/043_partner_listings.sql
      CREATE TABLE IF NOT EXISTS partner_listings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type VARCHAR(20) NOT NULL,
        title VARCHAR(120) NOT NULL,
        description TEXT NOT NULL,
        target_level VARCHAR(30),
        gender_preference VARCHAR(10) DEFAULT 'any',
        contact_info VARCHAR(100) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        admin_note TEXT,
        views_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      -- Only the partial one is created here. The other two duplicated
      -- @@index([status, isActive, createdAt]) and @@index([userId]) in schema.prisma
      -- under different names, so every write to this table maintained each key twice.
      -- Prisma cannot express a WHERE clause on an index, which is why this one stays.
      CREATE INDEX IF NOT EXISTS idx_partner_listings_pending ON partner_listings(created_at DESC) WHERE status = 'pending';
      DROP INDEX IF EXISTS idx_partner_listings_status_active;
      DROP INDEX IF EXISTS idx_partner_listings_user;

      CREATE TABLE IF NOT EXISTS friendships (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        requester_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        addressee_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id UUID,
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        last_call_ping_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT friendships_requester_id_addressee_id_key UNIQUE (requester_id, addressee_id)
      );
      CREATE INDEX IF NOT EXISTS friendships_addressee_id_status_idx ON friendships(addressee_id, status);
      CREATE INDEX IF NOT EXISTS friendships_requester_id_status_idx ON friendships(requester_id, status);

      CREATE TABLE IF NOT EXISTS friend_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        receiver_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS friend_messages_sender_id_receiver_id_created_at_idx ON friend_messages(sender_id, receiver_id, created_at);
      CREATE INDEX IF NOT EXISTS friend_messages_receiver_id_is_read_idx ON friend_messages(receiver_id, is_read);
    `);
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE user_vocabulary_bank ALTER COLUMN user_id TYPE UUID USING user_id::text::uuid;`
      );
    } catch {}

    // See migrations/036_report_dedupe.sql — one report per (reporter, reported, session)
    try {
      await prisma.$executeRawUnsafe(`
        CREATE UNIQUE INDEX IF NOT EXISTS reports_reporter_reported_session_key
          ON reports (reporter_id, reported_id, session_id)
          WHERE reporter_id IS NOT NULL
            AND reported_id IS NOT NULL
            AND session_id IS NOT NULL;
      `);
      await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS idx_reports_reported_created;`);
    } catch (err: any) {
      console.error('[DB] Report dedupe index warning:', err?.message);
    }

    // See migrations/037_quota_race.sql — at most one active mock test per user
    for (const table of ['ielts_tests', 'cefr_tests']) {
      try {
        await prisma.$executeRawUnsafe(`
          CREATE UNIQUE INDEX IF NOT EXISTS ${table}_one_active_per_user
            ON ${table} (user_id) WHERE status = 'active';
        `);
      } catch (err: any) {
        console.error(`[DB] ${table} active-test index warning:`, err?.message);
      }
    }

    // See migrations/041_generated_questions.sql
    await runScript('generated questions column', `
      ALTER TABLE ielts_tests ADD COLUMN IF NOT EXISTS questions JSONB;
      ALTER TABLE cefr_tests  ADD COLUMN IF NOT EXISTS questions JSONB;
    `);

    // See migrations/039_ai_sessions.sql
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS kind VARCHAR(8) NOT NULL DEFAULT 'human';`
      );
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS idx_sessions_kind_ended
          ON sessions (kind, ended_at DESC) WHERE status = 'ended';
      `);
    } catch (err: any) {
      console.error('[DB] sessions.kind warning:', err?.message);
    }

    // See migrations/040_ai_session_notes.sql
    await runScript('ai session notes', `
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS summary TEXT;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS turn_count INT;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS words_spoken INT;
      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS avg_wpm INT;

      CREATE INDEX IF NOT EXISTS idx_sessions_ai_recent
        ON sessions (user_a_id, ended_at DESC)
        WHERE kind = 'ai' AND summary IS NOT NULL;
    `);

    // See migrations/042_drop_speaking_club.sql — the feature was never built, but
    // the Prisma models kept `db push` recreating the tables after 030 dropped them.
    await runScript('drop speaking club', `
      DROP TABLE IF EXISTS club_attendance;
      DROP TABLE IF EXISTS club_sessions;
    `);

    // See migrations/038_drop_gemini_settings.sql
    try {
      await prisma.$executeRawUnsafe(
        `DELETE FROM app_settings WHERE key IN ('gemini_api_key', 'gemini_model', 'ai_provider', 'auto_model');`
      );
    } catch (err: any) {
      console.error('[DB] Gemini settings cleanup warning:', err?.message);
    }

    // See migrations/045_ai_conversations.sql — the AI partner's threads, so a
    // conversation survives closing the mini app instead of existing only in the tab
    // it happened in.
    await runScript('ai conversations', `
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(120),
        topic VARCHAR(120),
        last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ai_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        role VARCHAR(10) NOT NULL,
        content TEXT NOT NULL,
        is_voice BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // See migrations/044_index_coverage.sql. That file is documentation — nothing
    // executes the migrations directory — so the drops it describes have to happen
    // here to actually take effect on a long-lived database.
    //
    // `prisma db push` already removes the non-partial ones it knows are absent from
    // the schema; these are the stragglers it leaves behind, now superseded by
    // Session.@@index([userAId, endedAt]) and @@index([userBId, endedAt]).
    await runScript('drop superseded 009 indexes', `
      DROP INDEX IF EXISTS idx_sessions_ended;
      DROP INDEX IF EXISTS idx_ratings_rated;
      DROP INDEX IF EXISTS idx_app_reviews_approved;
      DROP INDEX IF EXISTS idx_sessions_status_started;
    `);

    // See migrations/046_referral_bonus_minutes.sql
    await runScript('referral bonus minutes column', `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS bonus_minutes INT DEFAULT 0;
    `);

    // Ensure daily_free_minutes defaults to 15 and migrate stale '0' (which used to
    // mean "unlimited" in 023_daily_limit_setting.sql) or '10' (from 030_premium_paywall.sql)
    // once using a marker key so any intentional admin change later is preserved.
    await runScript('daily free minutes default 15', `
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('daily_free_minutes', '15', NOW())
      ON CONFLICT (key) DO NOTHING;

      UPDATE app_settings SET value = '15', updated_at = NOW()
       WHERE key = 'daily_free_minutes'
         AND value IN ('0', '10')
         AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'daily_free_minutes_migrated_15');

      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('daily_free_minutes_migrated_15', '1', NOW())
      ON CONFLICT (key) DO NOTHING;
    `);

    await runScript('analytics events table', `
      CREATE TABLE IF NOT EXISTS analytics_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        event VARCHAR(64) NOT NULL,
        meta JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_analytics_events_created_event ON analytics_events (created_at, event);
    `);

    await runScript('performance indexes', `
      CREATE INDEX IF NOT EXISTS users_referred_by_idx ON users (referred_by);
      CREATE INDEX IF NOT EXISTS users_is_online_idx ON users (is_online);
      CREATE INDEX IF NOT EXISTS users_bot_blocked_idx ON users (bot_blocked);
      CREATE INDEX IF NOT EXISTS sessions_user_a_id_status_idx ON sessions (user_a_id, status);
      CREATE INDEX IF NOT EXISTS sessions_user_b_id_status_idx ON sessions (user_b_id, status);
      CREATE INDEX IF NOT EXISTS sessions_started_at_idx ON sessions (started_at);
      CREATE INDEX IF NOT EXISTS ratings_created_at_rated_id_idx ON ratings (created_at, rated_id);
      CREATE INDEX IF NOT EXISTS referrals_created_at_referrer_id_idx ON referrals (created_at, referrer_id);
      CREATE INDEX IF NOT EXISTS reports_status_created_at_idx ON reports (status, created_at);
      CREATE INDEX IF NOT EXISTS friend_messages_receiver_id_sender_id_created_at_idx ON friend_messages (receiver_id, sender_id, created_at);
    `);

    clearSettingsCache();
    console.log('[DB] Schema auto-migration checked successfully');
  } catch (err: any) {
    console.error('[DB] Schema auto-migration warning:', err?.message);
  }
}
