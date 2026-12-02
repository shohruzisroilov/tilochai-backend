import { Router, Request, Response } from 'express';
import { resolveAcquisitionSource } from '../services/acquisition.js';
import z from 'zod';
import jwt from 'jsonwebtoken';
import { parseInitData } from '../middleware/telegram.js';
import { generateReferralCode, attributeReferral } from '../services/referralService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import appConfig from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { validateBody } from '../middleware/validate.js';
import { tashkentToday, dateToString } from '../utils/timezone.js';

export { dateToString as getDailyResetDateString } from '../utils/timezone.js';

export function isPremiumActive(user: {
  isPremium?: boolean | null;
  is_premium?: boolean | null;
  premiumUntil?: Date | string | null;
  premium_until?: Date | string | null;
}): boolean {
  const rawUntil = user.premiumUntil ?? user.premium_until;
  const untilDate = rawUntil ? new Date(rawUntil) : null;
  if (untilDate && !Number.isNaN(untilDate.getTime())) {
    return untilDate > new Date();
  }
  return Boolean(user.isPremium ?? user.is_premium);
}

export function sanitizeUser(user: any) {
  const todayStr = tashkentToday();
  const resetStr = dateToString(user.dailyResetAt || user.daily_reset_at);

  const rawUntil = user.premiumUntil || user.premium_until;
  const untilDate = rawUntil ? new Date(rawUntil) : null;
  const premiumActive = isPremiumActive(user);

  const DAILY_FREE_MINUTES = getSettingIntSync('daily_free_minutes');
  const isUnlimited = premiumActive || DAILY_FREE_MINUTES <= 0;
  const usedToday = resetStr === todayStr ? (user.dailyMinutes || user.daily_minutes || 0) : 0;
  const bonusMinutes = (user as any).bonusMinutes || (user as any).bonus_minutes || 0;
  const availableMinutes = Math.max(0, DAILY_FREE_MINUTES - usedToday) + bonusMinutes;

  return {
    id: user.id,
    telegramId: user.telegramId != null ? String(user.telegramId) : (user.telegram_id != null ? String(user.telegram_id) : undefined),
    displayName: user.displayName || user.display_name,
    username: user.username,
    avatarUrl: user.avatarUrl || user.avatar_url,
    nativeLang: user.nativeLang || user.native_lang,
    learningLang: user.learningLang || user.learning_lang,
    level: user.level,
    gender: user.gender || null,
    bio: user.bio || null,
    isOnline: user.isOnline ?? user.is_online ?? false,
    isPremium: premiumActive,
    dailyMinutes: usedToday,
    dailyLimit: DAILY_FREE_MINUTES,
    bonusMinutes,
    availableMinutes: isUnlimited ? Infinity : availableMinutes,
    primeTimeHour: getSettingIntSync('prime_time_hour'),
    premiumUntil: untilDate,
    referralCode: user.referralCode || user.referral_code || null,
    referralCount: user.referralCount || user.referral_count || 0,
    matchPingsEnabled: (user.matchPingsEnabled ?? user.match_pings_enabled) !== false,
    remindersEnabled: (user.remindersEnabled ?? user.reminders_enabled) !== false,
    createdAt: user.createdAt || user.created_at,
    hasOnboarded: (user.hasOnboarded ?? user.has_onboarded) || false,
  };
}

const router = Router();

const telegramAuthSchema = z.object({
  initData: z.string().min(1, 'initData is required'),
  startParam: z.string().nullable().optional(),
});

router.post('/telegram', validateBody(telegramAuthSchema), async (req: Request, res: Response) => {
  try {
    const { initData, startParam: bodyStartParam } = req.body as { initData: string; startParam?: string };
    const botToken = appConfig.telegramBotToken;

    let telegramUser: any;
    let startParam: string | null = null;

    // Dev-only impersonation shortcut. Gated on BOTH a non-production NODE_ENV and an
    // explicit opt-in flag, so a misconfigured NODE_ENV alone can no longer open it.
    const testLoginAllowed = !appConfig.isProduction && process.env.ALLOW_TEST_LOGIN === '1';

    if (testLoginAllowed && initData.startsWith('test')) {
      const testId = initData.includes(':') ? parseInt(initData.split(':')[1]) : 1;
      telegramUser = {
        id: 100000000 + testId,
        username: `testuser${testId}`,
        first_name: `Test${testId}`,
        last_name: 'User',
        photo_url: null,
      };
      startParam = (bodyStartParam ?? '').toString().trim() || null;
    } else {
      const parsed = parseInitData(initData, botToken);

      if (!parsed.ok) {
        console.error('[Auth] initData rejected:', {
          reason: parsed.reason,
          ageSeconds: parsed.ageSeconds,
          initDataLength: initData?.length,
        });

        // An expired launch is not a failed sign-in, and saying so is what lets the app
        // offer the one thing that fixes it — reopening — instead of a retry that hands
        // back the same stale signature every time.
        if (parsed.reason === 'expired') {
          return res.status(401).json({
            code: 'INITDATA_EXPIRED',
            error: 'This app session has expired. Close the app and open it again.',
          });
        }

        return res.status(401).json({ code: 'INITDATA_INVALID', error: 'Invalid Telegram initData' });
      }

      telegramUser = parsed.user;
      startParam =
        new URLSearchParams(initData).get('start_param') ||
        (bodyStartParam ?? '').toString().trim() ||
        null;
    }

    if (!telegramUser?.id) {
      return res.status(400).json({ error: 'Malformed Telegram user payload' });
    }

    const displayName = [telegramUser.first_name, telegramUser.last_name]
      .filter(Boolean)
      .join(' ');

    const tgIdBig = BigInt(telegramUser.id);
    const usernameVal = telegramUser.username ? String(telegramUser.username).slice(0, 64) : null;
    const displayNameVal = (displayName || telegramUser.username || 'Anonymous').slice(0, 100);
    const avatarUrlVal = telegramUser.photo_url ?? null;

    const existingUser = await prisma.user.findUnique({
      where: { telegramId: tgIdBig },
    });

    let user: any;
    let isInserted = false;

    if (existingUser) {
      user = await prisma.user.update({
        where: { telegramId: tgIdBig },
        data: {
          username: usernameVal,
          displayName: displayNameVal,
          avatarUrl: avatarUrlVal || existingUser.avatarUrl,
          lastSeen: new Date(),
        },
      });
    } else {
      isInserted = true;
      // attributeReferral() dan oldin: u bot orqali kelganlarning manbasi turgan
      // pending_referrals yozuvini o'chiradi.
      const acquisitionSource = await resolveAcquisitionSource(tgIdBig, startParam).catch(() => 'organic');
      try {
        user = await prisma.user.create({
          data: {
            telegramId: tgIdBig,
            username: usernameVal,
            displayName: displayNameVal,
            avatarUrl: avatarUrlVal,
            // Auditoriya o'zbek; ilovada ona tilini tanlash yo'q, shuning uchun standart 'uz'.
            nativeLang: 'uz',
            learningLang: 'en',
            level: 1,
            isPremium: false,
            referralCode: generateReferralCode(),
            acquisitionSource,
          },
        });
        prisma.analyticsEvent
          .create({ data: { userId: user.id, event: 'signup', meta: { source: acquisitionSource } } })
          .catch((err: any) => console.error('[Auth] signup event:', err?.message));
      } catch (createErr: any) {
        // Yangi foydalanuvchining ilk ochilishida bir nechta kirish so'rovi bir vaqtda keladi
        // (ilova qayta urinishi, Telegram'ning qayta yuklashi). Ikkinchisi ham "yo'q" deb o'qib
        // create qilardi, telegram_id unique xatosiga urilib 500 qaytarardi va odam birinchi
        // ekranda "Could not sign in" ko'rardi. Endi bunda boshqa so'rov yaratgan qator olinadi.
        if (createErr?.code !== 'P2002') throw createErr;
        isInserted = false;
        user = await prisma.user.findUnique({ where: { telegramId: tgIdBig } });
        if (!user) throw createErr;
      }
    }

    if (user.isBanned) {
      return res.status(403).json({ error: 'Account suspended' });
    }

    if (isInserted || !existingUser?.referredBy) {
      attributeReferral(
        { id: user.id, telegramId: user.telegramId },
        startParam
      ).catch((err: any) => console.error('attributeReferral error:', err));
    }

    const token = jwt.sign(
      { userId: user.id, telegramId: user.telegramId.toString() },
      appConfig.jwtSecret,
      { expiresIn: '7d' }
    );

    const isNewUser = !user.hasOnboarded;

    return res.json({
      token,
      user: sanitizeUser(user),
      isNewUser,
    });
  } catch (err: any) {
    console.error('[Auth] Unhandled error in /telegram:', err);
    // Ichki xato matni (Prisma, SQL) faqat logda qoladi, mijozga chiqmaydi.
    return res.status(500).json({ error: 'Authentication failed' });
  }
});

export { router as authRoutes };
