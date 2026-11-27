import { Telegraf, Markup } from 'telegraf';
import { message } from 'telegraf/filters';
import { Prisma } from '@prisma/client';
import { prisma } from './db/prisma.js';
import { STAR_PLANS } from './config/premiumPlans.js';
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

const WELCOME_TEXT =
  `<b>Tiloch AI — English Speaking Practice</b> 🎙🇬🇧\n\n` +
  `🇺🇿 <b>O‘zbekcha:</b>\n` +
  `1️⃣ Pastdagi <b>“Suhbatni boshlash”</b> tugmasini bosing\n` +
  `2️⃣ Ingliz tili darajangizni tanlang (A1–C2)\n` +
  `3️⃣ Jonli sherik bilan gaplashing yoki Shorts ko‘ring (kuniga 15 daqiqa bepul!)\n\n` +
  `🇬🇧 <b>English:</b>\n` +
  `Tap <b>“Open App”</b> below to choose your level, match with real speaking partners, or watch English Shorts daily.`;

const HOW_IT_WORKS_TEXT =
  `<b>❓ Qanday ishlaydi? / How it works</b>\n\n` +
  `🎙 <b>Jonli suhbat:</b> Ilovani oching → “Start Speaking” ni bosing → sizga mos sherik topiladi.\n` +
  `🎬 <b>English Shorts:</b> Darajangizga mos qisqa inglizcha videolarni tomosha qiling.\n` +
  `🎁 <b>Bepul vaqt:</b> Har kuni 15 daqiqa bepul. Do‘st chaqirsangiz har biri uchun +15 daqiqa bonus olasiz!\n\n` +
  `<i>Tap “Open App” below to start in 10 seconds 👇</i>`;

function buildStartKeyboard(openUrl: string) {
  const rows: any[] = [];
  if (openUrl) {
    rows.push([Markup.button.webApp('🎙 Suhbatni boshlash / Open App', openUrl)]);
  }
  rows.push([
    Markup.button.callback('❓ Qanday ishlaydi? / Guide', 'how_it_works'),
    Markup.button.callback('🎁 +15 min Bonus', 'open_invite'),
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
  const lines = ['<b>Top Users</b>'];

  lines.push('', '<b>Most practice time</b>');
  if (mostActive.length) {
    mostActive.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} — ` +
        `${formatTime(u.total_minutes || u.totalMinutes || 0)} · ${u.session_count || u.sessionCount} ${(u.session_count || u.sessionCount) === 1 ? 'talk' : 'talks'}`
      );
    });
  } else {
    lines.push('<i>No talks yet. Be the first!</i>');
  }

  lines.push('', '<b>Best partners</b>');
  if (topRated.length) {
    topRated.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)}${levelTag(u.level)} — ` +
        `${Number(u.avg_rating || u.avgRating || 0).toFixed(1)}★ · from ${u.rating_count || u.ratingCount} ${(u.rating_count || u.ratingCount) === 1 ? 'person' : 'people'}`
      );
    });
  } else {
    lines.push('<i>Nobody has stars yet.</i>');
  }

  lines.push('', 'Your name is not here?', 'Talk today and come up');

  return lines.join('\n');
}

function buildInviteMessage({ link, top, me }: { link: string | null; top: any[]; me: { count: number; rank: number | null } }): string {
  const lines = [
    '<b>Invite Friends</b>',
    '',
    'Invite friends this week. The best one gets a gift!',
    '',
    '<b>Best this week</b>',
  ];

  if (top.length) {
    top.forEach((u, i) => {
      lines.push(
        `${rankLabel(i)} ${userName(u)} — <b>${u.weekly_count || u.weeklyCount}</b> ${(u.weekly_count || u.weeklyCount) === 1 ? 'friend' : 'friends'}`
      );
    });
  } else {
    lines.push('<i>Nobody yet. Be the first!</i>');
  }

  lines.push('', '<b>You this week</b>');
  if (me.count > 0) {
    lines.push(
      `<b>${me.count}</b> ${me.count === 1 ? 'friend' : 'friends'} · you are <b>#${me.rank}</b>`,
      me.rank === 1
        ? 'You are first! Do not stop'
        : 'One more friend and you go up'
    );
  } else {
    lines.push('<i>Zero friends this week.</i>', 'Send your link to 1 friend — it takes 10 seconds.');
  }

  if (link) {
    lines.push(
      '',
      '<b>Your link:</b>',
      link,
      '',
      'Send it to your friends and practice English together for free!'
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

  bot.telegram.setMyCommands([
    { command: 'start', description: 'Open app & start speaking' },
    { command: 'top', description: 'Top learners leaderboard' },
    { command: 'invite', description: 'Invite friends, earn bonus minutes' },
    { command: 'mute', description: 'Turn off notifications' },
    { command: 'unmute', description: 'Turn on notifications' },
    { command: 'help', description: 'Help & commands' },
  ]).catch(console.warn);

  bot.telegram.setMyName('Tiloch AI — Speaking Practice').catch(console.warn);

  bot.telegram.setMyDescription(
    'Practice English daily with real speaking partners. Boost your fluency in just 5 minutes a day! 🎙🇬🇧'
  ).catch(console.warn);

  bot.telegram.setMyShortDescription(
    'Practice English daily with real partners. Boost your speaking fluency! 🎙🇬🇧'
  ).catch(console.warn);

  if (MINI_APP_URL) {
    bot.telegram.setChatMenuButton({
      menuButton: {
        type: 'web_app',
        text: '🎙 Start',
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
        text: '🎙 Start',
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
          ? Markup.inlineKeyboard([[Markup.button.webApp('Open', MINI_APP_URL)]])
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
          ? Markup.inlineKeyboard([[Markup.button.webApp('🎙 Suhbatni boshlash / Open App', MINI_APP_URL)]])
          : {}
      );
    } catch (err) {
      console.error('Error building invite contest:', err);
      ctx.reply('Sorry, this does not work now. Please try again later.');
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
        ? Markup.inlineKeyboard([[Markup.button.webApp('🎙 Suhbatni boshlash / Open App', MINI_APP_URL)]])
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
      ? [[Markup.button.webApp('Open', openUrl)]]
      : [];

    if (openUrl) {
      ctx.setChatMenuButton({
        type: 'web_app',
        text: 'Open',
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
      "🔕 Notifications turned off.\n\nWe won't disturb you with reminders. Send /unmute anytime to turn them back on."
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
      "🔕 Notifications turned off.\nYou will not receive automated reminders. Send /unmute anytime to turn them back on."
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

  bot.help((ctx) => {
    ctx.replyWithHTML(
      `${HOW_IT_WORKS_TEXT}\n\n` +
      `<b>Buyruqlar / Commands:</b>\n` +
      `/start — Ilovani ochish / Open app\n` +
      `/top — Eng faollar / Leaderboard\n` +
      `/invite — Do‘st chaqirish / Invite friends (+15 min)\n` +
      `/mute — Eslatmalarni o‘chirish / Mute\n` +
      `/unmute — Eslatmalarni yoqish / Unmute`,
      buildStartKeyboard(MINI_APP_URL || '')
    );
  });

  bot.on('pre_checkout_query', async (ctx) => {
    try {
      await ctx.answerPreCheckoutQuery(false, 'Suhbatdosh is 100% free! All features are unlocked with no payment required.');
    } catch (err) {
      console.error('pre_checkout_query error:', err);
    }
  });



  bot.on(message('successful_payment'), async (ctx) => {
    const sp = ctx.message.successful_payment;
    const payload = sp?.invoice_payload || '';
    const m = /^prem:(\d+):([0-9a-fA-F-]{36})$/.exec(payload);
    if (!m) {
      console.warn('successful_payment: unknown payload:', payload);
      return;
    }
    const months = parseInt(m[1], 10);
    const userId = m[2];
    const chargeId = sp?.telegram_payment_charge_id;
    const stars = sp?.total_amount ?? 0;

    if (!chargeId) {
      console.error('successful_payment: missing charge_id', payload);
      await ctx.reply('We got your payment, but Premium is not on yet. Please write to @Shohruz_Isroilov.');
      return;
    }

    try {
      const existingPayment = await prisma.payment.findUnique({
        where: { chargeId },
      });

      if (existingPayment) {
        console.warn('successful_payment: duplicate payment ignored:', chargeId);
        return;
      }

      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.payment.create({
          data: {
            chargeId,
            userId,
            telegramId: ctx.from?.id ? BigInt(ctx.from.id) : null,
            months,
            stars,
            payload,
          },
        });

        await tx.$executeRaw`
          UPDATE users SET
             is_premium = true,
             premium_until = GREATEST(COALESCE(premium_until, now()), now()) + (${months} || ' months')::interval
           WHERE id = ${userId}::uuid
        `;
      });

      await ctx.replyWithHTML(
        `<b>Premium is on!</b>\n\n` +
        `For ${months} ${months === 1 ? 'month' : 'months'} you can:\n` +
        `• talk with no daily limit\n\n` +
        `Thank you!`
      );
    } catch (err) {
      console.error('Premium grant (payment) error:', { chargeId, userId, months }, err);
      await ctx.reply('We got your payment, but Premium is not on yet. Please write to @Shohruz_Isroilov.');
    }
  });

  // Friendly fallback when a user sends plain text instead of tapping a button
  bot.on(message('text'), async (ctx) => {
    const text = ctx.message.text?.trim() || '';
    if (text.startsWith('/')) return;
    await ctx.replyWithHTML(
      `👋 Ilovani ochish uchun pastdagi <b>“Suhbatni boshlash”</b> tugmasini bosing (yoki /help ni tanlang).\n\n` +
      `<i>Tap “Open App” below to start practicing!</i>`,
      buildStartKeyboard(MINI_APP_URL || '')
    );
  });

  return bot;
}
