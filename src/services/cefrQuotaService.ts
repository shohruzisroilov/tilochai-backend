import { prisma } from '../db/prisma.js';
import { getSetting } from './settingsService.js';

export interface CefrQuotaStatus {
  isPremium: boolean;
  limit: number;
  used: number;
  remaining: number;
  trialUsed: number;
}

export async function cefrQuota(user: any): Promise<CefrQuotaStatus> {
  const isPremium = Boolean(user.isPremium);

  if (isPremium) {
    const rawLimit = await getSetting('cefr_premium_daily_limit');
    const limit = rawLimit ? parseInt(rawLimit, 10) : 3;

    const todayStr = new Date().toISOString().slice(0, 10);
    const userDateStr = user.cefrDailyDate
      ? new Date(user.cefrDailyDate).toISOString().slice(0, 10)
      : null;

    const used = userDateStr === todayStr ? user.cefrDailyCount || 0 : 0;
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
    const todayStr = new Date().toISOString().slice(0, 10);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { cefrDailyCount: true, cefrDailyDate: true },
    });

    const userDateStr = user?.cefrDailyDate
      ? new Date(user.cefrDailyDate).toISOString().slice(0, 10)
      : null;

    if (userDateStr !== todayStr) {
      await prisma.user.update({
        where: { id: userId },
        data: {
          cefrDailyCount: 1,
          cefrDailyDate: new Date(),
        },
      });
    } else {
      await prisma.user.update({
        where: { id: userId },
        data: {
          cefrDailyCount: { increment: 1 },
        },
      });
    }
  } else {
    await prisma.user.update({
      where: { id: userId },
      data: {
        cefrTrialUsed: { increment: 1 },
      },
    });
  }
}

export async function loadUser(userId: string) {
  return prisma.user.findUnique({ where: { id: userId } });
}
