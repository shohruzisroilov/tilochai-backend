export interface SocketUserPref {
  gender?: string | null;
  partnerPref?: string | null;
  level?: number;
  learningLang?: string | null;
  nativeLang?: string | null;
  /** Premium is sold partly on reaching a partner sooner; see byPremiumFirst. */
  isPremium?: boolean | null;
}

export interface MatchableSocket {
  userId?: string;
  isWaiting?: boolean;
  blockedSet?: Set<string>;
  matchingUser?: SocketUserPref | null;
}

export function isBlockedPair<T extends MatchableSocket>(a: T, b: T): boolean {
  return Boolean(a.blockedSet?.has(b.userId!) || b.blockedSet?.has(a.userId!));
}

export function prefSatisfied<T extends MatchableSocket>(seeker: T, candidate: T): boolean {
  const pref = seeker.matchingUser?.partnerPref;
  if (!pref || pref === 'any') return true;
  return candidate.matchingUser?.gender === pref;
}

export function genderCompatible<T extends MatchableSocket>(a: T, b: T): boolean {
  return prefSatisfied(a, b) && prefSatisfied(b, a);
}

export function canPair<T extends MatchableSocket>(a: T, b: T): boolean {
  return !isBlockedPair(a, b) && genderCompatible(a, b);
}

/**
 * Premium first, and within each group the order they arrived in.
 *
 * The paywall advertises priority matching, and until now the queue did not know the
 * difference — everyone was swept in arrival order. Array.prototype.sort is stable in
 * every runtime this targets, so returning 0 for equal cases keeps the queue fair
 * inside each group rather than reshuffling people who have already been waiting.
 */
function byPremiumFirst<T extends MatchableSocket>(a: T, b: T): number {
  const premiumA = a.matchingUser?.isPremium ? 1 : 0;
  const premiumB = b.matchingUser?.isPremium ? 1 : 0;
  return premiumB - premiumA;
}

export function findAllPairs<T extends MatchableSocket>(waiting: T[]): Array<[T, T]> {
  const pairs: Array<[T, T]> = [];
  const used = new Set<string>();

  // Sorted on a copy: the caller's queue is live state, and reordering it in place
  // would change who is "next" for everything else that reads it.
  waiting = [...waiting].sort(byPremiumFirst);

  const lock = (a: T, b: T) => {
    a.isWaiting = false;
    b.isWaiting = false;
    a.matchingUser = null;
    b.matchingUser = null;
    used.add(a.userId!);
    used.add(b.userId!);
    pairs.push([a, b]);
  };

  const sweep = (extraRule?: (a: T, b: T) => boolean) => {
    for (let i = 0; i < waiting.length; i++) {
      const a = waiting[i];
      if (used.has(a.userId!)) continue;

      for (let j = i + 1; j < waiting.length; j++) {
        const b = waiting[j];
        if (used.has(b.userId!)) continue;
        if (!canPair(a, b)) continue;
        if (extraRule && !extraRule(a, b)) continue;

        lock(a, b);
        break;
      }
    }
  };

  // 1. Language compatible (mutual exchange or same target) + close level
  sweep((a, b) => {
    const langA = a.matchingUser?.learningLang;
    const langB = b.matchingUser?.learningLang;
    const sameLang =
      !langA ||
      !langB ||
      langA === langB ||
      (a.matchingUser?.nativeLang === langB && b.matchingUser?.nativeLang === langA);
    const levelA = a.matchingUser?.level ?? 1;
    const levelB = b.matchingUser?.level ?? 1;
    return sameLang && Math.abs(levelA - levelB) <= 1;
  });

  // 2. Close level
  sweep((a, b) => {
    const levelA = a.matchingUser?.level ?? 1;
    const levelB = b.matchingUser?.level ?? 1;
    return Math.abs(levelA - levelB) <= 1;
  });

  // 3. Fallback to prevent users from waiting indefinitely
  sweep();

  return pairs;
}
