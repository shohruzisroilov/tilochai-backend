import { prisma } from '../db/prisma.js';
import { getSetting } from './settingsService.js';

const TZ = 'Asia/Tashkent';

export interface CefrQuotaStatus {
  isPremium: boolean;
  limit: number;
  used: number;
  remaining: number;
  trialUsed: number;
}

export interface CefrUserInfo {
  id: string;
  isPremium: boolean;
  cefrTrialUsed: number;
  usedToday: number;
}

export async function cefrQuota(user: CefrUserInfo): Promise<CefrQuotaStatus> {
  const isPremium = Boolean(user.isPremium);

  if (isPremium) {
    const rawLimit = await getSetting('cefr_premium_daily_limit');
    const limit = rawLimit ? parseInt(rawLimit, 10) : 3;
    const used = user.usedToday || 0;
    const remaining = Math.max(0, limit - used);

    return {
      isPremium: true,
      limit,
      used,
      remaining,
      trialUsed: user.cefrTrialUsed || 0,
    };
  } else {
    const rawTrial = await getSetting('cefr_free_trial');
    const limit = rawTrial ? parseInt(rawTrial, 10) : 3;
    const trialUsed = user.cefrTrialUsed || 0;
    const remaining = Math.max(0, limit - trialUsed);

    return {
      isPremium: false,
      limit,
      used: trialUsed,
      remaining,
      trialUsed,
    };
  }
}

export async function consumeCefrQuota(userId: string, isPremium: boolean): Promise<void> {
  if (isPremium) {
    await prisma.$executeRaw`
      UPDATE users
       SET cefr_daily_count = CASE
             WHEN cefr_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date THEN 1
             ELSE COALESCE(cefr_daily_count, 0) + 1
           END,
           cefr_daily_date = (now() AT TIME ZONE ${TZ})::date
       WHERE id = ${userId}::uuid
    `;
  } else {
    await prisma.$executeRaw`
      UPDATE users
       SET cefr_trial_used = COALESCE(cefr_trial_used, 0) + 1
       WHERE id = ${userId}::uuid
    `;
  }
}

export async function loadUser(userId: string): Promise<CefrUserInfo | null> {
  const rows = await prisma.$queryRaw<Array<{
    id: string;
    is_premium: boolean;
    cefr_trial_used: number;
    used_today: number;
  }>>`
    SELECT id, COALESCE(is_premium, false) as is_premium, COALESCE(cefr_trial_used, 0) as cefr_trial_used,
           CASE WHEN cefr_daily_date = (now() AT TIME ZONE ${TZ})::date
                THEN COALESCE(cefr_daily_count, 0) ELSE 0 END AS used_today
      FROM users
     WHERE id = ${userId}::uuid
  `;

  if (!rows || rows.length === 0) return null;
  const r = rows[0];

  return {
    id: r.id,
    isPremium: Boolean(r.is_premium),
    cefrTrialUsed: Number(r.cefr_trial_used || 0),
    usedToday: Number(r.used_today || 0),
  };
}
