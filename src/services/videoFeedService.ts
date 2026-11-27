export interface EnglishVideoItem {
  id: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  embedUrl: string;
  watchUrl: string;
  publishedAt: string;
  isShort: boolean;
}

interface FeedSource {
  channelId: string;
  channelName: string;
}

const ENGLISH_CHANNELS: FeedSource[] = [
  { channelId: 'UCHaHD477h-FeBbVh9Sh7syA', channelName: 'BBC Learning English' },
  { channelId: 'UCz4tgANd4yy8Oe0iXCdSWfA', channelName: 'English with Lucy' },
  { channelId: 'UCxJGMJbjokfnr2-s4_GXKHQ', channelName: 'Speak English With Vanessa' },
  { channelId: 'UCvn_XCl_mgQmt3sD753zdJA', channelName: "Rachel's English" },
  { channelId: 'UCsooa4yRKGN_zEE8iknghZA', channelName: 'TED-Ed' },
];

const CACHE_TTL_MS = 2 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;

let cachedVideos: EnglishVideoItem[] = [];
let lastFetchedAt = 0;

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
 * Parses a YouTube Atom RSS XML feed into normalized video items.
 */
export function parseYouTubeRssXml(xml: string, fallbackChannelName = 'English Channel'): EnglishVideoItem[] {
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

    items.push({
      id,
      title: rawTitle.replace(/\s*#shorts\b/gi, '').trim() || rawTitle,
      channelName,
      thumbnailUrl,
      embedUrl: `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&playsinline=1`,
      watchUrl,
      publishedAt,
      isShort,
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
  return parseYouTubeRssXml(xml, source.channelName);
}

/**
 * Returns cached English-learning YouTube Shorts (and short videos) sorted newest-first.
 */
export async function getEnglishVideos(options?: { shortsOnly?: boolean; forceRefresh?: boolean }): Promise<EnglishVideoItem[]> {
  const now = Date.now();
  const isFresh = cachedVideos.length > 0 && now - lastFetchedAt < CACHE_TTL_MS;

  if (!isFresh || options?.forceRefresh) {
    const settled = await Promise.allSettled(ENGLISH_CHANNELS.map(fetchChannelFeed));
    const collected: EnglishVideoItem[] = [];
    const seenIds = new Set<string>();

    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      for (const item of result.value) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        collected.push(item);
      }
    }

    if (collected.length > 0) {
      collected.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
      cachedVideos = collected;
      lastFetchedAt = now;
    }
  }

  if (options?.shortsOnly !== false) {
    const shorts = cachedVideos.filter((v) => v.isShort);
    if (shorts.length >= 5) return shorts;
  }

  return cachedVideos;
}
