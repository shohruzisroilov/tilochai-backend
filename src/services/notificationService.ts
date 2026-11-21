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

export const MAX_UNANSWERED_PINGS = 4;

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
  options?: {
    url?: string;
    counts?: boolean;
    buttonText?: string;
    showMuteButton?: boolean;
    silent?: boolean;
  }
): Promise<boolean> {
  if (!_bot) return false;

  const telegramId = user.telegramId ?? user.telegram_id;
  if (!telegramId) return false;

  const url = options?.url ?? appConfig.miniAppUrl;
  const counts = options?.counts ?? true;
  const buttonText = options?.buttonText ?? '🎙 Ilovani ochish';

  // Important engagement notifications (streaks, bonuses, active matches) alert with sound.
  // Gentle or late-night updates can specify silent: true.
  const telegramOpts: any = {
    parse_mode: 'HTML',
    disable_notification: options?.silent ?? false,
  };

  const keyboard: any[][] = [];
  if (url) {
    keyboard.push([{ text: buttonText, web_app: { url } }]);
  }
  // Keep notification clean and high-converting; only add mute button if explicitly requested
  if (options?.showMuteButton) {
    keyboard.push([{ text: "🔕 Bildirishnomalarni o'chirish", callback_data: 'mute_notifications' }]);
  }

  if (keyboard.length > 0) {
    telegramOpts.reply_markup = { inline_keyboard: keyboard };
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

export function getLevelLabel(level?: number): string {
  switch (level) {
    case 1: return 'Beginner (A1)';
    case 2: return 'Elementary (A2)';
    case 3: return 'Intermediate (B1)';
    case 4: return 'Upper-Intermediate (B2)';
    case 5: return 'Advanced (C1)';
    default: return 'Intermediate (B1)';
  }
}

/**
 * Disabled match ping spam: sending unrequested Telegram notifications to offline
 * users whenever someone searched for a partner was the #1 cause of users blocking the bot.
 */
export async function triggerMatchPingNotification(_seekerUserId: string, _seekerUser: any) {
  return;
}
