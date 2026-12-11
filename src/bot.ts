import { Telegraf, Markup } from 'telegraf';
import { message } from 'telegraf/filters';
import { prisma } from './db/prisma.js';
import { getLeaderboard } from './services/leaderboardService.js';
import { emitToUser, isUserSocketOnline } from './services/socketService.js';
import { deliver } from './services/notificationService.js';
import {
  savePendingReferral,
  buildReferralLink,
  generateReferralCode,
} from './services/referralService.js';

const MINI_APP_URL = process.env.MINI_APP_URL;



const LEVEL_CODE: Record<number, string> = { 1: 'A1', 2: 'A2', 3: 'B1', 4: 'B2', 5: 'C1', 6: 'C2' };
const MEDALS = ['1.', '2.', '3.'];

// Bot matnlari ingliz tilida, ilova bilan bir xil (egasi qarori, 2026-12-01). Qoidalar
// frontend src/i18n/translations.ts boshida: qisqa, A1–A2 so'zlar, funksiya emas odamga
// qaratilgan — gapirishdan qo'rqqan o'quvchini tinchlantiradi va bitta keyingi qadamni aytadi.
const START_BUTTON = '🎙 Start speaking free';

const WELCOME_TEXT =
  `<b>Practice speaking English with real people.</b> 🎙\n\n` +
  `Tiloch matches you with a live 1-on-1 partner at your level — from A1 to C2.\n\n` +
  `✅ <b>Live 1-on-1 conversations</b>\n` +
  `✅ <b>Partners at your level</b> (A1–C2)\n` +
  `✅ <b>Free to start</b> — no download needed\n\n` +
  `Tap below and find your speaking partner 👇`;

const HOW_IT_WORKS_TEXT =
  `<b>How Tiloch works</b>\n\n` +
  `1️⃣ Pick your level (from A1 Beginner to C2).\n` +
  `2️⃣ Tap <b>“Find a partner”</b> — Tiloch matches you with a live partner at your level.\n` +
  `3️⃣ Start a live 1-on-1 conversation! Topic cards and IELTS questions sit right on your screen.\n\n` +
  `🎁 Invite a friend — <b>you both get +15 free minutes!</b>`;

function buildStartKeyboard(openUrl: string) {
  const rows: any[] = [];
  if (openUrl) {
    rows.push([Markup.button.webApp(START_BUTTON, openUrl)]);
  }
  rows.push([
    Markup.button.callback('How it works', 'how_it_works'),
    Markup.button.callback('Invite a friend', 'open_invite'),
  ]);
  return Markup.inlineKeyboard(rows);
}

function escapeHtml(str: any): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function rankLabel(i: number): string {
  return MEDALS[i] || `${i + 1}.`;
}

function userName(row: any): string {
  return escapeHtml(row.display_name || row.displayName || row.username || 'Anonymous');
}

function levelTag(level: number): string {
  const code = LEVEL_CODE[level];
  return code ? ` <i>${code}</i>` : '';
}

function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

function buildLeaderboardMessage({ mostActive, topRated }: { mostActive: any[]; topRated: any[] }): string {
  const lines = ['<b>🏆 Top English Speakers</b>'];

  lines.push('', '<b>Most practice</b>');
  if (mostActive.length) {
    mostActive.forEach((u, i) => {
      const talks = Number(u.session_count || u.sessionCount || 0);
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} — ` +
        `${formatTime(u.total_minutes || u.totalMinutes || 0)} · ${talks} ${talks === 1 ? 'talk' : 'talks'}`
      );
    });
  } else {
    lines.push('<i>No talks yet today. Be the first!</i>');
  }

  lines.push('', '<b>Best rated</b>');
  if (topRated.length) {
    topRated.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} — ` +
        `👍 ${Number(u.good_count || 0)} · 👎 ${Number(u.bad_count || 0)}`
      );
    });
  } else {
    lines.push('<i>No ratings yet.</i>');
  }

  lines.push('', 'Not on the list? One short call today puts you here!');

  return lines.join('\n');
}

// Haftalik taklif tanlovi olib tashlangan (sovrinsiz reyting motivatsiya bermasdi):
// xabar faqat nima berilishini va havolani aytadi.
function buildInviteMessage(link: string | null): string {
  const lines = [
    '<b>Speak more for free — invite a friend! 🎁</b>',
    '',
    'Practicing with a friend is way more fun. Send your link — when they join, <b>you both get +15 free minutes</b>!',
  ];
  if (link) lines.push('', '<b>Your personal link:</b>', link);
  return lines.join('\n');
}

export function createBot(): Telegraf | null {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    console.warn('TELEGRAM_BOT_TOKEN topilmadi — bot ishlamaydi');
    return null;
  }

  if (!MINI_APP_URL) {
    console.warn('MINI_APP_URL topilmadi — bot tugmasi ko\'rsatilmaydi');
  }

  const bot = new Telegraf(token);

  // Hamma uchun inglizcha. Ilgari asosiy til o'zbekcha, 'en' alohida edi: ikkalasi ham
  // (asosiy va 'en') bir xil inglizcha matn bilan yangilanadi, eski o'zbekcha qolmasin.
  const COMMANDS = [
    { command: 'start', description: 'Start speaking English for free' },
    { command: 'top', description: 'See top speakers' },
    { command: 'invite', description: 'Get +15 free minutes' },
    { command: 'mute', description: 'Turn off reminders' },
    { command: 'unmute', description: 'Turn on reminders' },
    { command: 'help', description: 'How Tiloch works' },
  ];
  const BOT_NAME = 'Tiloch - Speaking Practice';
  const DESCRIPTION =
    '🎙 Practice speaking English with real people.\n\n' +
    'Tiloch matches you with a live partner at your level — from A1 to C2.\n\n' +
    '✅ Live 1-on-1 conversations\n' +
    '✅ Partners at your level\n' +
    '✅ Free to start — no download needed\n\n' +
    'Tap "Start" and find your speaking partner 👇\n\n' +
    // Telegram bot ToS maxfiylik siyosatini talab qiladi; tavsif bot profilida hamma ko'radigan joy.
    'Privacy: https://tilochai.vercel.app/privacy';
  const SHORT_DESCRIPTION =
    'Speak English live 1-on-1 with real people at your level (A1–C2). Start for free!';

  bot.telegram.setMyCommands(COMMANDS).catch(console.warn);
  bot.telegram.setMyCommands(COMMANDS, { language_code: 'en' }).catch(console.warn);

  bot.telegram.setMyName(BOT_NAME).catch((err) => console.warn('[bot] setMyName:', err?.message || err));
  bot.telegram.setMyName(BOT_NAME, 'en').catch((err) => console.warn('[bot] setMyName(en):', err?.message || err));

  bot.telegram.setMyDescription(DESCRIPTION).catch(console.warn);
  bot.telegram.setMyDescription(DESCRIPTION, 'en').catch(console.warn);

  bot.telegram.setMyShortDescription(SHORT_DESCRIPTION).catch(console.warn);
  bot.telegram.setMyShortDescription(SHORT_DESCRIPTION, 'en').catch(console.warn);

  if (MINI_APP_URL) {
    bot.telegram.setChatMenuButton({
      menuButton: {
        type: 'web_app',
        text: '🎙 Speak',
        web_app: { url: MINI_APP_URL },
      },
    }).catch(console.warn);
  }

  bot.on('my_chat_member', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (!telegramId) return;

    const newStatus = ctx.myChatMember?.new_chat_member?.status;
    const isBlocked = newStatus === 'kicked' || newStatus === 'left';

    prisma.user
      .updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { botBlocked: isBlocked },
      })
      .catch((err: any) => console.error('Error updating botBlocked on my_chat_member event:', err));
  });

  bot.start(async (ctx) => {
    const telegramId = ctx.from?.id;

    if (telegramId) {
      prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { botBlocked: false },
      }).catch((err: any) => console.error('Error unblocking user on /start:', err));
    }

    const rawPayload = (ctx.startPayload || '').trim();
    const payload = /^[A-Za-z0-9_-]{1,64}$/.test(rawPayload) ? rawPayload : '';
    if (telegramId && payload) {
      savePendingReferral(telegramId, payload).catch(() => {});
    }

    const openUrl = MINI_APP_URL && payload
      ? `${MINI_APP_URL}${MINI_APP_URL.includes('?') ? '&' : '?'}ref=${encodeURIComponent(payload)}`
      : (MINI_APP_URL || '');

    if (MINI_APP_URL) {
      ctx.setChatMenuButton({
        type: 'web_app',
        text: '🎙 Speak',
        web_app: { url: openUrl }
      }).catch(console.warn);
    }

    ctx.replyWithHTML(
      WELCOME_TEXT,
      buildStartKeyboard(openUrl)
    ).catch(() => {});
  });

  bot.command('top', async (ctx) => {
    try {
      const data = await getLeaderboard();
      const text = buildLeaderboardMessage(data);
      await ctx.replyWithHTML(
        text,
        MINI_APP_URL
          ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
          : {}
      ).catch(() => {});
    } catch (err) {
      console.error('Error building leaderboard:', err);
      await ctx.reply('Sorry, this is not working right now. Please try again later.').catch(() => {});
    }
  });

  async function sendInviteReply(ctx: any) {
    const telegramId = ctx.from?.id;
    try {
      let user: any = null;
      if (telegramId) {
        user = await prisma.user.findUnique({
          where: { telegramId: BigInt(telegramId) },
        });
      }

      let code = user?.referralCode || null;
      if (user && !code) {
        code = generateReferralCode();
        await prisma.user.update({
          where: { id: user.id },
          data: { referralCode: code },
        }).catch(() => {});
      }

      const link = code ? await buildReferralLink(code) : null;
      const text = buildInviteMessage(link);
      await ctx.replyWithHTML(
        text,
        MINI_APP_URL
          ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
          : {}
      ).catch(() => {});
    } catch (err) {
      console.error('Error building invite contest:', err);
      await ctx.reply('Something went wrong. Please try again.').catch(() => {});
    }
  }

  bot.command('invite', sendInviteReply);

  bot.action('open_invite', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    return sendInviteReply(ctx);
  });

  bot.action('how_it_works', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    return ctx.replyWithHTML(
      HOW_IT_WORKS_TEXT,
      MINI_APP_URL
        ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
        : {}
    ).catch(() => {});
  });

  bot.command('mute', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: false, matchPingsEnabled: false },
      }).catch(console.error);
    }
    await ctx.reply('🔕 Reminders are off. Send /unmute to turn them on again.').catch(() => {});
  });

  bot.command('unmute', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: true, matchPingsEnabled: true },
      }).catch(console.error);
    }
    await ctx.reply('🔔 Reminders are on!').catch(() => {});
  });

  bot.action('mute_notifications', async (ctx) => {
    await ctx.answerCbQuery('Reminders are off').catch(() => {});
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: false, matchPingsEnabled: false },
      }).catch(console.error);
    }
    try {
      await ctx.editMessageReplyMarkup({
        inline_keyboard: [
          [{ text: '🔔 Turn on again', callback_data: 'unmute_notifications' }],
        ],
      });
    } catch {}
    await ctx.reply('🔕 Reminders are off. Send /unmute to turn them on again.').catch(() => {});
  });

  bot.action('unmute_notifications', async (ctx) => {
    await ctx.answerCbQuery('Reminders are on').catch(() => {});
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: true, matchPingsEnabled: true },
      }).catch(console.error);
    }
    try {
      await ctx.editMessageReplyMarkup({
        inline_keyboard: [
          [{ text: '🔕 Turn off reminders', callback_data: 'mute_notifications' }],
        ],
      });
    } catch {}
    await ctx.reply('🔔 Reminders are on!').catch(() => {});
  });

  bot.action(/^friend_(accept|decline):([0-9a-f-]{36})$/i, async (ctx) => {
    const match = ctx.match as RegExpExecArray;
    const action = match[1] as 'accept' | 'decline';
    const friendshipId = match[2];
    const telegramId = ctx.from?.id;

    if (!telegramId) {
      await ctx.answerCbQuery('Please open the app.').catch(() => {});
      return;
    }

    const user = await prisma.user.findUnique({
      where: { telegramId: BigInt(telegramId) },
      select: { id: true, displayName: true, username: true },
    });
    const friendship = await prisma.friendship.findUnique({ where: { id: friendshipId } });

    if (!user || !friendship || friendship.addresseeId !== user.id) {
      await ctx.answerCbQuery('Request not found.').catch(() => {});
      return;
    }
    if (friendship.status !== 'pending') {
      await ctx.answerCbQuery(friendship.status === 'accepted' ? 'You are already friends!' : 'This request is already closed.').catch(() => {});
      try { await ctx.editMessageReplyMarkup({ inline_keyboard: [] }); } catch {}
      return;
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    await prisma.friendship.update({
      where: { id: friendshipId },
      data: { status: nextStatus },
    });

    if (action === 'accept') {
      const myName = user.displayName || user.username || 'Your partner';
      emitToUser(friendship.requesterId, 'friend_accepted', {
        friendshipId: friendship.id,
        userId: user.id,
        displayName: myName,
      });

      const requester = await prisma.user.findUnique({
        where: { id: friendship.requesterId },
        select: { id: true, telegramId: true, botBlocked: true, remindersEnabled: true },
      }).catch(() => null);

      if (requester?.telegramId && !requester.botBlocked && requester.remindersEnabled !== false && !isUserSocketOnline(requester.id)) {
        const friendUrl = MINI_APP_URL
          ? `${MINI_APP_URL}${MINI_APP_URL.includes('?') ? '&' : '?'}startapp=${encodeURIComponent(`friend_${user.id}`)}`
          : undefined;
        deliver(
          { id: requester.id, telegramId: requester.telegramId },
          `🤝 <b>${escapeHtml(myName)}</b> accepted your friend request!`,
          {
            url: friendUrl,
            buttonText: '💬 Say hi',
            counts: false,
          }
        ).catch(() => {});
      }
    }

    await ctx.answerCbQuery(action === 'accept' ? 'Friend added!' : 'Declined').catch(() => {});
    try {
      await ctx.editMessageText(
        action === 'accept'
          ? '🤝 <b>You are friends now!</b>\n\nYou can write and call each other in Tiloch.'
          : 'Request declined.',
        {
          parse_mode: 'HTML',
          reply_markup: action === 'accept' && MINI_APP_URL
            ? { inline_keyboard: [[{ text: '💬 Open friends', web_app: { url: `${MINI_APP_URL}${MINI_APP_URL.includes('?') ? '&' : '?'}startapp=friend_${friendship.requesterId}` } }]] }
            : { inline_keyboard: [] },
        }
      );
    } catch {}
  });

  bot.help((ctx) => {
    ctx.replyWithHTML(
      `${HOW_IT_WORKS_TEXT}\n\n` +
      `<b>Commands</b>\n` +
      `/start — Open Tiloch\n` +
      `/top — Top speakers\n` +
      `/invite — Invite a friend\n` +
      `/mute — Turn off reminders\n` +
      `/unmute — Turn on reminders`,
      buildStartKeyboard(MINI_APP_URL || '')
    ).catch(() => {});
  });

  // Friendly fallback when a user sends plain text instead of tapping a button
  bot.on(message('text'), async (ctx) => {
    const text = ctx.message.text?.trim() || '';
    if (text.startsWith('/')) return;
    await ctx.replyWithHTML(
      `Ready to practice speaking English with real people? 🎙\n\nTap <b>${START_BUTTON}</b> below and find your speaking partner!`,
      buildStartKeyboard(MINI_APP_URL || '')
    ).catch(() => {});
  });

  return bot;
}
