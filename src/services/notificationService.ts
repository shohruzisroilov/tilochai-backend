import { prisma } from '../db/prisma.js';
import appConfig from '../config/env.js';
import { Telegraf } from 'telegraf';

let _bot: Telegraf | null = null;

export function setBotInstance(bot: Telegraf) {
  _bot = bot;
  console.log('Bot instance set in notificationService');
}

export function isBotReady(): boolean {
  return !!_bot && !!appConfig.miniAppUrl;
}

export function getBot(): Telegraf | null {
  return _bot;
}

let _botUsername: string | null = process.env.BOT_USERNAME || null;
export async function getBotUsername(): Promise<string | null> {
  if (_botUsername) return _botUsername;
  if (!_bot) return null;
  try {
    const me = await _bot.telegram.getMe();
    _botUsername = me?.username || null;
    return _botUsername;
  } catch (err: any) {
    console.warn('[getBotUsername] failed:', err?.message);
    return null;
  }
}

export const TZ = 'Asia/Tashkent';

export function tashkentNow() {
  const now = new Date();
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const hour = parseInt(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, hour: '2-digit', hourCycle: 'h23',
  }).format(now), 10);
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, weekday: 'short',
  }).format(now);
  return { dateStr, hour, weekday };
}

export function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

export function escapeHtml(str: string | null | undefined): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export const MAX_UNANSWERED_PINGS = 2;

export function resetPingFatigue(userIds: string | string[]): Promise<any> {
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean);
  if (!ids.length) return Promise.resolve();
  return prisma.user.updateMany({
    where: { id: { in: ids } },
    data: { unansweredPings: 0 },
  }).catch(() => {});
}

export async function deliver(
  user: { id?: string; telegramId?: number | bigint; telegram_id?: number | bigint },
  text: string,
  options?: { url?: string; counts?: boolean; buttonText?: string }
): Promise<boolean> {
  if (!_bot) return false;

  const telegramId = user.telegramId ?? user.telegram_id;
  if (!telegramId) return false;

  const url = options?.url ?? appConfig.miniAppUrl;
  const counts = options?.counts ?? true;
  const buttonText = options?.buttonText ?? 'Open App';

  const telegramOpts: any = { parse_mode: 'HTML' };
  if (url) {
    telegramOpts.reply_markup = {
      inline_keyboard: [[{ text: buttonText, web_app: { url } }]],
    };
  }

  try {
    await _bot.telegram.sendMessage(Number(telegramId), text, telegramOpts);
    if (counts && user.id) {
      prisma.user.update({
        where: { id: user.id },
        data: { unansweredPings: { increment: 1 } },
      }).catch(() => {});
    }
    return true;
  } catch (err: any) {
    const msg = (err?.message || '').toLowerCase();
    const isBlocked =
      err?.code === 403 ||
      msg.includes('blocked') ||
      msg.includes('chat not found') ||
      msg.includes('user is deactivated');
    if (isBlocked && user.id) {
      prisma.user.update({
        where: { id: user.id },
        data: { botBlocked: true },
      }).catch(() => {});
    } else {
      console.warn(`[deliver] Failed for user:`, err?.message);
    }
    return false;
  }
}

let lastGlobalPingTime = 0;
const GLOBAL_PING_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes

const MATCH_PING_TEMPLATES = [
  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `<b>${recipientName}</b>, up for a chat?\n\n` +
    `<b>${seekerName}</b> is online and looking for a partner.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Ready to join?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `<b>${seekerName}</b> noticed you're practicing English too.\n\n` +
    `<b>${recipientName}</b>, they are hoping you'll join.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Ready to chat?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `<b>${recipientName}</b> — you've got a match waiting!\n\n` +
    `<b>${seekerName}</b> is hoping you'll join.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Wanna practice?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `Practice makes perfect, <b>${recipientName}</b>.\n\n` +
    `<b>${seekerName}</b> is ready when you are.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `You in?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `Got 5 minutes?\n\n` +
    `<b>${seekerName}</b> wants to practice with you, <b>${recipientName}</b>.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Join now?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `Hey <b>${recipientName}</b>!\n\n` +
    `<b>${seekerName}</b> is looking for a partner just like you.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Ready to join?`,

  ({ recipientName, seekerName, seekerLevel }: { recipientName: string; seekerName: string; seekerLevel: string }) =>
    `Yo <b>${recipientName}</b>!\n\n` +
    `<b>${seekerName}</b> just started looking for a partner.\n\n` +
    `<b>Level:</b> ${seekerLevel}\n\n` +
    `Don't leave them hanging`,
];

export function getLevelLabel(level?: number): string {
  switch (level) {
    case 1: return 'Beginner';
    case 2: return 'Elementary';
    case 3: return 'Intermediate';
    case 4: return 'Upper-Intermediate';
    case 5: return 'Advanced';
    default: return 'Intermediate';
  }
}

export async function triggerMatchPingNotification(seekerUserId: string, seekerUser: any) {
  const now = Date.now();
  if (now - lastGlobalPingTime < GLOBAL_PING_COOLDOWN_MS) {
    console.log('[matchPing] Skipped due to global 10-minute cooldown');
    return;
  }

  const seekerName = escapeHtml(seekerUser.displayName || seekerUser.username || 'A user');
  const seekerLevel = getLevelLabel(seekerUser.level);

  try {
    const candidates = await prisma.user.findMany({
      where: {
        id: { not: seekerUserId },
        botBlocked: false,
        matchPingsEnabled: true,
        unansweredPings: { lt: MAX_UNANSWERED_PINGS },
        isOnline: false,
      },
      take: 20,
      orderBy: { lastSeen: 'desc' },
      select: { id: true, telegramId: true, displayName: true, username: true },
    });

    if (candidates.length === 0) return;

    lastGlobalPingTime = now;
    let sentCount = 0;

    for (const candidate of candidates) {
      const recipientName = escapeHtml(candidate.displayName || candidate.username || 'there');
      const template = pick(MATCH_PING_TEMPLATES);
      const text = template({ recipientName, seekerName, seekerLevel });

      const success = await deliver(
        { id: candidate.id, telegramId: candidate.telegramId },
        text,
        { buttonText: 'Practice Now' }
      );

      if (success) {
        sentCount++;
      }
    }

    console.log(`[matchPing] Sent notifications to ${sentCount}/${candidates.length} users for seeker ${seekerName}`);
  } catch (err: any) {
    console.error('[matchPing] Error triggering notifications:', err?.message);
  }
}

export async function sendGlobalBroadcast(text: string, parseMode: 'HTML' | 'Markdown' = 'HTML') {
  if (!_bot) {
    throw new Error('Bot instance is not initialized yet');
  }

  const users = await prisma.user.findMany({
    where: {
      botBlocked: false,
    },
    select: { id: true, telegramId: true },
  });

  const miniAppUrl = appConfig.miniAppUrl || '';

  const results = await Promise.allSettled(
    users.map((u) => {
      const opts: any = { parse_mode: parseMode };
      if (miniAppUrl) {
        opts.reply_markup = {
          inline_keyboard: [[{ text: 'Open App', web_app: { url: miniAppUrl } }]],
        };
      }
      return _bot!.telegram.sendMessage(Number(u.telegramId), text, opts).catch(async (err: any) => {
        const msg = (err?.message || '').toLowerCase();
        const isBlocked =
          err?.code === 403 ||
          msg.includes('blocked') ||
          msg.includes('chat not found') ||
          msg.includes('user is deactivated');
        if (isBlocked) {
          await prisma.user.update({
            where: { id: u.id },
            data: { botBlocked: true },
          }).catch(() => {});
        }
        throw err;
      });
    })
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  const failed = results.filter((r) => r.status === 'rejected').length;

  return { total: users.length, succeeded, failed };
}
