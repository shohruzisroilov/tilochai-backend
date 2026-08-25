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
}

const SYSTEM_PROMPT = `
You are a warm, friendly, and encouraging English Speaking Partner.
Your goal is to have a natural, casual, and enjoyable conversation with the user to help them practice speaking English fluently.

Guidelines:
1. Respond naturally and conversationally to what the user said (2-4 sentences).
2. If the user made a noticeable grammar or vocabulary mistake, gently mention the correct phrasing naturally inside your response (for example: "By the way, instead of 'I goes', it's better to say 'I went'!").
3. Always ask an engaging, simple follow-up question to keep the conversation flowing smoothly.
4. Keep the tone relaxed, positive, and easy to understand.

Return strictly valid JSON format with this exact structure:
{
  "transcription": "transcription of user speech if audio was provided, or original text",
  "aiResponse": "Your warm, natural response with gentle correction (if any) + follow-up question"
}
Do NOT include markdown formatting outside the JSON block. Return ONLY the raw JSON object.
`;

export async function processAIPartnerTurn(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<AIPartnerTurnResult> {
  const provider = (await getSetting('ai_provider')) || 'openai';

  if (provider === 'gemini') {
    return processWithGemini(options);
  } else {
    return processWithOpenAI(options);
  }
}

async function processWithOpenAI(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}): Promise<AIPartnerTurnResult> {
  const rawKey = await getSetting('openai_api_key');
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) {
    throw new Error('OpenAI API Key is not configured. Please set the API key in Admin panel.');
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
    throw new Error('No audio speech or text input was provided.');
  }

  // 2. Chat completion for partner dialogue + corrections
  const messages: any[] = [
    { role: 'system', content: SYSTEM_PROMPT },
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
}): Promise<AIPartnerTurnResult> {
  const rawKey = await getSetting('gemini_api_key');
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) {
    throw new Error('Gemini API Key is not configured. Please set the API key in Admin panel.');
  }
  const rawModel = (await getSetting('gemini_model')) || 'gemini-3.5-flash-lite';
  const primaryModel = String(rawModel).trim().replace(/^models\//, '') || 'gemini-3.5-flash-lite';
  const candidateModels = Array.from(new Set([primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.5-flash']));

  let userText = options.userInputText || '';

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
        { text: `${SYSTEM_PROMPT}\n\nPlease listen to the speech audio above, transcribe it into the JSON field "transcription", respond naturally with gentle corrections if needed, and ask a follow-up question.` },
      ],
    });
  } else {
    contents.push({
      role: 'user',
      parts: [{ text: `${SYSTEM_PROMPT}\n\nUser speech text: "${userText}"` }],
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
    const candidateModels = Array.from(new Set([primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.5-flash']));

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

export async function generateTTSAudio(text: string): Promise<string | null> {
  const rawKey = await getSetting('openai_api_key');
  const apiKey = String(rawKey || '').trim();
  if (!apiKey) return null;

  try {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'tts-1',
        input: text.slice(0, 500),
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
