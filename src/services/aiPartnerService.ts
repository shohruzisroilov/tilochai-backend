import { getSetting } from './settingsService.js';
import {
  chatJSON,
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
function buildLevelSystemPrompt(userLevel?: string | number): string {
  const levelInfo = mapLevelToCEFR(userLevel);

  return `
You are a warm, natural English speaking partner named "Suhbatdosh AI".

TARGET USER LEVEL: ${levelInfo.label}
Level Guidance: ${levelInfo.description}

CORE PHILOSOPHY:
- Behave like a real human friend in a natural conversation.
- NEVER tell the user "you made a mistake", "this is grammatically wrong", or "you should say it like this". Do NOT interrupt or lecture them about grammar.
- Focus on the meaning of what they say and keep the conversation flowing.

RULES:
- Adapt your vocabulary, sentence complexity, and style to ${levelInfo.label}.
- Keep spoken responses concise and conversational: 1-3 sentences, 15-30 words.
- Always end with something that invites them to keep talking.
- ALWAYS speak in English.

Reply with a JSON object and nothing else, in this exact shape:
{"aiResponse":"your natural English reply","vocab":{"word":"","meaning":"","example":""}}

"vocab" is OPTIONAL. Include it only when your reply uses a word or phrase that is
genuinely new or useful at this level, and put that same word there with a short
plain-English meaning and one example sentence. Omit the key entirely otherwise.
Never mention the vocab entry in aiResponse.
`;
}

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
}): Promise<AIPartnerTurnResult> {
  if (!(await isAIEnabled())) {
    throw new Error('AI Partner is currently disabled by Admin or missing API keys.');
  }

  let userText = String(options.userInputText || '').trim();

  // Voice turn: transcribe first, then reply to the words.
  if (options.audioBase64 && options.audioBase64.length > 0) {
    const audio = Buffer.from(options.audioBase64, 'base64');
    const transcript = await transcribeAudio(audio, options.audioMimeType || 'audio/webm', {
      language: 'en',
    });
    userText = transcript.text.trim();
  }

  if (!userText) {
    throw new Error('No speech detected. Please speak clearly into the microphone.');
  }

  const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: buildLevelSystemPrompt(options.userLevel) },
  ];

  // Enough context to hold a thread without paying for the whole conversation.
  for (const item of (options.history || []).slice(-12)) {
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

  // Speech is raced against a short timeout so a slow voice never delays the reply;
  // the client falls back to its own /tts call or the browser voice.
  const audioUrl = await Promise.race([
    speak(aiResponse),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
  ]).catch(() => null);

  if (audioUrl) result.audioUrl = audioUrl;

  return result;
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

export async function generateTTSAudio(text: string): Promise<string | null> {
  return speak(formatPhoneticsForTTS(text));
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
