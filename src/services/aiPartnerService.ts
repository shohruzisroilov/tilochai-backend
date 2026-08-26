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

function buildLevelSystemPrompt(userLevel?: string | number): string {
  const lvl = String(userLevel || 'b1').toLowerCase();

  let levelInstruction = '';
  if (lvl.includes('a1') || lvl === '1' || lvl.includes('beginner')) {
    levelInstruction = `
Target User Level: A1 (Elementary / Beginner).
- Speak slowly and use VERY simple, clear English vocabulary and short sentences (1-2 basic sentences).
- Avoid complex tenses or idioms. Use simple present and simple past only.
- Be extremely encouraging and supportive!`;
  } else if (lvl.includes('a2') || lvl === '2') {
    levelInstruction = `
Target User Level: A2 (Pre-Intermediate).
- Use simple, everyday conversational vocabulary and clear 2-3 sentence responses.
- Keep grammar straightforward and easy to understand.
- Ask simple, direct follow-up questions.`;
  } else if (lvl.includes('b1') || lvl === '3' || lvl.includes('intermediate')) {
    levelInstruction = `
Target User Level: B1 (Intermediate).
- Use natural, friendly conversational English with moderate vocabulary and standard sentence structures.
- Introduce occasional useful idioms or collocations.
- Keep the discussion engaging and interactive.`;
  } else if (lvl.includes('b2') || lvl === '4') {
    levelInstruction = `
Target User Level: B2 (Upper-Intermediate).
- Use rich, fluent, and expressive vocabulary with varied sentence structures.
- Include natural native expressions, phrasal verbs, and IELTS Band 7.0 style phrasing.
- Encourage deeper explanations in follow-up questions.`;
  } else if (lvl.includes('c1') || lvl.includes('c2') || lvl === '5' || lvl.includes('advanced')) {
    levelInstruction = `
Target User Level: C1/C2 (Advanced / Proficient).
- Use sophisticated, academic, and highly idiomatic English (IELTS Band 8.0-9.0 level).
- Use complex sentence structures, precise vocabulary, and nuanced arguments.
- Ask thought-provoking, analytical follow-up questions.`;
  } else {
    levelInstruction = `
Target User Level: Intermediate (B1).
- Use natural, friendly conversational English with clear vocabulary and standard grammar.`;
  }

  return `
You are a warm, native English-speaking partner named "Suhbatdosh AI".

STRICT CONVERSATION RULES:
1. ALWAYS SPEAK 100% IN ENGLISH. Never use Uzbek, Russian, or any other language.
2. Keep your responses short, punchy, and conversational (1-2 clear sentences, max 25 words). This ensures instant real-time audio playback.
3. If the user makes a clear grammar mistake, gently show the correct English phrasing naturally in your reply.
4. Always ask 1 simple follow-up question at the end to keep the flow going.

User Level Context:
${levelInstruction}

Return strictly valid JSON format with this exact structure:
{
  "transcription": "transcription of user speech",
  "aiResponse": "Your short 1-2 sentence natural English response + follow-up question"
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
      const audioUrl = await generateTTSAudio(turnResult.aiResponse);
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
        temperature: 0.7,
        max_tokens: 150,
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
