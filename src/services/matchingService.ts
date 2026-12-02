export interface SocketUserPref {
  gender?: string | null;
  partnerPref?: string | null;
  level?: number;
  minLevel?: number;
  maxLevel?: number;
  learningLang?: string | null;
  nativeLang?: string | null;
  /**
   * "Top rated" filter (design-reference/3b._match_filter_sheet): only pair with people
   * whose 👍 share is at least this percent. Unset = any rating.
   */
  minPositivePct?: number | null;
  /** This user's own 👍 share (0–100), or null with no ratings yet. */
  positivePct?: number | null;
  /** Premium is sold partly on reaching a partner sooner; see byPremiumFirst. */
  isPremium?: boolean | null;
  /** Recent partners to deprioritize immediate repeat conversations */
  recentPartnerIds?: Set<string>;
  waitingSince?: number;
}

export interface MatchableSocket {
  userId?: string;
  isWaiting?: boolean;
  blockedSet?: Set<string>;
  matchingUser?: SocketUserPref | null;
  /**
   * Juftlanganda matchingUser null qilinadi. Juftlash muvaffaqiyatsiz bo'lsa (sherik shu
   * orada uzildi, LiveKit xatosi) odam navbatga qaytariladi va uning filtrlari (faqat
   * ayollar, daraja oralig'i) shu yerdan tiklanadi. Ilgari ular null'dan o'qilib yo'qolardi.
   */
  lastMatchingUser?: SocketUserPref | null;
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

export function isLanguageCompatible<T extends MatchableSocket>(a: T, b: T): boolean {
  const langA = a.matchingUser?.learningLang || 'en';
  const langB = b.matchingUser?.learningLang || 'en';
  // Both practicing the same target language
  if (langA === langB) return true;

  // Mutual exchange: A wants B's native, B wants A's native
  const nativeA = a.matchingUser?.nativeLang;
  const nativeB = b.matchingUser?.nativeLang;
  if (nativeA && nativeB && langA === nativeB && langB === nativeA) {
    return true;
  }

  return false;
}

export function isRecentPartner<T extends MatchableSocket>(a: T, b: T): boolean {
  if (!a.userId || !b.userId) return false;
  return Boolean(
    a.matchingUser?.recentPartnerIds?.has(b.userId) ||
    b.matchingUser?.recentPartnerIds?.has(a.userId)
  );
}

export function levelCompatible<T extends MatchableSocket>(a: T, b: T): boolean {
  const lvlA = a.matchingUser?.level ?? 3;
  const lvlB = b.matchingUser?.level ?? 3;
  const minA = a.matchingUser?.minLevel ?? 1;
  const maxA = a.matchingUser?.maxLevel ?? 6;
  const minB = b.matchingUser?.minLevel ?? 1;
  const maxB = b.matchingUser?.maxLevel ?? 6;
  return lvlB >= minA && lvlB <= maxA && lvlA >= minB && lvlA <= maxB;
}

/** Seeker asked for top-rated partners: the candidate needs ratings and a high enough 👍 share. */
export function ratingSatisfied<T extends MatchableSocket>(seeker: T, candidate: T): boolean {
  const min = seeker.matchingUser?.minPositivePct;
  if (!min) return true;
  const pct = candidate.matchingUser?.positivePct;
  return pct != null && pct >= min;
}

export function ratingCompatible<T extends MatchableSocket>(a: T, b: T): boolean {
  return ratingSatisfied(a, b) && ratingSatisfied(b, a);
}

export function canPair<T extends MatchableSocket>(a: T, b: T): boolean {
  return !isBlockedPair(a, b) && genderCompatible(a, b) && levelCompatible(a, b) && ratingCompatible(a, b);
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
    a.lastMatchingUser = a.matchingUser;
    b.lastMatchingUser = b.matchingUser;
    a.isWaiting = false;
    b.isWaiting = false;
    a.matchingUser = null;
    b.matchingUser = null;
    used.add(a.userId!);
    used.add(b.userId!);
    pairs.push([a, b]);
  };

  const sweep = (rule: (a: T, b: T) => boolean) => {
    for (let i = 0; i < waiting.length; i++) {
      const a = waiting[i];
      if (used.has(a.userId!)) continue;

      for (let j = i + 1; j < waiting.length; j++) {
        const b = waiting[j];
        if (used.has(b.userId!)) continue;
        if (!canPair(a, b)) continue;
        if (!isLanguageCompatible(a, b)) continue;
        if (!rule(a, b)) continue;

        lock(a, b);
        break;
      }
    }
  };

  // Pass 1: Same/compatible language + close level (delta <= 1) + not recent partner
  sweep((a, b) => {
    if (isRecentPartner(a, b)) return false;
    const levelA = a.matchingUser?.level ?? 3;
    const levelB = b.matchingUser?.level ?? 3;
    return Math.abs(levelA - levelB) <= 1;
  });

  // Pass 2: Compatible language + wider level (delta <= 2) + not recent partner
  sweep((a, b) => {
    if (isRecentPartner(a, b)) return false;
    const levelA = a.matchingUser?.level ?? 3;
    const levelB = b.matchingUser?.level ?? 3;
    return Math.abs(levelA - levelB) <= 2;
  });

  // Pass 3: Compatible language + any level + not recent partner
  sweep((a, b) => {
    return !isRecentPartner(a, b);
  });

  // Pass 4: Compatible language + any level (fallback even with recent partner to avoid infinite wait)
  sweep(() => true);

  return pairs;
}
