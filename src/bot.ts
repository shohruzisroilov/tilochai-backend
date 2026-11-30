import { Telegraf, Markup } from 'telegraf';
import { message } from 'telegraf/filters';
import { prisma } from './db/prisma.js';
import appConfig from './config/env.js';
import { getLeaderboard } from './services/leaderboardService.js';
import {
  savePendingReferral,
  buildReferralLink,
  generateReferralCode,
  getWeeklyTopReferrers,
  getUserWeeklyReferralStats,
} from './services/referralService.js';

const MINI_APP_URL = process.env.MINI_APP_URL;



const LEVEL_CODE: Record<number, string> = { 1: 'A1', 2: 'A2', 3: 'B1', 4: 'B2', 5: 'C1', 6: 'C2' };
const MEDALS = ['1.', '2.', '3.'];

// Bot matnlari o'zbekcha: botni hali ilovani ko'rmagan o'zbek o'quvchi ochadi. Ilova ichi
// inglizcha (A2) qoladi. Manba: tilochai-frontend/docs/marketing/matnlar.md §3.
const START_BUTTON = '🎙 Start speaking';

const WELCOME_TEXT =
  `<b>Ingliz tilini bilasiz. Endi gapiring.</b> 🎙\n\n` +
  `Tiloch sizni o'z darajangizdagi sherik bilan 1-ga-1 ovozli suhbatga ulaydi. Hech kim bo'lmasa — AI bilan gaplashasiz.\n\n` +
  `✅ <b>Kuniga 15 daqiqa bepul</b>\n` +
  `✅ IELTS Speaking savollari ichida\n` +
  `✅ Xato qilish mumkin — hamma mashq qilyapti\n\n` +
  `<i>You know English. Now speak it. Tap the button 👇</i>`;

const HOW_IT_WORKS_TEXT =
  `<b>Qanday ishlaydi</b>\n\n` +
  `1. Darajangizni tanlang (A1–C2).\n` +
  `2. "Find a partner" ni bosing — sizga mos sherik topamiz.\n` +
  `3. Gaplashing. Mavzu kerak bo'lsa, tayyor savollar bor.\n\n` +
  `Sherik yo'qmi? AI bilan mashq qiling.\n` +
  `Do'stingiz havolangiz orqali qo'shilsa, <b>ikkalangizga +15 daqiqa</b>.`;

function buildStartKeyboard(openUrl: string) {
  const rows: any[] = [];
  if (openUrl) {
    rows.push([Markup.button.webApp(START_BUTTON, openUrl)]);
  }
  rows.push([
    Markup.button.callback('Qanday ishlaydi?', 'how_it_works'),
    Markup.button.callback("Do'st taklif qilish", 'open_invite'),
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
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function buildLeaderboardMessage({ mostActive, topRated }: { mostActive: any[]; topRated: any[] }): string {
  const lines = ['<b>Top Speakers</b>'];

  lines.push('', '<b>Most practice time</b>');
  if (mostActive.length) {
    mostActive.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} - ` +
        `${formatTime(u.total_minutes || u.totalMinutes || 0)} · ${u.session_count || u.sessionCount} ${(u.session_count || u.sessionCount) === 1 ? 'talk' : 'talks'}`
      );
    });
  } else {
    lines.push('<i>No talks yet. Be the first!</i>');
  }

  lines.push('', '<b>Best rated</b>');
  if (topRated.length) {
    topRated.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} - ` +
        `${Number(u.avg_rating || u.avgRating || 0).toFixed(1)}★ · ${u.rating_count || u.ratingCount} ${(u.rating_count || u.ratingCount) === 1 ? 'review' : 'reviews'}`
      );
    });
  } else {
    lines.push('<i>No reviews yet.</i>');
  }

  lines.push('', 'Not on the list? Start speaking today.');

  return lines.join('\n');
}

function buildInviteMessage({ link, top, me }: { link: string | null; top: any[]; me: { count: number; rank: number | null } }): string {
  const lines = [
    '<b>Invite Friends</b>',
    '',
    "Havolangizni yuboring. Do'stingiz qo'shilsa, <b>ikkalangizga +15 daqiqa</b>.",
    '',
    '<b>This week</b>',
  ];

  if (top.length) {
    top.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)} - <b>${u.weekly_count || u.weeklyCount}</b> ${(u.weekly_count || u.weeklyCount) === 1 ? 'friend' : 'friends'}`
      );
    });
  } else {
    lines.push('<i>No invites yet. Be the first!</i>');
  }

  lines.push('', '<b>You</b>');
  if (me.count > 0) {
    lines.push(
      `<b>${me.count}</b> ${me.count === 1 ? 'friend' : 'friends'} · #${me.rank}`,
    );
  } else {
    lines.push('<i>0 friends this week.</i>', 'Send your link - it takes 10 seconds.');
  }

  if (link) {
    lines.push(
      '',
      '<b>Your link:</b>',
      link,
    );
  }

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

  // Asosiy (til ko'rsatilmagan) — o'zbekcha; inglizcha interfeysdagi foydalanuvchilarga 'en'.
  bot.telegram.setMyCommands([
    { command: 'start', description: 'Gaplashishni boshlash' },
    { command: 'top', description: 'Eng faol suhbatdoshlar' },
    { command: 'invite', description: "Do'st taklif qilish (+15 daqiqa)" },
    { command: 'mute', description: "Eslatmalarni o'chirish" },
    { command: 'unmute', description: 'Eslatmalarni yoqish' },
    { command: 'help', description: 'Yordam' },
  ]).catch(console.warn);
  bot.telegram.setMyCommands([
    { command: 'start', description: 'Start speaking' },
    { command: 'top', description: 'Top speakers' },
    { command: 'invite', description: 'Invite a friend (+15 min)' },
    { command: 'mute', description: 'Turn off reminders' },
    { command: 'unmute', description: 'Turn on reminders' },
    { command: 'help', description: 'Help' },
  ], { language_code: 'en' }).catch(console.warn);

  bot.telegram.setMyName('Tiloch - English Speaking').catch((err) => console.warn('[bot] setMyName:', err?.message || err));

  bot.telegram.setMyDescription(
    "Ingliz tilini bilasiz, lekin gapirishga qo'rqasizmi? 🎙\n\n" +
    "Tiloch sizni o'z darajangizdagi (A1–C2) jonli sherik bilan 1-ga-1 ovozli suhbatga ulaydi. Sherik bo'lmasa — AI suhbatdosh bilan gaplashing.\n\n" +
    "✅ Kuniga 15 daqiqa bepul\n✅ IELTS Speaking savol kartalari (Part 1, 2, 3)\n" +
    "✅ Qizlar uchun \"faqat qizlar bilan\" filtri\n✅ Hammasi Telegram ichida, yuklab olish shart emas\n\n" +
    "You know English. Now speak it.\n\n👇 \"Start\" ni bosing"
  ).catch(console.warn);
  bot.telegram.setMyDescription(
    "Know English but afraid to speak? 🎙\n\nTiloch connects you 1-on-1 with a live partner at your level (A1–C2). No one free? Talk with the AI partner.\n\n" +
    "✅ 15 free minutes every day\n✅ IELTS Speaking question cards\n✅ Girls-only option\n✅ All inside Telegram, nothing to install\n\n👇 Tap Start",
    'en'
  ).catch(console.warn);

  bot.telegram.setMyShortDescription(
    "Ingliz tilida gapirishni mashq qiling: darajangizdagi jonli sherik va AI bilan. Kuniga 15 daqiqa bepul."
  ).catch(console.warn);
  bot.telegram.setMyShortDescription(
    "Practice speaking English 1-on-1 with real people at your level, or with AI. 15 free minutes a day.",
    'en'
  ).catch(console.warn);

  if (MINI_APP_URL) {
    bot.telegram.setChatMenuButton({
      menuButton: {
        type: 'web_app',
        text: 'Start speaking',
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
        text: 'Start speaking',
        web_app: { url: openUrl }
      }).catch(console.warn);
    }

    ctx.replyWithHTML(
      WELCOME_TEXT,
      buildStartKeyboard(openUrl)
    );
  });

  bot.command('top', async (ctx) => {
    try {
      const data = await getLeaderboard();
      const text = buildLeaderboardMessage(data);
      ctx.replyWithHTML(
        text,
        MINI_APP_URL
          ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
          : {}
      );
    } catch (err) {
      console.error('Error building leaderboard:', err);
      ctx.reply('Sorry, this does not work now. Please try again later.');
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

      const [link, top, me] = await Promise.all([
        code ? buildReferralLink(code) : Promise.resolve(null),
        getWeeklyTopReferrers(3),
        user ? getUserWeeklyReferralStats(user.id) : Promise.resolve({ count: 0, rank: null }),
      ]);

      const text = buildInviteMessage({ link, top, me });
      ctx.replyWithHTML(
        text,
        MINI_APP_URL
          ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
          : {}
      );
    } catch (err) {
      console.error('Error building invite contest:', err);
      ctx.reply('Something went wrong. Please try again.');
    }
  }

  bot.command('invite', sendInviteReply);

  bot.action('open_invite', async (ctx) => {
    await ctx.answerCbQuery();
    return sendInviteReply(ctx);
  });

  bot.action('how_it_works', async (ctx) => {
    await ctx.answerCbQuery();
    return ctx.replyWithHTML(
      HOW_IT_WORKS_TEXT,
      MINI_APP_URL
        ? Markup.inlineKeyboard([[Markup.button.webApp(START_BUTTON, MINI_APP_URL)]])
        : {}
    );
  });

  bot.action('check_subscription', async (ctx) => {
    await ctx.answerCbQuery();
    const telegramId = ctx.from?.id;
    if (!telegramId) return;

    prisma.user.updateMany({
      where: { telegramId: BigInt(telegramId) },
      data: { botBlocked: false },
    }).catch((err: any) => console.error('Error unblocking user after subscription check:', err));

    const openUrl = MINI_APP_URL || '';
    const buttons = openUrl
      ? [[Markup.button.webApp(START_BUTTON, openUrl)]]
      : [];

    if (openUrl) {
      ctx.setChatMenuButton({
        type: 'web_app',
        text: 'Start speaking',
        web_app: { url: openUrl }
      }).catch(console.warn);
    }

    return ctx.replyWithHTML(
      `<b>Thank you!</b>\n\n${WELCOME_TEXT}`,
      buttons.length
        ? Markup.inlineKeyboard(buttons)
        : {}
    );
  });

  bot.command('mute', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: false, matchPingsEnabled: false },
      }).catch(console.error);
    }
    await ctx.reply(
      "🔕 Notifications off. Send /unmute to turn them back on."
    );
  });

  bot.command('unmute', async (ctx) => {
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: true, matchPingsEnabled: true },
      }).catch(console.error);
    }
    await ctx.reply("🔔 Notifications turned on!");
  });

  bot.action('mute_notifications', async (ctx) => {
    await ctx.answerCbQuery("Notifications muted");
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
          [{ text: '🔔 Turn back on', callback_data: 'unmute_notifications' }],
        ],
      });
    } catch {}
    await ctx.reply(
      "🔕 Notifications off. Send /unmute to turn them back on."
    );
  });

  bot.action('unmute_notifications', async (ctx) => {
    await ctx.answerCbQuery('Notifications enabled');
    const telegramId = ctx.from?.id;
    if (telegramId) {
      await prisma.user.updateMany({
        where: { telegramId: BigInt(telegramId) },
        data: { remindersEnabled: true },
      }).catch(console.error);
    }
    try {
      await ctx.editMessageReplyMarkup({
        inline_keyboard: [
          [{ text: "🔕 Mute notifications", callback_data: 'mute_notifications' }],
        ],
      });
    } catch {}
    await ctx.reply('🔔 Notifications turned on!');
  });

  bot.action(/^friend_(accept|decline):([0-9a-f-]{36})$/i, async (ctx) => {
    const match = ctx.match as RegExpExecArray;
    const action = match[1] as 'accept' | 'decline';
    const friendshipId = match[2];
    const telegramId = ctx.from?.id;

    if (!telegramId) {
      await ctx.answerCbQuery('Please open the app.');
      return;
    }

    const user = await prisma.user.findUnique({
      where: { telegramId: BigInt(telegramId) },
      select: { id: true, displayName: true, username: true },
    });
    const friendship = await prisma.friendship.findUnique({ where: { id: friendshipId } });

    if (!user || !friendship || friendship.addresseeId !== user.id) {
      await ctx.answerCbQuery('Request not found.');
      return;
    }
    if (friendship.status !== 'pending') {
      await ctx.answerCbQuery(friendship.status === 'accepted' ? 'Already accepted!' : 'Already handled.');
      try { await ctx.editMessageReplyMarkup({ inline_keyboard: [] }); } catch {}
      return;
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    await prisma.friendship.update({
      where: { id: friendshipId },
      data: { status: nextStatus },
    });

    await ctx.answerCbQuery(action === 'accept' ? 'Added to Speaking Friends!' : 'Declined');
    try {
      await ctx.editMessageText(
        action === 'accept'
          ? '🤝 <b>Speaking Friend added!</b>\n\nYou can now message or call each other inside Tiloch.'
          : 'Request declined.',
        {
          parse_mode: 'HTML',
          reply_markup: action === 'accept' && MINI_APP_URL
            ? { inline_keyboard: [[{ text: '💬 Open Friends', web_app: { url: `${MINI_APP_URL}${MINI_APP_URL.includes('?') ? '&' : '?'}startapp=friend_${friendship.requesterId}` } }]] }
            : { inline_keyboard: [] },
        }
      );
    } catch {}
  });

  bot.help((ctx) => {
    ctx.replyWithHTML(
      `${HOW_IT_WORKS_TEXT}\n\n` +
      `<b>Commands</b>\n` +
      `/start - Open Tiloch\n` +
      `/top - Top speakers\n` +
      `/invite - Invite a friend\n` +
      `/mute - Stop notifications\n` +
      `/unmute - Get notifications`,
      buildStartKeyboard(MINI_APP_URL || '')
    );
  });

  // Friendly fallback when a user sends plain text instead of tapping a button
  bot.on(message('text'), async (ctx) => {
    const text = ctx.message.text?.trim() || '';
    if (text.startsWith('/')) return;
    await ctx.replyWithHTML(
      `Ready for a real English conversation?\n\nTap <b>Speak Now</b> below.`,
      buildStartKeyboard(MINI_APP_URL || '')
    );
  });

  return bot;
}
