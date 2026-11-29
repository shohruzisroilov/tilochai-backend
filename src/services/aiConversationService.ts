import { prisma } from '../db/prisma.js';
import { chatText } from './openaiClient.js';

/**
 * Saved threads with the AI speaking partner.
 *
 * The partner's conversations used to live only in the open tab: closing the mini app
 * discarded them, and the only trace left behind was the two-sentence recap in
 * sessions.summary. This is the storage behind the history list — creating a thread,
 * appending turns to it, and reading one back in order.
 *
 * Every read is scoped by user id rather than trusting the id in the URL: a
 * conversation id is a uuid, but that is obscurity, not ownership.
 */

/** How many past turns are replayed into the prompt. Enough to hold a thread. */
export const CONTEXT_TURNS = 12;

/** Ceiling on what one thread can hold, so an old conversation cannot grow unbounded. */
const MAX_THREAD_MESSAGES = 400;

export interface ConversationSummary {
  id: string;
  title: string | null;
  topic: string | null;
  lastMessageAt: Date;
  createdAt: Date;
  messageCount?: number;
  preview?: string | null;
}

export async function listConversations(userId: string, limit = 40): Promise<ConversationSummary[]> {
  const rows = await prisma.aiConversation.findMany({
    where: { userId },
    orderBy: { lastMessageAt: 'desc' },
    take: Math.min(Math.max(limit, 1), 100),
    select: {
      id: true,
      title: true,
      topic: true,
      lastMessageAt: true,
      createdAt: true,
      // The list shows the last thing said, the way a chat app does. One row per
      // thread, so this stays a single query rather than one per conversation.
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { content: true },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    topic: row.topic,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
    preview: row.messages[0]?.content?.slice(0, 140) || null,
  }));
}

export async function createConversation(
  userId: string,
  topic?: string | null
): Promise<ConversationSummary> {
  const row = await prisma.aiConversation.create({
    data: {
      userId,
      topic: topic ? topic.slice(0, 120) : null,
      // Titled from the first user turn later; until then the topic is the best label
      // available, and null renders as "New chat".
      title: topic ? topic.slice(0, 120) : null,
    },
  });

  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
  };
}

/** The thread in order, or null when it is not this user's. */
export async function getConversation(userId: string, conversationId: string) {
  const row = await prisma.aiConversation.findFirst({
    where: { id: conversationId, userId },
    include: {
      messages: {
        orderBy: { createdAt: 'asc' },
        take: MAX_THREAD_MESSAGES,
      },
    },
  });
  if (!row) return null;

  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
    messages: row.messages.map((m) => ({
      id: m.id,
      role: m.role as 'user' | 'assistant',
      content: m.content,
      isVoice: m.isVoice,
      createdAt: m.createdAt,
    })),
  };
}

/**
 * The thread's identity and settings, without its messages.
 *
 * Doubles as the ownership check every write goes through. A turn needs the topic and
 * needs to know the thread is this user's, and nothing else about it — reading the
 * whole conversation for that meant loading up to four hundred stored messages on
 * every single turn, only to throw all of them away.
 */
export async function conversationMeta(
  userId: string,
  conversationId: string
): Promise<{ id: string; topic: string | null; title: string | null } | null> {
  return prisma.aiConversation.findFirst({
    where: { id: conversationId, userId },
    select: { id: true, topic: true, title: true },
  });
}

export async function deleteConversation(userId: string, conversationId: string): Promise<boolean> {
  const result = await prisma.aiConversation.deleteMany({
    where: { id: conversationId, userId },
  });
  return result.count > 0;
}

export async function renameConversation(
  userId: string,
  conversationId: string,
  title: string
): Promise<boolean> {
  const result = await prisma.aiConversation.updateMany({
    where: { id: conversationId, userId },
    data: { title: title.trim().slice(0, 120) || null },
  });
  return result.count > 0;
}

/**
 * Appends one turn and moves the thread to the top of the list.
 *
 * Both happen together: a message written without touching last_message_at would sort
 * the thread as if nothing had been said in it.
 */
export async function appendMessage(
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  isVoice = false
): Promise<{ id: string; createdAt: Date }> {
  const [message] = await prisma.$transaction([
    prisma.aiMessage.create({
      data: { conversationId, role, content, isVoice },
      select: { id: true, createdAt: true },
    }),
    prisma.aiConversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    }),
  ]);

  return message;
}

/** The last few turns of a thread, oldest first — what goes into the next prompt. */
export async function contextFor(
  conversationId: string,
  turns = CONTEXT_TURNS
): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
  const rows = await prisma.aiMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    take: turns,
    select: { role: true, content: true },
  });

  return rows
    .reverse()
    .map((r) => ({ role: r.role as 'user' | 'assistant', content: r.content }));
}

/**
 * Rewinds a thread by one answer so it can be answered again.
 *
 * "Try again" must not re-ask the question as if it were newly typed: appending the
 * user's turn a second time would leave the thread showing it twice, and the model
 * would see itself being asked the same thing back to back. So the last answer is
 * deleted and the question already in the thread is reused in place.
 *
 * Returns null when there is nothing to regenerate — an empty thread, or one whose
 * last turn is not a question waiting on an answer.
 */
export async function prepareRegeneration(
  conversationId: string
): Promise<{ userText: string; history: Array<{ role: 'user' | 'assistant'; content: string }> } | null> {
  const rows = await prisma.aiMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    take: CONTEXT_TURNS + 2,
    select: { id: true, role: true, content: true },
  });

  let cursor = 0;
  if (rows[0]?.role === 'assistant') {
    await prisma.aiMessage.delete({ where: { id: rows[0].id } }).catch(() => {});
    cursor = 1;
  }

  const question = rows[cursor];
  if (!question || question.role !== 'user') return null;

  return {
    userText: question.content,
    history: rows
      .slice(cursor + 1)
      .reverse()
      .map((r) => ({ role: r.role as 'user' | 'assistant', content: r.content })),
  };
}

/**
 * Names a thread from its opening turn.
 *
 * Called once, in the background, after the first exchange — a failure here must never
 * cost the user their reply, so it swallows its own errors and leaves the thread
 * showing "New chat". Falls back to a trimmed version of what they said when the model
 * is unreachable, which is still better than no label at all.
 */
export async function autoTitle(conversationId: string, firstUserMessage: string): Promise<string | null> {
  const fallback = firstUserMessage.trim().split(/\s+/).slice(0, 6).join(' ').slice(0, 60);

  let title = fallback;
  try {
    const generated = await chatText({
      messages: [
        {
          role: 'system',
          content:
            'Write a 2-4 word title for a conversation that starts with the message below. ' +
            'Title case, no quotes, no final punctuation, no preamble.',
        },
        { role: 'user', content: firstUserMessage.slice(0, 400) },
      ],
      maxTokens: 20,
      temperature: 0.3,
      timeoutMs: 12_000,
    });
    const cleaned = generated.trim().replace(/^["']|["'.]+$/g, '');
    if (cleaned.length >= 2 && cleaned.length <= 80) title = cleaned;
  } catch {
    /* fallback stands */
  }

  if (!title) return null;

  try {
    await prisma.aiConversation.update({
      where: { id: conversationId },
      data: { title: title.slice(0, 120) },
    });
    return title;
  } catch {
    return null;
  }
}

/** True when nothing has been said in the thread yet — the cue to title it. */
export async function isEmptyThread(conversationId: string): Promise<boolean> {
  const first = await prisma.aiMessage.findFirst({
    where: { conversationId },
    select: { id: true },
  });
  return first === null;
}
