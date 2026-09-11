import { Router, Request, Response } from 'express';
import z from 'zod';
import jwt from 'jsonwebtoken';
import { parseInitData } from '../middleware/telegram.js';
import { generateReferralCode, attributeReferral } from '../services/referralService.js';
import { getSettingIntSync } from '../services/settingsService.js';
import appConfig from '../config/env.js';
import { prisma } from '../db/prisma.js';
import { validateBody } from '../middleware/validate.js';
import { authenticate } from '../middleware/auth.js';

export function getDailyResetDateString(dateVal: any): string | null {
  if (!dateVal) return null;

  if (dateVal instanceof Date) {
    const iso = dateVal.toISOString();
    if (iso.endsWith('T00:00:00.000Z')) {
      return iso.slice(0, 10);
    }
    const year = dateVal.getFullYear();
    const month = String(dateVal.getMonth() + 1).padStart(2, '0');
    const day = String(dateVal.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const str = String(dateVal);
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }

  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    const iso = d.toISOString();
    if (iso.endsWith('T00:00:00.000Z')) {
      return iso.slice(0, 10);
    }
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  return str.slice(0, 10);
}

export function sanitizeUser(user: any) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const resetStr = getDailyResetDateString(user.dailyResetAt || user.daily_reset_at);

  const now = new Date();
  const rawUntil = user.premiumUntil || user.premium_until;
  const untilDate = rawUntil ? new Date(rawUntil) : null;

  let isPremiumActive = Boolean(user.isPremium || user.is_premium);
  if (untilDate) {
    isPremiumActive = untilDate > now;
  }

  return {
    id: user.id,
    displayName: user.displayName || user.display_name,
    username: user.username,
    avatarUrl: user.avatarUrl || user.avatar_url,
    nativeLang: user.nativeLang || user.native_lang,
    learningLang: user.learningLang || user.learning_lang,
    level: user.level,
    gender: user.gender || null,
    isOnline: user.isOnline ?? user.is_online ?? false,
    isPremium: isPremiumActive,
    dailyMinutes: resetStr === todayStr ? (user.dailyMinutes || user.daily_minutes || 0) : 0,
    dailyLimit: isPremiumActive ? 0 : getSettingIntSync('daily_free_minutes'),
    primeTimeHour: getSettingIntSync('prime_time_hour'),
    premiumUntil: untilDate ? untilDate.toISOString() : null,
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
    startParam = new URLSearchParams(initData).get('start_param') || null;
  }

  const displayName = [telegramUser.first_name, telegramUser.last_name]
    .filter(Boolean)
    .join(' ');

  const tgIdBig = BigInt(telegramUser.id);
  const usernameVal = telegramUser.username ?? null;
  const displayNameVal = displayName || telegramUser.username || 'Anonymous';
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
    user = await prisma.user.create({
      data: {
        telegramId: tgIdBig,
        username: usernameVal,
        displayName: displayNameVal,
        avatarUrl: avatarUrlVal,
        nativeLang: 'en',
        learningLang: 'en',
        level: 1,
        referralCode: generateReferralCode(),
      },
    });
  }

  if (user.isBanned) {
    return res.status(403).json({ error: 'Account suspended' });
  }

  if (isInserted) {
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
  const isSubscribed = await isUserSubscribedToChannel(user.telegramId);

  return res.json({
    token,
    user: sanitizeUser(user),
    isNewUser,
    isSubscribed,
  });
});

async function isUserSubscribedToChannel(telegramId: string | bigint): Promise<boolean> {
  const botToken = appConfig.telegramBotToken;
  if (!botToken) return true;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `https://api.telegram.org/bot${botToken}/getChatMember` +
        `?chat_id=${encodeURIComponent(appConfig.telegramChannel)}` +
        `&user_id=${telegramId.toString()}`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);
    const data = (await res.json()) as any;
    if (data.ok && data.result) {
      const status = data.result.status;
      return ['member', 'administrator', 'creator', 'restricted'].includes(status);
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Reads the caller's own subscription state. The telegramId comes from the verified
 * JWT rather than the request body — accepting an arbitrary id here let anyone probe
 * channel membership for any Telegram account.
 */
router.post('/check-subscription', authenticate, async (req: Request, res: Response) => {
  const telegramId = req.user!.telegramId;
  if (!telegramId) return res.status(400).json({ error: 'Token is missing telegramId' });
  const subscribed = await isUserSubscribedToChannel(String(telegramId));
  return res.json({ subscribed });
});

export { router as authRoutes };
