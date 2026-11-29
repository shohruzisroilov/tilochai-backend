export type LevelBand = 'beginner' | 'intermediate' | 'advanced';

export interface EnglishVideoItem {
  id: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  embedUrl: string;
  watchUrl: string;
  publishedAt: string;
  isShort: boolean;
  levelBand: LevelBand;
  cefrLabel: string;
}

interface FeedSource {
  channelId: string;
  channelName: string;
  defaultBand: LevelBand;
}

const ENGLISH_CHANNELS: FeedSource[] = [
  // Engaging English-learning & shadowing channels
  { channelId: 'UCZJJTxA36ZPNxs1W1SYoQDg', channelName: 'Learn English with Bob the Canadian', defaultBand: 'beginner' },
  { channelId: 'UCxJGMJbjokfnr2-s4_GXKHQ', channelName: 'Speak English With Vanessa', defaultBand: 'beginner' },
  { channelId: 'UCHaHD477h-FeBbVh9Sh7syA', channelName: 'BBC Learning English', defaultBand: 'intermediate' },
  { channelId: 'UCz4tgANd4yy8Oe0iXCdSWfA', channelName: 'English with Lucy', defaultBand: 'intermediate' },
  { channelId: 'UCvn_XCl_mgQmt3sD753zdJA', channelName: "Rachel's English", defaultBand: 'intermediate' },
  { channelId: 'UCrRiVfHqBIIvSgKmgnSY66g', channelName: 'mmmEnglish', defaultBand: 'intermediate' },
  { channelId: 'UCKgpamMlm872zkGDcBJHYDg', channelName: 'Learn English With TV Series', defaultBand: 'intermediate' },
  { channelId: 'UCAQg09FkoobmLquNNoO4ulg', channelName: 'linguamarina', defaultBand: 'intermediate' },
  { channelId: 'UCiVm8XcbwS8-pcDEa5lFXIA', channelName: 'English Speaking Success', defaultBand: 'intermediate' },
  { channelId: 'UCNbeSPp8RYKmHUliYBUDizg', channelName: 'Oxford Online English', defaultBand: 'intermediate' },
  { channelId: 'UCXg7gy4XmKYVAKzprw3gz3g', channelName: 'IELTS Advantage', defaultBand: 'advanced' },

  // Fun, storytelling, science & curiosity English Shorts
  { channelId: 'UCJsUvAqDzczBw2jrNyyv-Vg', channelName: 'Nas Daily', defaultBand: 'beginner' },
  { channelId: 'UC4rlAVgAK0SGk-yTfe48Qpw', channelName: 'Bright Side', defaultBand: 'beginner' },
  { channelId: 'UC_A--fhX5gea0i4UtpD99Gg', channelName: 'Zack D. Films', defaultBand: 'intermediate' },
  { channelId: 'UCHnyfMqiRRG1u-2MsSQLbXA', channelName: 'Veritasium', defaultBand: 'advanced' },
  { channelId: 'UCsXVk37bltHxD1rDPwtNM8Q', channelName: 'Kurzgesagt', defaultBand: 'advanced' },
  { channelId: 'UCsooa4yRKGN_zEE8iknghZA', channelName: 'TED-Ed', defaultBand: 'advanced' },
];

const BAND_TO_CEFR: Record<LevelBand, string> = {
  beginner: 'A1–A2',
  intermediate: 'B1–B2',
  advanced: 'C1–C2',
};

const BAND_ORDER: Record<LevelBand, number> = {
  beginner: 0,
  intermediate: 1,
  advanced: 2,
};

const CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const FAILED_COOLDOWN_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

let cachedVideos: EnglishVideoItem[] = [];
let lastFetchedAt = 0;
let lastFailedAt = 0;
let refreshInFlight: Promise<EnglishVideoItem[]> | null = null;

const NON_LEARNING_PATTERN =
  /\b(official\s+(?:music\s+)?video|music\s+video|lyric\s+video|lyrics|asmr|white\s+noise|sleep\s+sounds?|instrumental|karaoke|remix|nightcore|full\s+album|livestream|live\s+stream|join\s+my\s+live|trailer|teaser)\b/i;

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/#\w+/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Filters out music-only clips, livestreams, trailers, and non-English-character titles
 * so the feed stays focused on spoken English learning content.
 */
export function isSuitableLearningVideo(title: string, description = ''): boolean {
  const cleanTitle = title.trim();
  if (!/[a-zA-Z]{3,}/.test(cleanTitle)) return false;
  if (NON_LEARNING_PATTERN.test(cleanTitle)) return false;
  if (description && /\b(official\s+music\s+video|lyric\s+video|instrumental\s+track)\b/i.test(description)) {
    return false;
  }
  return true;
}

/**
 * Spaces out videos from the same channel in O(N) so consecutive Shorts feel varied.
 */
export function interleaveByChannel(items: EnglishVideoItem[]): EnglishVideoItem[] {
  if (items.length <= 2) return items;

  const queues = new Map<string, EnglishVideoItem[]>();
  const channelOrder: string[] = [];
  for (const item of items) {
    let q = queues.get(item.channelName);
    if (!q) {
      q = [];
      queues.set(item.channelName, q);
      channelOrder.push(item.channelName);
    }
    q.push(item);
  }

  const result: EnglishVideoItem[] = [];
  let lastChannel = '';
  let activeChannels = channelOrder.filter((ch) => (queues.get(ch)?.length ?? 0) > 0);

  while (result.length < items.length && activeChannels.length > 0) {
    let pickedChannel = activeChannels.find((ch) => ch !== lastChannel);
    if (!pickedChannel) {
      pickedChannel = activeChannels[0];
    }
    const q = queues.get(pickedChannel)!;
    const item = q.shift()!;
    result.push(item);
    lastChannel = pickedChannel;

    if (q.length === 0) {
      activeChannels = activeChannels.filter((ch) => ch !== pickedChannel);
    } else if (activeChannels.length > 1) {
      // Rotate picked channel to the back for round-robin fairness
      activeChannels = [...activeChannels.filter((ch) => ch !== pickedChannel), pickedChannel];
    }
  }
  return result;
}

export function userLevelToBand(level?: number | string | null): LevelBand {
  if (typeof level === 'string') {
    const lower = level.trim().toLowerCase();
    if (lower === 'a1' || lower === 'a2' || lower === 'beginner' || lower === '1' || lower === '2') return 'beginner';
    if (lower === 'c1' || lower === 'c2' || lower === 'advanced' || lower === '5' || lower === '6') return 'advanced';
    if (lower === 'b1' || lower === 'b2' || lower === 'intermediate' || lower === '3' || lower === '4') return 'intermediate';
  }
  const num = Number(level);
  if (num === 1 || num === 2) return 'beginner';
  if (num === 5 || num === 6) return 'advanced';
  return 'intermediate';
}

export function inferVideoLevelBand(title: string, defaultBand: LevelBand): LevelBand {
  const t = title.toLowerCase();
  if (/\b(a1|a2|beginner|elementary|basic|simple|kids|starter)\b/.test(t)) return 'beginner';
  if (/\b(c1|c2|advanced|native|nuance|proficiency|academic)\b/.test(t)) return 'advanced';
  if (/\b(b1|b2|intermediate|ielts|phrasal|idiom|slang)\b/.test(t)) return 'intermediate';
  return defaultBand;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function extractTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = block.match(new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)</${escaped}>`, 'i'));
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

/**
 * Parses a YouTube Atom RSS XML feed into normalized video items with CEFR level tagging.
 */
export function parseYouTubeRssXml(
  xml: string,
  fallbackChannelName = 'English Channel',
  defaultBand: LevelBand = 'intermediate'
): EnglishVideoItem[] {
  if (!xml) return [];
  const feedAuthor = extractTag(xml.split('<entry>')[0] || '', 'title') || fallbackChannelName;
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const items: EnglishVideoItem[] = [];

  for (const entry of entries) {
    const id = extractTag(entry, 'yt:videoId');
    if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) continue;

    const rawTitle = extractTag(entry, 'title');
    if (!rawTitle) continue;

    const linkMatch = entry.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i);
    const watchUrl = linkMatch?.[1] || `https://www.youtube.com/watch?v=${id}`;
    const isShort = /\/shorts\//i.test(watchUrl) || /#shorts\b/i.test(rawTitle);

    const thumbMatch = entry.match(/<media:thumbnail[^>]*url=["']([^"']+)["']/i);
    const thumbnailUrl = thumbMatch?.[1] || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

    const channelName = extractTag(entry, 'name') || feedAuthor;
    const publishedAt = extractTag(entry, 'published') || new Date().toISOString();
    const description = extractTag(entry, 'media:description');
    const cleanTitle = rawTitle.replace(/\s*#shorts\b/gi, '').trim() || rawTitle;
    if (!isSuitableLearningVideo(cleanTitle, description)) continue;

    const levelBand = inferVideoLevelBand(`${cleanTitle} ${description.slice(0, 240)}`, defaultBand);

    items.push({
      id,
      title: cleanTitle,
      channelName,
      thumbnailUrl,
      embedUrl: `https://www.youtube.com/embed/${id}?rel=0&playsinline=1&cc_load_policy=1&cc_lang_pref=en`,
      watchUrl,
      publishedAt,
      isShort,
      levelBand,
      cefrLabel: BAND_TO_CEFR[levelBand],
    });
  }

  return items;
}

async function fetchChannelFeed(source: FeedSource): Promise<EnglishVideoItem[]> {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(source.channelId)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': 'TilochAI/1.0 (+https://suhbatdosh.shohruzisroilov.uz)' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${source.channelName}`);
  }
  const xml = await res.text();
  return parseYouTubeRssXml(xml, source.channelName, source.defaultBand);
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function shuffleWithSeed<T>(items: T[], seed?: string): T[] {
  const arr = [...items];
  let state = seed ? hashSeed(seed) : Math.floor(Math.random() * 0xffffffff);
  const nextRand = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Returns cached English-learning YouTube Shorts prioritized by CEFR level band and shuffled per session.
 */
export async function getEnglishVideos(options?: {
  shortsOnly?: boolean;
  forceRefresh?: boolean;
  band?: 'for_you' | 'all' | LevelBand;
  userBand?: LevelBand;
  seed?: string;
}): Promise<EnglishVideoItem[]> {
  const now = Date.now();
  const isFresh = cachedVideos.length > 0 && now - lastFetchedAt < CACHE_TTL_MS;
  const inFailureCooldown = cachedVideos.length === 0 && now - lastFailedAt < FAILED_COOLDOWN_MS;

  if ((!isFresh && !inFailureCooldown) || options?.forceRefresh) {
    if (!refreshInFlight) {
      refreshInFlight = (async () => {
        const settled = await Promise.allSettled(ENGLISH_CHANNELS.map(fetchChannelFeed));
        const collected: EnglishVideoItem[] = [];
        const seenIds = new Set<string>();
        const seenTitles = new Set<string>();

        for (const result of settled) {
          if (result.status !== 'fulfilled') continue;
          for (const item of result.value) {
            if (seenIds.has(item.id)) continue;
            const titleKey = normalizeTitleKey(item.title);
            if (titleKey && seenTitles.has(titleKey)) continue;
            seenIds.add(item.id);
            if (titleKey) seenTitles.add(titleKey);
            collected.push(item);
          }
        }

        if (collected.length > 0) {
          collected.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
          cachedVideos = collected;
          lastFetchedAt = Date.now();
          lastFailedAt = 0;
        } else {
          lastFailedAt = Date.now();
        }
        return cachedVideos;
      })().finally(() => {
        refreshInFlight = null;
      });
    }
    await refreshInFlight;
  }

  let pool = cachedVideos;
  if (options?.shortsOnly !== false) {
    const shorts = cachedVideos.filter((v) => v.isShort);
    if (shorts.length >= 5) pool = shorts;
  }

  const band = options?.band || 'for_you';
  const seed = options?.seed;

  if (band === 'beginner' || band === 'intermediate' || band === 'advanced') {
    return interleaveByChannel(shuffleWithSeed(pool.filter((v) => v.levelBand === band), seed));
  }

  if (band === 'for_you' && options?.userBand) {
    const targetOrder = BAND_ORDER[options.userBand];
    const tiers = new Map<number, EnglishVideoItem[]>();
    for (const item of pool) {
      const dist = Math.abs(BAND_ORDER[item.levelBand] - targetOrder);
      const bucket = tiers.get(dist) || [];
      bucket.push(item);
      tiers.set(dist, bucket);
    }
    const sortedDists = [...tiers.keys()].sort((a, b) => a - b);
    return sortedDists.flatMap((d) =>
      interleaveByChannel(shuffleWithSeed(tiers.get(d) || [], seed ? `${seed}:${d}` : undefined))
    );
  }

  return interleaveByChannel(shuffleWithSeed(pool, seed));
}
