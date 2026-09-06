import { prisma } from '../db/prisma.js';
import appConfig from './../config/env.js';
import { getBot } from './notificationService.js';

/**
 * Throttled, resumable-shaped global broadcast.
 *
 * The previous implementation loaded every user into memory and handed the whole list
 * to `Promise.allSettled`, firing one sendMessage per user simultaneously. Telegram
 * accepts roughly 30 messages a second to distinct chats; a few thousand at once earns
 * a wall of 429s, and sustained abuse gets the bot itself limited. The admin request
 * also stayed open for the entire run, so the panel's HTTP client timed out long
 * before the send finished and the operator never learned what happened.
 *
 * So: the send is a background job with a progress endpoint, users are read in pages
 * rather than all at once, and the pace is capped below Telegram's ceiling. `retry_after`
 * from Telegram is honoured rather than counted as a failure.
 */

/** Telegram's documented bulk ceiling is ~30/s. Sitting under it leaves room for the
 *  match pings and engagement nudges that share the same bot. */
const MESSAGES_PER_SECOND = 20;
const BATCH_PAUSE_MS = 1000;
const PAGE_SIZE = 500;

/** How long a finished job stays readable by the panel before it is cleared. */
const RESULT_TTL_MS = 30 * 60 * 1000;

export type BroadcastState = 'running' | 'completed' | 'failed';

export interface BroadcastJob {
  id: string;
  state: BroadcastState;
  total: number;
  processed: number;
  succeeded: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

let current: BroadcastJob | null = null;

export function getBroadcastJob(): BroadcastJob | null {
  if (
    current &&
    current.state !== 'running' &&
    current.finishedAt &&
    Date.now() - new Date(current.finishedAt).getTime() > RESULT_TTL_MS
  ) {
    current = null;
  }
  return current;
}

export function isBroadcastRunning(): boolean {
  return current?.state === 'running';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isBlockedError(err: any): boolean {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.code === 403 ||
    err?.response?.error_code === 403 ||
    msg.includes('blocked') ||
    msg.includes('chat not found') ||
    msg.includes('user is deactivated')
  );
}

/** Seconds Telegram asked us to wait, if this failure was a rate limit. */
function retryAfterSeconds(err: any): number | null {
  const code = err?.response?.error_code ?? err?.code;
  if (code !== 429) return null;
  const after = err?.response?.parameters?.retry_after;
  return Number.isFinite(after) ? Number(after) : 5;
}

/**
 * Starts a broadcast and returns immediately.
 *
 * Throws if one is already running — two concurrent broadcasts would double every
 * message and race each other into Telegram's rate limiter.
 */
export async function startGlobalBroadcast(
  text: string,
  parseMode: 'HTML' | 'Markdown' = 'HTML'
): Promise<BroadcastJob> {
  if (!getBot()) throw new Error('Bot instance is not initialized yet');
  if (isBroadcastRunning()) throw new Error('A broadcast is already running');

  const total = await prisma.user.count({ where: { botBlocked: false } });

  const job: BroadcastJob = {
    id: `bc_${Date.now().toString(36)}`,
    state: 'running',
    total,
    processed: 0,
    succeeded: 0,
    failed: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
  };
  current = job;

  // Deliberately not awaited: the caller answers 202 and the panel polls for progress.
  void run(job, text, parseMode);

  return job;
}

async function run(job: BroadcastJob, text: string, parseMode: 'HTML' | 'Markdown') {
  const bot = getBot();
  if (!bot) {
    job.state = 'failed';
    job.error = 'Bot instance is not available';
    job.finishedAt = new Date().toISOString();
    return;
  }

  const miniAppUrl = appConfig.miniAppUrl || '';
  const opts: any = { parse_mode: parseMode };
  if (miniAppUrl) {
    opts.reply_markup = {
      inline_keyboard: [[{ text: 'Open App', web_app: { url: miniAppUrl } }]],
    };
  }

  /**
   * Delivers to one user and records exactly one outcome.
   *
   * Every path through here increments `processed` once and exactly one of
   * `succeeded` / `failed`, so the panel's progress bar can never overshoot its total.
   */
  const sendOne = async (u: { id: string; telegramId: bigint | null }): Promise<void> => {
    if (!u.telegramId) {
      job.failed += 1;
      job.processed += 1;
      return;
    }

    const chatId = Number(u.telegramId);

    try {
      await bot.telegram.sendMessage(chatId, text, opts);
      job.succeeded += 1;
    } catch (err: any) {
      const wait = retryAfterSeconds(err);

      if (wait !== null) {
        // One retry after the window Telegram asked for. A second 429 means the bot is
        // limited harder than this pace can fix; record it and move on.
        await sleep((wait + 1) * 1000);
        try {
          await bot.telegram.sendMessage(chatId, text, opts);
          job.succeeded += 1;
        } catch {
          job.failed += 1;
        }
      } else {
        if (isBlockedError(err)) {
          // Stop paying for this chat on every future broadcast.
          await prisma.user
            .update({ where: { id: u.id }, data: { botBlocked: true } })
            .catch(() => {});
        }
        job.failed += 1;
      }
    } finally {
      job.processed += 1;
    }
  };

  try {
    // Keyset pagination on id. OFFSET would re-scan a growing prefix on every page,
    // and rows shifting mid-run (a new signup, a user who blocks the bot) would make
    // it skip or repeat people.
    let cursor: string | null = null;

    for (;;) {
      const page: Array<{ id: string; telegramId: bigint | null }> = await prisma.user.findMany({
        where: { botBlocked: false, ...(cursor ? { id: { gt: cursor } } : {}) },
        orderBy: { id: 'asc' },
        take: PAGE_SIZE,
        select: { id: true, telegramId: true },
      });

      if (page.length === 0) break;
      cursor = page[page.length - 1].id;

      for (let i = 0; i < page.length; i += MESSAGES_PER_SECOND) {
        const slice = page.slice(i, i + MESSAGES_PER_SECOND);

        await Promise.all(slice.map((u) => sendOne(u)));

        if (i + MESSAGES_PER_SECOND < page.length) await sleep(BATCH_PAUSE_MS);
      }

      if (page.length === PAGE_SIZE) await sleep(BATCH_PAUSE_MS);
    }

    job.state = 'completed';
  } catch (err: any) {
    console.error('[broadcast] run failed:', err?.message);
    job.state = 'failed';
    job.error = String(err?.message || 'Broadcast failed');
  } finally {
    job.finishedAt = new Date().toISOString();
    console.log(
      `[broadcast] ${job.id} ${job.state}: ${job.succeeded} delivered, ${job.failed} failed of ${job.total}`
    );
  }
}
