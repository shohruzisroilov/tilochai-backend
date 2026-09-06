import { prisma } from '../db/prisma.js';
import { getSettingInt } from './settingsService.js';

const TZ = 'Asia/Tashkent';

export interface UserQuotaInfo {
  id: string;
  isBanned: boolean;
  isPremium: boolean;
  premiumUntil: Date | null;
  ieltsTrialUsed: number;
  usedToday: number;
}

export async function quota(user: UserQuotaInfo) {
  const trial = await getSettingInt('ielts_free_trial', { min: 0, max: 50 });
  if (trial === 0) return { limit: 0, remaining: 0, lifetime: true };

  if (!user.isPremium) {
    return {
      limit: trial,
      remaining: Math.max(trial - Number(user.ieltsTrialUsed || 0), 0),
      lifetime: true,
    };
  }

  const daily = await getSettingInt('ielts_premium_daily_limit', { min: 0, max: 50 });
  const limit = Math.max(daily, trial);
  return {
    limit,
    remaining: Math.max(limit - Number(user.usedToday || 0), 0),
    lifetime: false,
  };
}

/**
 * Claims one unit of quota, or reports that there is none left.
 *
 * Two things were wrong with charging at the end of the test instead.
 *
 * Cost: starting a test writes a fresh paper with the model, and quota was only spent
 * once marking finished. Start, abandon, start again — the generation was paid for
 * every time and the allowance never moved, so a free account could run the expensive
 * half of the product without limit. The abuse ceiling was the AI rate limiter, twenty
 * a minute, forever.
 *
 * Races: `quota()` then a separate increment left a window where several concurrent
 * requests all read remaining > 0 and all consumed. Putting the check inside the
 * UPDATE's WHERE closes it — Postgres serialises the row and only the updates that
 * still satisfy the predicate report an affected row.
 *
 * This mirrors tryConsumeCefrQuota; the two exams have the same shape.
 */
export async function tryConsumeQuota(user: UserQuotaInfo): Promise<boolean> {
  if (user.isPremium) {
    const daily = await getSettingInt('ielts_premium_daily_limit', { min: 0, max: 50 });
    const trial = await getSettingInt('ielts_free_trial', { min: 0, max: 50 });
    // quota() reports the more generous of the two as the premium ceiling; the claim
    // has to agree with what the user was told, or the panel and the gate disagree.
    const limit = Math.max(daily, trial);
    if (limit <= 0) return false;

    const updated = await prisma.$executeRaw`
      UPDATE users
         SET ielts_daily_count = CASE
               WHEN ielts_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date THEN 1
               ELSE COALESCE(ielts_daily_count, 0) + 1
             END,
             ielts_daily_date = (now() AT TIME ZONE ${TZ})::date
       WHERE id = ${user.id}::uuid
         AND (
           ielts_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date
           OR COALESCE(ielts_daily_count, 0) < ${limit}
         )
    `;
    return updated > 0;
  }

  const trial = await getSettingInt('ielts_free_trial', { min: 0, max: 50 });
  if (trial <= 0) return false;

  const updated = await prisma.$executeRaw`
    UPDATE users
       SET ielts_trial_used = COALESCE(ielts_trial_used, 0) + 1
     WHERE id = ${user.id}::uuid
       AND COALESCE(ielts_trial_used, 0) < ${trial}
  `;
  return updated > 0;
}

/** Releases a unit claimed by tryConsumeQuota when the work that needed it never began. */
export async function refundQuota(user: UserQuotaInfo): Promise<void> {
  if (user.isPremium) {
    await prisma.$executeRaw`
      UPDATE users
         SET ielts_daily_count = GREATEST(COALESCE(ielts_daily_count, 0) - 1, 0)
       WHERE id = ${user.id}::uuid
         AND ielts_daily_date = (now() AT TIME ZONE ${TZ})::date
    `.catch(() => {});
    return;
  }

  await prisma.$executeRaw`
    UPDATE users
       SET ielts_trial_used = GREATEST(COALESCE(ielts_trial_used, 0) - 1, 0)
     WHERE id = ${user.id}::uuid
  `.catch(() => {});
}

export async function loadUser(userId: string): Promise<UserQuotaInfo | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string; is_banned: boolean; is_premium: boolean; premium_until: Date | null; ielts_trial_used: number; used_today: number }>>`
    SELECT id, is_banned, is_premium, premium_until, ielts_trial_used,
            CASE WHEN ielts_daily_date = (now() AT TIME ZONE ${TZ})::date
                 THEN ielts_daily_count ELSE 0 END AS used_today
     FROM users WHERE id = ${userId}::uuid
  `;
  const u = rows[0];
  if (!u) return null;

  let isPremium = u.is_premium;
  if (isPremium && u.premium_until && new Date(u.premium_until) < new Date()) {
    await prisma.user.update({
      where: { id: u.id },
      data: { isPremium: false, premiumUntil: null },
    }).catch(() => {});
    isPremium = false;
  }

  return {
    id: u.id,
    isBanned: u.is_banned,
    isPremium,
    premiumUntil: u.premium_until,
    ieltsTrialUsed: u.ielts_trial_used,
    usedToday: u.used_today,
  };
}
