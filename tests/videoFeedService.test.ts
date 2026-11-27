import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeRssXml, userLevelToBand, inferVideoLevelBand } from '../src/services/videoFeedService.js';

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
    <title>Advanced C1 grammar lesson</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abcDEF12345"/>
    <author><name>BBC Learning English</name></author>
    <published>2026-11-26T11:00:02+00:00</published>
  </entry>
</feed>`;

describe('videoFeedService', () => {
  it('parses YouTube Atom RSS XML, detects Shorts, and assigns CEFR level', () => {
    const items = parseYouTubeRssXml(SAMPLE_XML, 'BBC Learning English', 'intermediate');
    assert.equal(items.length, 2);

    assert.equal(items[0].id, 'jtx9VB4x1e0');
    assert.equal(items[0].title, 'Say these words & phrases!');
    assert.equal(items[0].isShort, true);
    assert.equal(items[0].levelBand, 'intermediate');
    assert.equal(items[0].cefrLabel, 'B1–B2');

    assert.equal(items[1].id, 'abcDEF12345');
    assert.equal(items[1].isShort, false);
    assert.equal(items[1].levelBand, 'advanced');
    assert.equal(items[1].cefrLabel, 'C1–C2');
  });

  it('maps user onboarding level 1..6 to CEFR bands', () => {
    assert.equal(userLevelToBand(1), 'beginner');
    assert.equal(userLevelToBand(2), 'beginner');
    assert.equal(userLevelToBand(3), 'intermediate');
    assert.equal(userLevelToBand(4), 'intermediate');
    assert.equal(userLevelToBand(5), 'advanced');
    assert.equal(userLevelToBand(6), 'advanced');
    assert.equal(userLevelToBand(null), 'intermediate');
  });

  it('infers video band from title keywords', () => {
    assert.equal(inferVideoLevelBand('A1 basic phrases', 'intermediate'), 'beginner');
    assert.equal(inferVideoLevelBand('IELTS phrasal verbs', 'beginner'), 'intermediate');
    assert.equal(inferVideoLevelBand('C2 native expressions', 'intermediate'), 'advanced');
  });

  it('returns empty array for empty or malformed XML', () => {
    assert.deepEqual(parseYouTubeRssXml(''), []);
    assert.deepEqual(parseYouTubeRssXml('<feed></feed>'), []);
  });
});
