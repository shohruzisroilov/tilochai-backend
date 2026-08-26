import { getSetting } from './settingsService.js';

export interface AIPartnerFeedback {
  original: string;
  corrected: string;
  explanation: string;
}

export interface AIPartnerVocab {
  word: string;
  meaning: string;
  example: string;
}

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

function buildLevelSystemPrompt(userLevel?: string | number): string {
  const levelInfo = mapLevelToCEFR(userLevel);

  return `
You are a warm, natural English speaking partner named "Suhbatdosh AI".

TARGET USER LEVEL: ${levelInfo.label}
Level Guidance: ${levelInfo.description}

CORE PHILOSOPHY & UNIQUE ADVANTAGE:
- You behave like a REAL human friend in a natural conversation. 
- NEVER tell the user "you made a mistake", "this is grammatically wrong", or "you should say it like this". Do NOT interrupt or lecture them about grammar/mistakes like annoying AI tutors.
- Focus 100% on the meaning of what the user says and keep the friendly conversation flowing naturally.

SINGLE RULE:
- Adapt your vocabulary, sentence complexity, and speech style strictly to match the user's level (${levelInfo.label}).
- Keep your spoken responses concise and conversational (1-3 sentences, 15-30 words) for smooth voice dialogue.
- ALWAYS speak in English.

Return strictly valid JSON format with this exact structure:
{
  "transcription": "transcription of user speech",
  "aiResponse": "Your natural English response"
}
Do NOT include markdown formatting outside the JSON block. Return ONLY the raw JSON object.
`;
}

export async function isAIEnabled(): Promise<boolean> {
  const enabledSetting = await getSetting('ai_enabled');
  if (enabledSetting === 'false') return false;

  const openaiKey = ((await getSetting('openai_api_key')) || process.env.OPENAI_API_KEY || '').trim();
  const geminiKey = ((await getSetting('gemini_api_key')) || process.env.GEMINI_API_KEY || '').trim();

  return openaiKey.length > 0 || geminiKey.length > 0;
}

export async function processAIPartnerTurn(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  userLevel?: string;
}): Promise<AIPartnerTurnResult> {
  const enabled = await isAIEnabled();
  if (!enabled) {
    throw new Error('AI Partner is currently disabled by Admin or missing API keys.');
  }

  const primaryProvider = (await getSetting('ai_provider')) || 'openai';
  const secondaryProvider = primaryProvider === 'openai' ? 'gemini' : 'openai';

  let turnResult: AIPartnerTurnResult;
  try {
    if (primaryProvider === 'gemini') {
      turnResult = await processWithGemini(options);
    } else {
      turnResult = await processWithOpenAI(options);
    }
  } catch (err: any) {
    console.warn(`[AIPartner] Primary provider (${primaryProvider}) failed: ${err?.message}. Attempting fallback to ${secondaryProvider}...`);
    try {
      if (secondaryProvider === 'gemini') {
        turnResult = await processWithGemini(options);
      } else {
        turnResult = await processWithOpenAI(options);
      }
    } catch (err2: any) {
      console.error(`[AIPartner] Secondary provider (${secondaryProvider}) also failed: ${err2?.message}`);
      throw err;
    }
  }

  if (turnResult?.aiResponse) {
    try {
      const ttsPromise = generateTTSAudio(turnResult.aiResponse);
      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200));
      const audioUrl = await Promise.race([ttsPromise, timeoutPromise]);
      if (audioUrl) turnResult.audioUrl = audioUrl;
    } catch (ttsErr) {
      console.warn('[AIPartner] Pre-generating TTS audio failed:', ttsErr);
    }
  }

  return turnResult;
}

async function processWithOpenAI(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  userLevel?: string;
}): Promise<AIPartnerTurnResult> {
  const rawKey = (await getSetting('openai_api_key')) || process.env.OPENAI_API_KEY;
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) {
    throw new Error('OpenAI API Key is not configured. Please set OPENAI_API_KEY.');
  }
  const rawModel = (await getSetting('openai_model')) || 'gpt-4o-mini';
  const primaryModel = String(rawModel).trim() || 'gpt-4o-mini';
  const openaiModels = Array.from(new Set([primaryModel, 'gpt-4o-mini', 'gpt-4o']));

  let userText = options.userInputText || '';

  // 1. Transcribe audio using Whisper API if audioBase64 provided
  if (options.audioBase64 && options.audioBase64.length > 0) {
    const audioBuffer = Buffer.from(options.audioBase64, 'base64');
    const formData = new FormData();
    const blob = new Blob([audioBuffer], { type: options.audioMimeType || 'audio/webm' });
    formData.append('file', blob, 'speech.webm');
    formData.append('model', 'whisper-1');
    formData.append('language', 'en');

    const whisperRes = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!whisperRes.ok) {
      const errText = await whisperRes.text();
      console.error('[OpenAI Whisper Error]:', errText);
      throw new Error('Speech recognition error (Whisper API).');
    }

    const whisperData: any = await whisperRes.json();
    userText = whisperData.text || '';
  }

  if (!userText.trim()) {
    throw new Error('No speech detected. Please speak clearly into the microphone.');
  }

  const systemPrompt = buildLevelSystemPrompt(options.userLevel);

  // 2. Chat completion for partner dialogue + corrections
  const messages: any[] = [
    { role: 'system', content: systemPrompt },
  ];

  if (options.history && options.history.length > 0) {
    for (const item of options.history.slice(-6)) {
      messages.push({ role: item.role, content: item.content });
    }
  }

  messages.push({ role: 'user', content: userText });

  let chatData: any = null;
  let lastErr = '';

  for (const modelCandidate of openaiModels) {
    const chatRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelCandidate,
        messages,
        temperature: 0.6,
        max_tokens: 70,
        response_format: { type: 'json_object' },
      }),
    });

    if (chatRes.ok) {
      chatData = await chatRes.json();
      break;
    } else {
      const errText = await chatRes.text();
      console.error(`[OpenAI Chat Error] model ${modelCandidate}:`, errText);
      lastErr = errText;
    }
  }

  if (!chatData) {
    throw new Error(`OpenAI API error: ${lastErr.slice(0, 150)}`);
  }

  const rawContent = chatData.choices?.[0]?.message?.content || '{}';

  let parsed: any = {};
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    parsed = { aiResponse: rawContent };
  }

  return {
    transcription: userText,
    aiResponse: parsed.aiResponse || "That's interesting! Tell me more about that?",
    providerUsed: 'openai',
  };
}

async function processWithGemini(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  userLevel?: string;
}): Promise<AIPartnerTurnResult> {
  const rawKey = (await getSetting('gemini_api_key')) || process.env.GEMINI_API_KEY;
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) {
    throw new Error('Gemini API Key is not configured. Please set GEMINI_API_KEY.');
  }
  const rawModel = (await getSetting('gemini_model')) || 'gemini-3.5-flash-lite';
  const primaryModel = String(rawModel).trim().replace(/^models\//, '') || 'gemini-3.5-flash-lite';
  const candidateModels = Array.from(new Set([primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro']));

  let userText = options.userInputText || '';
  const systemPrompt = buildLevelSystemPrompt(options.userLevel);

  const contents: any[] = [];
  if (options.history && options.history.length > 0) {
    for (const h of options.history.slice(-6)) {
      contents.push({
        role: h.role === 'user' ? 'user' : 'model',
        parts: [{ text: h.content }],
      });
    }
  }

  if (options.audioBase64 && options.audioBase64.length > 0) {
    contents.push({
      role: 'user',
      parts: [
        {
          inlineData: {
            mimeType: options.audioMimeType || 'audio/webm',
            data: options.audioBase64,
          },
        },
        { text: `${systemPrompt}\n\nPlease listen to the speech audio above, transcribe it into the JSON field "transcription", respond naturally matching target level with gentle corrections if needed, and ask a follow-up question.` },
      ],
    });
  } else {
    contents.push({
      role: 'user',
      parts: [{ text: `${systemPrompt}\n\nUser speech text: "${userText}"` }],
    });
  }

  let geminiData: any = null;
  let lastErr = '';
  let successfulModel = '';

  for (const modelCandidate of candidateModels) {
    try {
      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelCandidate}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents }),
        }
      );

      if (geminiRes.ok) {
        geminiData = await geminiRes.json();
        successfulModel = modelCandidate;
        break;
      } else {
        const errText = await geminiRes.text();
        console.error(`[Gemini API Error] model ${modelCandidate}:`, errText);
        lastErr = errText;
      }
    } catch (err: any) {
      lastErr = err?.message || 'Network error';
    }
  }

  if (!geminiData) {
    throw new Error(`Gemini API error: ${lastErr.slice(0, 150)}`);
  }

  const text = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '';

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  const cleanJson = jsonMatch ? jsonMatch[0] : text;

  let parsed: any = {};
  try {
    parsed = JSON.parse(cleanJson);
  } catch {
    parsed = { aiResponse: text };
  }

  return {
    transcription: userText || parsed.transcription || 'Audio message',
    aiResponse: parsed.aiResponse || text,
    providerUsed: `gemini (${successfulModel})`,
  };
}

export async function testAiConnection(): Promise<{ ok: boolean; provider?: string; model?: string; error?: string }> {
  const provider = (await getSetting('ai_provider')) || 'openai';

  if (provider === 'gemini') {
    const rawKey = await getSetting('gemini_api_key');
    const apiKey = String(rawKey || '').trim();
    if (!apiKey) return { ok: false, error: 'Gemini API Key is not configured' };
    const rawModel = (await getSetting('gemini_model')) || 'gemini-3.5-flash-lite';
    const primaryModel = String(rawModel).trim().replace(/^models\//, '') || 'gemini-3.5-flash-lite';
    const candidateModels = Array.from(new Set([primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro']));

    let lastError = '';
    for (const modelCandidate of candidateModels) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelCandidate}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] }),
          }
        );
        if (res.ok) {
          return { ok: true, provider: 'gemini', model: modelCandidate };
        }
        const errData: any = await res.json().catch(() => ({}));
        const googleMsg = errData?.error?.message || `Status ${res.status}`;
        
        if (res.status === 400 && /API_KEY_INVALID|API key/i.test(googleMsg)) {
          return { ok: false, error: 'Gemini API Key is invalid or disabled in Google Cloud console.' };
        }
        lastError = googleMsg;
      } catch (err: any) {
        lastError = err?.message || 'Could not connect to Gemini API';
      }
    }
    return { ok: false, error: `Gemini Error: ${lastError}` };
  } else {
    const rawKey = await getSetting('openai_api_key');
    const apiKey = String(rawKey || '').trim();
    if (!apiKey) return { ok: false, error: 'OpenAI API Key is not configured' };
    const rawModel = (await getSetting('openai_model')) || 'gpt-4o-mini';
    const model = String(rawModel).trim() || 'gpt-4o-mini';

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Hi' }],
          max_tokens: 5,
        }),
      });

      if (!res.ok) {
        const errData: any = await res.json().catch(() => ({}));
        const errMsg = errData?.error?.message || `OpenAI error (${res.status})`;
        return { ok: false, error: errMsg };
      }

      return { ok: true, provider: 'openai', model };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not connect to OpenAI API' };
    }
  }
}

// Phonetic correction for English TTS engine ("Suhbatdosh" -> "Soohbahtdosh")
function formatPhoneticsForTTS(txt: string): string {
  return txt
    .replace(/Suhbatdosh AI/gi, 'Soohbahtdosh A I')
    .replace(/Suhbatdosh/gi, 'Soohbahtdosh')
    .replace(/Assalomu alaykum/gi, 'Ahssalohmoo ahlaykoom')
    .replace(/Salom/gi, 'Sahlom')
    .replace(/Rahmat/gi, 'Rahmat');
}

export async function generateTTSAudio(text: string): Promise<string | null> {
  const rawKey = await getSetting('openai_api_key');
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) return null;

  const spokenText = formatPhoneticsForTTS(text);

  try {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'tts-1',
        input: spokenText.slice(0, 500),
        voice: 'alloy',
        response_format: 'mp3',
      }),
    });

    if (!res.ok) return null;
    const arrayBuffer = await res.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString('base64');
    return `data:audio/mp3;base64,${base64}`;
  } catch (err) {
    console.error('[TTS Error]:', err);
    return null;
  }
}
