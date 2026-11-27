import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeRssXml } from '../src/services/videoFeedService.js';

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
  <title>BBC Learning English</title>
  <entry>
    <yt:videoId>jtx9VB4x1e0</yt:videoId>
    <title>Say these words &amp; phrases! #shorts</title>
    <link rel="alternate" href="https://www.youtube.com/shorts/jtx9VB4x1e0"/>
    <author><name>BBC Learning English</name></author>
    <published>2026-11-27T11:00:02+00:00</published>
    <media:group>
      <media:thumbnail url="https://i3.ytimg.com/vi/jtx9VB4x1e0/hqdefault.jpg"/>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>abcDEF12345</yt:videoId>
    <title>Full 10 minute grammar lesson</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abcDEF12345"/>
    <author><name>BBC Learning English</name></author>
    <published>2026-11-26T11:00:02+00:00</published>
  </entry>
</feed>`;

describe('videoFeedService', () => {
  it('parses YouTube Atom RSS XML and detects Shorts', () => {
    const items = parseYouTubeRssXml(SAMPLE_XML);
    assert.equal(items.length, 2);

    assert.equal(items[0].id, 'jtx9VB4x1e0');
    assert.equal(items[0].title, 'Say these words & phrases!');
    assert.equal(items[0].isShort, true);
    assert.equal(items[0].channelName, 'BBC Learning English');
    assert.ok(items[0].embedUrl.includes('jtx9VB4x1e0'));

    assert.equal(items[1].id, 'abcDEF12345');
    assert.equal(items[1].isShort, false);
  });

  it('returns empty array for empty or malformed XML', () => {
    assert.deepEqual(parseYouTubeRssXml(''), []);
    assert.deepEqual(parseYouTubeRssXml('<feed></feed>'), []);
  });
});
