import { prisma } from '../db/prisma.js';

const TOP_LIMIT = 10;
const MIN_RATINGS = 3;

function friendsClause(paramIdx: number): string {
  const p = `$${paramIdx}`;
  return `AND (u.id = ${p} OR u.id IN (
     SELECT CASE WHEN fs.user_a_id = ${p} THEN fs.user_b_id ELSE fs.user_a_id END
     FROM sessions fs
     WHERE (fs.user_a_id = ${p} OR fs.user_b_id = ${p}) AND fs.status = 'ended'
   ))`;
}

export interface MostActiveUser {
  id: string;
  display_name: string | null;
  username: string | null;
  avatar_url: string | null;
  level: number;
  session_count: number;
  total_minutes: number;
  is_premium?: boolean;
}

export interface TopRatedUser {
  id: string;
  display_name: string | null;
  username: string | null;
  avatar_url: string | null;
  level: number;
  avg_rating: number;
  rating_count: number;
  good_count: number;
  bad_count: number;
  is_premium?: boolean;
}

export async function getMostActive({
  scope = 'today',
  userId = null,
  limit = TOP_LIMIT,
}: {
  scope?: 'today' | 'weekly' | 'monthly' | 'all' | 'friends';
  userId?: string | null;
  limit?: number;
} = {}): Promise<MostActiveUser[]> {
  const params: any[] = [limit];
  const timeClause =
    scope === 'today'
      ? `AND s.ended_at >= CURRENT_DATE`
      : scope === 'monthly'
      ? `AND s.ended_at > now() - interval '30 days'`
      : scope === 'all'
      ? ''
      : `AND s.ended_at > now() - interval '7 days'`;
  let friendFilter = '';
  if (scope === 'friends' && userId) {
    params.push(userId);
    friendFilter = friendsClause(params.length);
  }

  const query = `
    SELECT
       u.id, u.display_name, u.username, u.avatar_url, u.level,
       COALESCE(u.is_premium, false) AS is_premium,
       COUNT(DISTINCT s.id)::int AS session_count,
       COALESCE(SUM(
         LEAST(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 60, 60)
       ), 0)::int AS total_minutes
     FROM users u
     JOIN sessions s
       ON (s.user_a_id = u.id OR s.user_b_id = u.id)
       -- The leaderboard ranks practice with real people, so AI sessions are excluded.
       AND s.kind = 'human'
      AND s.status = 'ended'
      AND s.ended_at IS NOT NULL
      AND s.started_at IS NOT NULL
      ${timeClause}
     WHERE u.telegram_id IS NOT NULL
       ${friendFilter}
     GROUP BY u.id
     HAVING COUNT(DISTINCT s.id) > 0
     ORDER BY total_minutes DESC, session_count DESC
     LIMIT $1
  `;

  return await prisma.$queryRawUnsafe<MostActiveUser[]>(query, ...params);
}

export async function getTopRated({
  scope = 'today',
  userId = null,
  limit = TOP_LIMIT,
}: {
  scope?: 'today' | 'weekly' | 'monthly' | 'all' | 'friends';
  userId?: string | null;
  limit?: number;
} = {}): Promise<TopRatedUser[]> {
  const minRatings = scope === 'all' ? MIN_RATINGS : 1;
  const params: any[] = [limit, minRatings];
  const timeClause =
    scope === 'today'
      ? `AND r.created_at >= CURRENT_DATE`
      : scope === 'monthly'
      ? `AND r.created_at > now() - interval '30 days'`
      : scope === 'all'
      ? ''
      : `AND r.created_at > now() - interval '7 days'`;
  let friendFilter = '';
  if (scope === 'friends' && userId) {
    params.push(userId);
    friendFilter = friendsClause(params.length);
  }

  const query = `
    SELECT
       u.id, u.display_name, u.username, u.avatar_url, u.level,
       COALESCE(u.is_premium, false) AS is_premium,
       ROUND(AVG(r.score), 1)::numeric(3,1) AS avg_rating,
       COUNT(r.id)::int AS rating_count,
       COUNT(r.id) FILTER (WHERE r.score >= 4)::int AS good_count,
       COUNT(r.id) FILTER (WHERE r.score < 4)::int AS bad_count
     FROM users u
     JOIN ratings r ON r.rated_id = u.id ${timeClause}
     WHERE u.telegram_id IS NOT NULL
       ${friendFilter}
     GROUP BY u.id
     HAVING COUNT(r.id) >= $2
     ORDER BY avg_rating DESC, rating_count DESC
     LIMIT $1
  `;

  return await prisma.$queryRawUnsafe<TopRatedUser[]>(query, ...params);
}

const LEADERBOARD_CACHE_TTL_MS = 60_000;
const leaderboardCache = new Map<string, { at: number; data: { mostActive: MostActiveUser[]; topRated: TopRatedUser[] } }>();

export async function getLeaderboard(options: { scope?: 'today' | 'weekly' | 'monthly' | 'all' | 'friends'; userId?: string | null; limit?: number } = {}) {
  const scope = options.scope ?? 'weekly';
  const limit = options.limit ?? TOP_LIMIT;
  const cacheable = scope !== 'friends';
  const cacheKey = `${scope}:${limit}`;

  if (cacheable) {
    const hit = leaderboardCache.get(cacheKey);
    if (hit && Date.now() - hit.at < LEADERBOARD_CACHE_TTL_MS) {
      return hit.data;
    }
  }

  const [mostActive, topRated] = await Promise.all([
    getMostActive(options),
    getTopRated(options),
  ]);
  const result = { mostActive, topRated };

  if (cacheable) {
    leaderboardCache.set(cacheKey, { at: Date.now(), data: result });
  }
  return result;
}
