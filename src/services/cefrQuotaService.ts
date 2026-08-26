import { prisma } from '../db/prisma.js';
import { getSettingInt } from './settingsService.js';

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
    const limit = await getSettingInt('cefr_premium_daily_limit', { min: 1, max: 50 });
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
    const limit = await getSettingInt('cefr_free_trial', { min: 1, max: 50 });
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

/**
 * Atomically claims one unit of quota. Returns false when the caller is already at
 * their limit.
 *
 * The read-then-write pair (cefrQuota + consumeCefrQuota) left a window where several
 * concurrent requests all saw remaining > 0 and all consumed. Doing the check inside
 * the UPDATE's WHERE clause closes it: Postgres serialises the row and only the
 * updates that still satisfy the predicate report an affected row.
 */
export async function tryConsumeCefrQuota(user: CefrUserInfo): Promise<boolean> {
  if (user.isPremium) {
    const limit = await getSettingInt('cefr_premium_daily_limit', { min: 1, max: 50 });

    const updated = await prisma.$executeRaw`
      UPDATE users
         SET cefr_daily_count = CASE
               WHEN cefr_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date THEN 1
               ELSE COALESCE(cefr_daily_count, 0) + 1
             END,
             cefr_daily_date = (now() AT TIME ZONE ${TZ})::date
       WHERE id = ${user.id}::uuid
         AND (
           cefr_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date
           OR COALESCE(cefr_daily_count, 0) < ${limit}
         )
    `;
    return updated > 0;
  }

  const limit = await getSettingInt('cefr_free_trial', { min: 1, max: 50 });

  const updated = await prisma.$executeRaw`
    UPDATE users
       SET cefr_trial_used = COALESCE(cefr_trial_used, 0) + 1
     WHERE id = ${user.id}::uuid
       AND COALESCE(cefr_trial_used, 0) < ${limit}
  `;
  return updated > 0;
}

/** Releases a unit claimed by tryConsumeCefrQuota when the work that needed it failed. */
export async function refundCefrQuota(user: CefrUserInfo): Promise<void> {
  if (user.isPremium) {
    await prisma.$executeRaw`
      UPDATE users
         SET cefr_daily_count = GREATEST(COALESCE(cefr_daily_count, 0) - 1, 0)
       WHERE id = ${user.id}::uuid
         AND cefr_daily_date = (now() AT TIME ZONE ${TZ})::date
    `.catch(() => {});
    return;
  }

  await prisma.$executeRaw`
    UPDATE users
       SET cefr_trial_used = GREATEST(COALESCE(cefr_trial_used, 0) - 1, 0)
     WHERE id = ${user.id}::uuid
  `.catch(() => {});
}

export async function consumeCefrQuota(userId: string, isPremium: boolean): Promise<void> {
  const user: any = await (prisma.user as any).findUnique({
    where: { id: userId },
    select: { cefrDailyCount: true, cefrDailyDate: true, cefrTrialUsed: true },
  });

  if (isPremium) {
    const todayStr = new Date().toISOString().slice(0, 10);
    const userDateStr = user?.cefrDailyDate ? new Date(user.cefrDailyDate).toISOString().slice(0, 10) : null;
    const newCount = userDateStr === todayStr ? (user?.cefrDailyCount || 0) + 1 : 1;

    await (prisma.user as any).update({
      where: { id: userId },
      data: {
        cefrDailyCount: newCount,
        cefrDailyDate: new Date(),
      },
    });
  } else {
    const currentTrial = Number(user?.cefrTrialUsed || 0);
    await (prisma.user as any).update({
      where: { id: userId },
      data: {
        cefrTrialUsed: currentTrial + 1,
      },
    });
  }
}

export async function loadUser(userId: string): Promise<CefrUserInfo | null> {
  const user: any = await (prisma.user as any).findUnique({
    where: { id: userId },
    select: {
      id: true,
      isPremium: true,
      cefrTrialUsed: true,
      cefrDailyCount: true,
      cefrDailyDate: true,
    },
  });

  if (!user) return null;

  const todayStr = new Date().toISOString().slice(0, 10);
  const userDateStr = user.cefrDailyDate ? new Date(user.cefrDailyDate).toISOString().slice(0, 10) : null;
  const usedToday = userDateStr === todayStr ? (user.cefrDailyCount || 0) : 0;

  return {
    id: user.id,
    isPremium: Boolean(user.isPremium),
    cefrTrialUsed: Number(user.cefrTrialUsed || 0),
    usedToday: Number(usedToday || 0),
  };
}
