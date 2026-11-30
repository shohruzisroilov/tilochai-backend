import crypto from 'crypto';
import { prisma } from '../db/prisma.js';
import { deliver, getBotUsername } from './notificationService.js';
import { getIO, userSockets } from './socketService.js';

export const DAYS_PER_REFERRAL = 0;
export const MINUTES_PER_REFERRAL = 15;

export function generateReferralCode(): string {
  return crypto.randomBytes(6).toString('hex');
}

export async function buildReferralLink(code: string | null): Promise<string | null> {
  const username = await getBotUsername();
  if (!username || !code) return null;
  return `https://t.me/${username}?start=${encodeURIComponent(code)}`;
}

export async function savePendingReferral(telegramId: number | bigint, code: string): Promise<void> {
  if (!telegramId || !code) return;
  const tgIdBig = BigInt(telegramId);
  try {
    await prisma.pendingReferral.upsert({
      where: { telegramId: tgIdBig },
      update: { referralCode: code, createdAt: new Date() },
      create: { telegramId: tgIdBig, referralCode: code },
    });
  } catch (err: any) {
    console.warn('[savePendingReferral]', err?.message);
  }
}

export async function attributeReferral(referred: { id: string; telegramId: bigint | number }, startParam: string | null): Promise<void> {
  if (!referred?.id || !referred?.telegramId) return;

  const tgIdBig = BigInt(referred.telegramId);

  let code = (startParam || '').trim() || null;
  if (!code) {
    const pend = await prisma.pendingReferral.findUnique({
      where: { telegramId: tgIdBig },
    });
    code = pend?.referralCode || null;
  }

  // Delete pending record
  await prisma.pendingReferral.delete({ where: { telegramId: tgIdBig } }).catch(() => {});

  if (!code) return;

  try {
    const referrer = await prisma.user.findUnique({
      where: { referralCode: code },
    });

    if (!referrer || referrer.id === referred.id) {
      return;
    }

    // Check if user already has a referral record
    const existingRef = await prisma.referral.findUnique({
      where: { referredId: referred.id },
    });
    if (existingRef) return;

    const updatedReferrer = await prisma.$transaction(async (tx: any) => {
      await tx.referral.create({
        data: {
          referrerId: referrer.id,
          referredId: referred.id,
        },
      });

      const updated = await tx.user.update({
        where: { id: referrer.id },
        data: {
          referralCount: { increment: 1 },
          bonusMinutes: { increment: MINUTES_PER_REFERRAL },
        },
      });

      // Taklif bilan kelgan do'st ham +15 daqiqa oladi (egasi qarori, docs/qarorlar.md):
      // havolani ulashishga ikkala tomonda ham sabab bo'lsin.
      await tx.user.update({
        where: { id: referred.id },
        data: { referredBy: referrer.id, bonusMinutes: { increment: MINUTES_PER_REFERRAL } },
      });

      return updated;
    });

    notifyReferrer(referrer, updatedReferrer.referralCount || 1, updatedReferrer.bonusMinutes || 0).catch(() => {});

    // Notify referrer immediately if connected to socket
    try {
      const io = getIO();
      const refSocketId = userSockets.get(referrer.id);
      if (io && refSocketId) {
        io.to(refSocketId).emit('referral_bonus_credited', {
          referralCount: updatedReferrer.referralCount,
          bonusMinutes: updatedReferrer.bonusMinutes,
          addedMinutes: MINUTES_PER_REFERRAL,
        });
      }
    } catch (sockErr: any) {
      console.warn('[attributeReferral] socket notify error:', sockErr?.message);
    }
  } catch (err: any) {
    console.error('[attributeReferral] error:', err?.message);
  }
}

async function notifyReferrer(referrer: { id: string; telegramId: bigint }, totalCount: number, bonusMinutes = 0) {
  const text =
    `🎉 <b>Do'stingiz qo'shildi!</b>\n\n` +
    `Sizga <b>+${MINUTES_PER_REFERRAL} bonus daqiqa</b> berildi.\n` +
    `Jami taklif qilingan do'stlar: <b>${totalCount}</b>` +
    (bonusMinutes > 0 ? ` · Bonus: <b>${bonusMinutes} daq</b>\n\n` : `\n\n`) +
    `Ko'proq bepul daqiqa olish uchun havolangizni ulashing.`;
  await deliver({ telegramId: Number(referrer.telegramId), botBlocked: false } as any, text, {
    buttonText: '🎙 Mashq qilish',
    counts: false,
  });
}
