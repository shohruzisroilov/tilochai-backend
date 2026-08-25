export interface SocketUserPref {
  gender?: string | null;
  partnerPref?: string | null;
  level?: number;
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

export function findAllPairs<T extends MatchableSocket>(waiting: T[]): Array<[T, T]> {
  const pairs: Array<[T, T]> = [];
  const used = new Set<string>();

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

  sweep((a, b) => {
    const levelA = a.matchingUser?.level ?? 1;
    const levelB = b.matchingUser?.level ?? 1;
    return Math.abs(levelA - levelB) <= 1;
  });
  sweep();

  return pairs;
}
