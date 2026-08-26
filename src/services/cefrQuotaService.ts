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
