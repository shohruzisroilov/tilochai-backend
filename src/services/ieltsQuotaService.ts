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

export async function consumeQuota(user: UserQuotaInfo) {
  if (!user.isPremium) {
    await prisma.user.update({
      where: { id: user.id },
      data: { ieltsTrialUsed: { increment: 1 } },
    });
    return;
  }

  await prisma.$executeRaw`
    UPDATE users
     SET ielts_daily_count = CASE
           WHEN ielts_daily_date IS DISTINCT FROM (now() AT TIME ZONE ${TZ})::date THEN 1
           ELSE ielts_daily_count + 1
         END,
         ielts_daily_date = (now() AT TIME ZONE ${TZ})::date
     WHERE id = ${user.id}::uuid
  `;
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
