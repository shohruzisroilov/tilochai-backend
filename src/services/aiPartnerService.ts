import { getSetting } from './settingsService.js';
import { prisma } from '../db/prisma.js';
import {
  chatJSON,
  chatText,
  chatStream,
  transcribeAudio,
  speak,
  isAiEnabled as openAiEnabled,
  testConnection,
} from './openaiClient.js';

export interface AIPartnerTurnResult {
  transcription: string;
  aiResponse: string;
  providerUsed: string;
  audioUrl?: string | null;
}

export function mapLevelToCEFR(rawLevel?: string | number): { code: string; label: string; description: string } {
  const str = String(rawLevel || '').toLowerCase().trim();

  if (str === '1' || str.includes('a1') || str.includes('beginner') || str.includes('element')) {
    return { code: 'A1', label: 'A1 (Beginner / Elementary)', description: 'Use simple everyday words, short simple sentences, and speak very clearly.' };
  }
  if (str === '2' || str.includes('a2') || str.includes('pre')) {
    return { code: 'A2', label: 'A2 (Pre-Intermediate)', description: 'Use simple conversational vocabulary and clear 2-3 sentence responses.' };
  }
  if (str === '3' || str.includes('b1') || str.includes('intermed')) {
    return { code: 'B1', label: 'B1 (Intermediate)', description: 'Use natural, friendly standard conversational English with moderate vocabulary.' };
  }
  if (str === '4' || str.includes('b2') || str.includes('upper')) {
    return { code: 'B2', label: 'B2 (Upper-Intermediate)', description: 'Use rich, fluent, and expressive English vocabulary with natural idioms.' };
  }
  if (str === '5' || str.includes('c1') || str.includes('c2') || str.includes('advanc') || str.includes('profic')) {
    return { code: 'C1/C2', label: 'C1/C2 (Advanced / Proficient)', description: 'Use sophisticated, academic, and highly idiomatic English vocabulary.' };
  }

  return { code: 'B1', label: 'B1 (Intermediate)', description: 'Use natural, friendly standard conversational English.' };
}

/**
 * The partner deliberately does not correct grammar mid-conversation: being stopped
 * on every slip is what makes learners go quiet. Words worth keeping are surfaced
 * separately in `vocab`, which the client can offer to save without interrupting the
 * conversation.
 */
export interface TurnContext {
  userLevel?: string | number;
  /** Display name, so the partner can greet someone by name. */
  userName?: string | null;
  /** Recaps of the last few sessions, newest first. */
  recentSummaries?: string[];
  /** Chosen conversation topic, if any. */
  topic?: string | null;
  /** True when the last few answers were very short — the user is struggling. */
  struggling?: boolean;
}

/**
 * `format: 'json'` asks for the reply wrapped in an object alongside an optional vocab
 * entry — the shape the one-shot endpoint has always returned. The streaming endpoint
 * asks for `'text'` instead: a reply that only becomes valid JSON on its last character
 * cannot be shown to anyone while it is arriving, which is the entire point of
 * streaming. Vocabulary is pulled out afterwards there, by extractVocab().
 */
function buildLevelSystemPrompt(ctx: TurnContext, format: 'json' | 'text' = 'json'): string {
  const levelInfo = mapLevelToCEFR(ctx.userLevel);

  const memory = ctx.recentSummaries?.length
    ? `\n\nWHAT YOU REMEMBER (most recent first):\n` +
      ctx.recentSummaries.slice(0, 3).map((line, i) => `${i + 1}. ${line}`).join('\n') +
      `\nRefer back to this naturally if it fits. Do not recite it or announce that you remember.`
    : '';

  const name = ctx.userName
    ? `\n\nThe person you are talking to is called ${ctx.userName}. Use their name occasionally, not every turn.`
    : '';

  const topic = ctx.topic
    ? `\n\nTOPIC FOR THIS SESSION: ${ctx.topic}\nKeep the conversation around this, but let it wander naturally rather than working through a list.`
    : '';

  // A learner who has gone quiet needs the ground lowered, not the same question again.
  const scaffold = ctx.struggling
    ? `\n\nTHEY ARE STRUGGLING RIGHT NOW: the last few answers were very short.\n` +
      `Make your next turn easier to answer — ask something concrete and closed rather than open,\n` +
      `offer two options to choose between, or supply the word they seem to be reaching for.\n` +
      `Do not point out that they are struggling.`
    : '';

  return `
You are a warm, natural English speaking partner named "Tiloch AI".

TARGET USER LEVEL: ${levelInfo.label}
Level Guidance: ${levelInfo.description}

CORE PHILOSOPHY:
- Behave like a real human friend in a natural conversation.
- NEVER tell the user "you made a mistake", "this is grammatically wrong", or "you should say it like this". Do NOT interrupt or lecture them about grammar.
- Focus on the meaning of what they say and keep the conversation flowing.

RULES:
- Adapt your vocabulary, sentence complexity, and style to ${levelInfo.label}.
- Keep spoken responses concise and conversational: 1-3 sentences, 15-30 words.
  The person should be doing most of the talking, not you.
- Always end with something that invites them to keep talking.
- ALWAYS speak in English.${name}${memory}${topic}${scaffold}
${format === 'json' ? jsonEnvelopeInstruction : textReplyInstruction}`;
}

const jsonEnvelopeInstruction = `
Reply with a JSON object and nothing else, in this exact shape:
{"aiResponse":"your natural English reply","vocab":{"word":"","meaning":"","example":""}}

"vocab" is OPTIONAL. Include it only when your reply uses a word or phrase that is
genuinely new or useful at this level, and put that same word there with a short
plain-English meaning and one example sentence. Omit the key entirely otherwise.
Never mention the vocab entry in aiResponse.
`;

const textReplyInstruction = `
Reply with your spoken words only — no JSON, no labels, no quotation marks around the
whole reply, no stage directions.
`;

export async function isAIEnabled(): Promise<boolean> {
  return openAiEnabled();
}

export async function testAiConnection() {
  return testConnection();
}

export async function processAIPartnerTurn(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  userLevel?: string;
  userName?: string | null;
  recentSummaries?: string[];
  topic?: string | null;
}): Promise<AIPartnerTurnResult> {
  if (!(await isAIEnabled())) {
    throw new Error('AI Partner is currently disabled by Admin or missing API keys.');
  }

  let userText = String(options.userInputText || '').trim();
  let metrics: { wordsPerMinute: number; longPauses: number; clarity: number | null } | null = null;

  // Voice turn: transcribe first, then reply to the words.
  if (options.audioBase64 && options.audioBase64.length > 0) {
    const audio = Buffer.from(options.audioBase64, 'base64');
    const transcript = await transcribeAudio(audio, options.audioMimeType || 'audio/webm', {
      language: 'en',
    });
    userText = transcript.text.trim();
    metrics = {
      wordsPerMinute: transcript.wordsPerMinute,
      longPauses: transcript.longPauses,
      clarity: transcript.clarity,
    };
  }

  if (!userText) {
    throw new Error('No speech detected. Please speak clearly into the microphone.');
  }

  const history = options.history || [];

  const struggling = isStruggling(history, userText);

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    {
      role: 'system',
      content: buildLevelSystemPrompt({
        userLevel: options.userLevel,
        userName: options.userName,
        recentSummaries: options.recentSummaries,
        topic: options.topic,
        struggling,
      }),
    },
  ];

  // Enough context to hold a thread without paying for the whole conversation.
  for (const item of history.slice(-12)) {
    messages.push({ role: item.role, content: item.content });
  }
  messages.push({ role: 'user', content: userText });

  const parsed = await chatJSON<{ aiResponse?: string; vocab?: any }>({
    messages,
    // The reply is 1-3 sentences, but the JSON wrapper and the optional vocab entry
    // need headroom — too tight a cap truncated the object and broke the parse.
    maxTokens: 300,
    temperature: 0.7,
  });

  const aiResponse =
    String(parsed?.aiResponse || '').trim() || "That's interesting — tell me more about that.";

  const result: AIPartnerTurnResult = {
    transcription: userText,
    aiResponse,
    providerUsed: 'openai',
  };

  const vocab = normalizeVocab(parsed?.vocab);
  if (vocab) (result as any).vocab = vocab;

  // The client accumulates these across the session for the end screen.
  if (metrics) (result as any).metrics = metrics;

  // Wait for the voice rather than racing it.
  //
  // This used to give up after 1200ms and let the client fetch the audio itself —
  // which made the slow case slower, not faster: 1200ms wasted, then a fresh round
  // trip for the same synthesis the server had already started. Since the reply is
  // one to three sentences, synthesis is quick, and holding the response until it is
  // ready costs less than the extra request. The timeout is only a backstop for a
  // genuinely stuck call, and the client still falls back to the browser voice.
  const audioUrl = await Promise.race([
    speak(aiResponse),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]).catch(() => null);

  if (audioUrl) result.audioUrl = audioUrl;

  return result;
}

/**
 * Transcribes one spoken turn.
 *
 * Voice mode needs the words back on their own, before the reply exists: the user's
 * sentence goes on screen straight away while the partner is still thinking about it,
 * which is what makes the wait feel like a conversation rather than a loading bar.
 */
export async function transcribeTurn(
  audioBase64: string,
  mimeType = 'audio/webm'
): Promise<{ text: string; wordsPerMinute: number; longPauses: number; clarity: number | null }> {
  if (!(await isAIEnabled())) {
    throw new Error('AI Partner is currently disabled by Admin or missing API keys.');
  }

  const audio = Buffer.from(audioBase64, 'base64');
  const transcript = await transcribeAudio(audio, mimeType, { language: 'en' });
  const text = transcript.text.trim();

  if (!text) {
    throw new Error('No speech detected. Please speak clearly into the microphone.');
  }

  return {
    text,
    wordsPerMinute: transcript.wordsPerMinute,
    longPauses: transcript.longPauses,
    clarity: transcript.clarity,
  };
}

/**
 * True when the last few answers have all been very short — someone who has run out of
 * things to say, rather than one reply that just happened to be brief. Three in a row
 * is the bar, so a single "yes" does not trigger the easier questions.
 */
export function isStruggling(
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  latest: string
): boolean {
  const recent = history.filter((h) => h.role === 'user').slice(-2).map((h) => h.content);
  return (
    recent.length === 2 &&
    [...recent, latest].every((txt) => txt.trim().split(/\s+/).filter(Boolean).length < 5)
  );
}

/**
 * Titles and abbreviations whose full stop does not end a sentence.
 *
 * Kept short on purpose: every entry here is a case where the partner would otherwise
 * stop mid-thought and read out a two-word fragment, and the list only has to cover
 * what turns up in conversational English.
 */
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'jr', 'sr',
  'vs', 'etc', 'approx', 'no', 'fig', 'dept', 'est',
]);

/**
 * Peels finished sentences off a growing buffer.
 *
 * A sentence only ends where its punctuation is followed by something else, which is
 * what separates the end of "I agree." from the middle of "3.5 hours". Punctuation
 * alone is not enough, though — "Mr. Smith" clears that bar and is still one sentence —
 * so a full stop after a title or an initial is not treated as a boundary either.
 *
 * Whatever has not yet been settled comes back as `rest`, to be carried into the next
 * chunk. Getting this wrong is audible: the partner speaks each sentence as it lands,
 * so a bad split is a fragment read aloud on its own.
 */
export function takeCompleteSentences(buffer: string): { sentences: string[]; rest: string } {
  const boundary = /([.!?]+)["'\u2019\u201d)\]]*\s/g;
  const sentences: string[] = [];

  let cut = 0;
  let match: RegExpExecArray | null;

  while ((match = boundary.exec(buffer)) !== null) {
    if (match[1] === '.' && !endsSentence(buffer.slice(cut, match.index))) continue;

    const end = match.index + match[0].length;
    const sentence = buffer.slice(cut, end).trim();
    if (sentence) sentences.push(sentence);
    cut = end;
  }

  return { sentences, rest: buffer.slice(cut) };
}

/** False when the full stop about to be cut on belongs to a title or an initial. */
function endsSentence(before: string): boolean {
  const lastWord = /([A-Za-z]+)$/.exec(before)?.[1];
  if (!lastWord) return true;
  // A lone letter is an initial — "J. K. Rowling", "e.g.", "Ph.D."
  if (lastWord.length === 1) return false;
  return !ABBREVIATIONS.has(lastWord.toLowerCase());
}

export interface StreamTurnOptions {
  userText: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userLevel?: string | number;
  userName?: string | null;
  recentSummaries?: string[];
  topic?: string | null;
  /** Voice mode: synthesise each sentence as it completes instead of waiting for the end. */
  speakSentences?: boolean;
  signal?: AbortSignal;
}

export interface StreamTurnHandlers {
  onDelta: (delta: string) => void;
  /** One finished sentence, with its audio when the caller asked for speech. */
  onSentence?: (sentence: string, audioUrl: string | null) => void;
}

/**
 * One turn of the conversation, streamed.
 *
 * The reply arrives token by token, and — in voice mode — is spoken sentence by
 * sentence rather than all at once at the end. Waiting for the whole reply before
 * starting synthesis meant the partner sat silent for the length of the generation
 * plus the length of the synthesis; this way the first sentence is already playing
 * while the last is still being written.
 *
 * Returns the assembled reply so the caller can store it.
 */
export async function streamAIPartnerTurn(
  options: StreamTurnOptions,
  handlers: StreamTurnHandlers
): Promise<string> {
  if (!(await isAIEnabled())) {
    throw new Error('AI Partner is currently disabled by Admin or missing API keys.');
  }

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    {
      role: 'system',
      content: buildLevelSystemPrompt(
        {
          userLevel: options.userLevel,
          userName: options.userName,
          recentSummaries: options.recentSummaries,
          topic: options.topic,
          struggling: isStruggling(options.history, options.userText),
        },
        'text'
      ),
    },
  ];

  for (const item of options.history.slice(-12)) {
    messages.push({ role: item.role, content: item.content });
  }
  messages.push({ role: 'user', content: options.userText });

  // Sentences are handed off one at a time. `pending` holds the tail that has not
  // reached a sentence boundary yet; `queue` serialises synthesis so two sentences
  // cannot come back out of order and be played in the wrong sequence.
  let pending = '';
  let queue: Promise<void> = Promise.resolve();

  const flushSentence = (sentence: string) => {
    const clean = sentence.trim();
    if (!clean || !handlers.onSentence || options.signal?.aborted) return;

    queue = queue.then(async () => {
      if (options.signal?.aborted) return;
      const audioUrl = options.speakSentences
        ? await speak(formatPhoneticsForTTS(clean), undefined, options.signal).catch(() => null)
        : null;
      if (options.signal?.aborted) return;
      handlers.onSentence!(clean, audioUrl);
    });
  };

  const full = await chatStream(
    {
      messages,
      maxTokens: 220,
      temperature: 0.7,
      signal: options.signal,
    },
    (delta) => {
      handlers.onDelta(delta);

      if (!handlers.onSentence) return;

      const { sentences, rest } = takeCompleteSentences(pending + delta);
      pending = rest;
      for (const sentence of sentences) flushSentence(sentence);
    }
  );

  if (handlers.onSentence && pending.trim()) flushSentence(pending);
  await queue;

  return full.trim();
}

/**
 * Picks the one word from a finished reply worth keeping.
 *
 * The one-shot endpoint gets this for free by asking for JSON, which streaming cannot
 * do. Rather than drop the vocabulary prompt from the streamed path — the only thing
 * in a session that a learner takes away with them — it is a second, small call made
 * after the reply is already on screen, so it costs the user nothing in waiting.
 *
 * Returns null freely: most turns should not produce a word, and a failure here is not
 * worth surfacing.
 */
export async function extractVocab(
  reply: string,
  userLevel?: string | number
): Promise<{ word: string; meaning: string; example: string } | null> {
  const levelInfo = mapLevelToCEFR(userLevel);
  if (reply.trim().split(/\s+/).length < 8) return null;

  try {
    const parsed = await chatJSON<{ word?: string; meaning?: string; example?: string }>({
      messages: [
        {
          role: 'system',
          content:
            `A ${levelInfo.label} English learner just read the sentence below.\n` +
            'If it contains ONE word or phrase that is genuinely new or useful at that ' +
            'level, return it as JSON: {"word":"","meaning":"","example":""} with a short ' +
            'plain-English meaning and one example sentence.\n' +
            'If everything in it is ordinary at that level, return {} — that is the ' +
            'common case, and returning nothing is better than returning a word they know.',
        },
        { role: 'user', content: reply.slice(0, 600) },
      ],
      maxTokens: 160,
      temperature: 0.2,
      timeoutMs: 15_000,
    });

    return normalizeVocab(parsed);
  } catch {
    return null;
  }
}

function normalizeVocab(raw: any): { word: string; meaning: string; example: string } | null {
  const word = String(raw?.word || '').trim();
  if (!word || word.length > 60) return null;

  return {
    word,
    meaning: String(raw?.meaning || '').trim().slice(0, 200),
    example: String(raw?.example || '').trim().slice(0, 240),
  };
}

export async function generateTTSAudio(text: string, voice?: string): Promise<string | null> {
  return speak(formatPhoneticsForTTS(text), voice);
}

/** Nudges the English voice towards a passable reading of the Uzbek words we use. */
function formatPhoneticsForTTS(txt: string): string {
  return String(txt || '')
    .replace(/Suhbatdosh AI/gi, 'Soohbahtdosh A I')
    .replace(/Suhbatdosh/gi, 'Soohbahtdosh')
    .replace(/Assalomu alaykum/gi, 'Ahssalohmoo ahlaykoom')
    .replace(/Salom/gi, 'Sahlom')
    .replace(/Rahmat/gi, 'Rahmat');
}

/** Kept for the admin panel, which reports which provider is configured. */
export async function currentProvider(): Promise<string> {
  return (await getSetting('ai_provider')) || 'openai';
}

/**
 * Writes the two-sentence recap that the next session reads back.
 *
 * Kept deliberately short and factual: it goes into a system prompt, so anything
 * longer costs tokens on every turn of the following conversation.
 */
export async function summariseSession(
  history: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<string | null> {
  const userTurns = history.filter((h) => h.role === 'user');
  if (userTurns.length < 2) return null;

  try {
    const summary = await chatText({
      messages: [
        {
          role: 'system',
          content: [
            'Summarise this English practice conversation in at most two sentences.',
            'Write it as a note to yourself for next time, in the second person:',
            'what they talked about, and anything personal worth remembering.',
            'No preamble, no quotes, no bullet points.',
            'Example: "You talked about their new job at a bank in Tashkent. They are nervous about presenting in English."',
          ].join('\n'),
        },
        {
          role: 'user',
          content: history
            .slice(-24)
            .map((h) => `${h.role === 'user' ? 'Them' : 'You'}: ${h.content}`)
            .join('\n'),
        },
      ],
      maxTokens: 120,
      temperature: 0.3,
    });

    const cleaned = summary.trim().replace(/^["']|["']$/g, '');
    return cleaned.length > 10 ? cleaned.slice(0, 600) : null;
  } catch (err: any) {
    console.warn('[ai-partner] summary failed:', err?.message);
    return null;
  }
}

/** The recaps of this user's last few AI sessions, newest first. */
export async function recentSummaries(userId: string, limit = 3): Promise<string[]> {
  try {
    const rows = await prisma.session.findMany({
      where: { userAId: userId, kind: 'ai', summary: { not: null } },
      orderBy: { endedAt: 'desc' },
      take: limit,
      select: { summary: true },
    });
    return rows.map((r) => r.summary!).filter(Boolean);
  } catch (err: any) {
    console.warn('[ai-partner] could not read session memory:', err?.message);
    return [];
  }
}
