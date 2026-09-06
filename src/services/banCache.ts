import { prisma } from '../db/prisma.js';

/**
 * Ban state, cached briefly so the check on every authenticated request does not cost
 * a query.
 *
 * A ban has to take effect quickly — it is usually a reaction to someone abusing a
 * live call — but it does not have to be instant to the millisecond. Thirty seconds is
 * short enough that a banned account cannot keep talking and long enough that a busy
 * user's requests are answered from memory.
 *
 * Negative results (the common case) are cached too; without that, every request from
 * every well-behaved user would still hit the database.
 */
const TTL_MS = 30_000;
const MAX_ENTRIES = 20_000;

const cache = new Map<string, { banned: boolean; at: number }>();

/** Called by the admin ban/unban routes so a moderator sees their action take hold. */
export function invalidateBanCache(userId?: string): void {
  if (userId) cache.delete(userId);
  else cache.clear();
}

export async function isUserBanned(userId: string): Promise<boolean> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.banned;

  let banned = false;
  try {
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { isBanned: true },
    });
    // A token for a deleted account is not a ban — it is simply no longer a user, and
    // the route it is heading for answers 404 on its own.
    banned = row?.isBanned === true;
  } catch (err: any) {
    // The database being unreachable must not lock every user out. Fail open on the
    // ban check and let the route itself fail on its own query.
    console.error('[banCache] lookup failed:', err?.message);
    return hit?.banned ?? false;
  }

  // Plain FIFO eviction. The entries are 30 seconds old at most, so which one goes
  // matters far less than the map staying bounded.
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(userId, { banned, at: Date.now() });
  return banned;
}
