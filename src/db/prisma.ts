import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { clearSettingsCache } from '../services/settingsService.js';

export const prisma = new PrismaClient();

// Add BigInt JSON serialization helper so Fastify JSON responses work seamlessly
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

/**
 * Password hashing helper using argon2 (standard argon2id algorithm)
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password);
}

/**
 * Password verification helper using argon2
 */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

export async function ensureDbSchema(): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS ielts_daily_count INT DEFAULT 0;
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

      CREATE TABLE IF NOT EXISTS user_vocabulary_bank (
        id SERIAL PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        word VARCHAR(255) NOT NULL,
        meaning TEXT,
        example TEXT,
        category VARCHAR(50) DEFAULT 'vocab',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    try {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE user_vocabulary_bank ALTER COLUMN user_id TYPE UUID USING user_id::text::uuid;`
      );
    } catch {}
    clearSettingsCache();
    console.log('[DB] Schema auto-migration checked successfully');
  } catch (err: any) {
    console.error('[DB] Schema auto-migration warning:', err?.message);
  }
}
