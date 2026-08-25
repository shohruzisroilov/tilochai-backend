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

export interface AIPartnerRephrase {
  simpleCorrect: string;
  band75Style: string;
  nativeStyle: string;
}

export interface AIPartnerTurnResult {
  transcription: string;
  aiResponse: string;
  corrections: AIPartnerFeedback[];
  vocabularyTips: AIPartnerVocab[];
  rephraseVariations?: AIPartnerRephrase;
  providerUsed: string;
}

function buildSystemPrompt(topic?: string, speakingMode?: string): string {
  const modeInstruction =
    speakingMode === 'ielts_part1'
      ? 'Mode: IELTS Speaking Part 1 (Short personal questions about daily life).'
      : speakingMode === 'ielts_part2'
      ? 'Mode: IELTS Speaking Part 2 (Cue Card topic. Ask user to speak continuously and provide guidance).'
      : speakingMode === 'ielts_part3'
      ? 'Mode: IELTS Speaking Part 3 (In-depth analytical and abstract discussion questions).'
      : speakingMode === 'job_interview'
      ? 'Mode: Professional Job Interview Practice (Behavioral and situational questions).'
      : 'Mode: General Fluent English Speaking Practice.';

  const topicInstruction = topic ? `Selected Topic: "${topic}". Focus your follow-up question and vocabulary around this topic.` : '';

  return `
You are an encouraging, expert IELTS Speaking Partner and English Coach.
Your objective is to have a dynamic, natural speaking practice conversation with the user to help them improve their English fluency, vocabulary, and grammar.

Context:
${modeInstruction}
${topicInstruction}

Rules:
1. Respond to what the user said in a natural, friendly manner (2-4 sentences).
2. Analyze the user's input for any grammar, preposition, tense, or expression errors. Provide clear, helpful corrections if any exist.
3. Suggest 1-2 Band 7.5+ advanced vocabulary words relevant to the topic.
4. Provide 3 distinct rephrasings of the user's input:
   - "simpleCorrect": Simple, grammatically flawless version.
   - "band75Style": IELTS Band 7.5+ academic version with rich vocabulary.
   - "nativeStyle": Natural native speaker idiomatic phrasing.
5. Always ask a natural, engaging follow-up question to keep the Speaking practice going!

Return strictly valid JSON format with this exact structure:
{
  "transcription": "transcription of user speech if audio was provided, or original text",
  "aiResponse": "Your encouraging response + follow-up question",
  "corrections": [
    { "original": "what user said wrong", "corrected": "better natural phrasing", "explanation": "short grammatical reason" }
  ],
  "vocabularyTips": [
    { "word": "advanced word", "meaning": "short definition", "example": "example sentence" }
  ],
  "rephraseVariations": {
    "simpleCorrect": "Grammatically correct version",
    "band75Style": "IELTS Band 7.5+ academic version",
    "nativeStyle": "Native speaker idiomatic phrasing"
  }
}
Do NOT include markdown formatting outside the JSON block. Return ONLY the raw JSON object.
`;
}

export async function processAIPartnerTurn(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  topic?: string;
  speakingMode?: 'general' | 'ielts_part1' | 'ielts_part2' | 'ielts_part3' | 'job_interview';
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
  topic?: string;
  speakingMode?: 'general' | 'ielts_part1' | 'ielts_part2' | 'ielts_part3' | 'job_interview';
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

  const systemPrompt = buildSystemPrompt(options.topic, options.speakingMode);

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
    parsed = { aiResponse: rawContent, corrections: [], vocabularyTips: [] };
  }

  return {
    transcription: userText,
    aiResponse: parsed.aiResponse || "That's very interesting! Can you tell me more about your thoughts on this?",
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    vocabularyTips: Array.isArray(parsed.vocabularyTips) ? parsed.vocabularyTips : [],
    rephraseVariations: parsed.rephraseVariations || undefined,
    providerUsed: 'openai',
  };
}

async function processWithGemini(options: {
  userInputText?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  topic?: string;
  speakingMode?: 'general' | 'ielts_part1' | 'ielts_part2' | 'ielts_part3' | 'job_interview';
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

  const systemPrompt = buildSystemPrompt(options.topic, options.speakingMode);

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
        { text: `${systemPrompt}\n\nPlease listen to the audio speech above, transcribe it into the JSON field "transcription", analyze grammar/vocab mistakes, provide 3 rephrase variations, feedback, and ask a follow-up question.` },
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
    parsed = { aiResponse: text, corrections: [], vocabularyTips: [] };
  }

  return {
    transcription: userText || parsed.transcription || 'Audio message',
    aiResponse: parsed.aiResponse || text,
    corrections: Array.isArray(parsed.corrections) ? parsed.corrections : [],
    vocabularyTips: Array.isArray(parsed.vocabularyTips) ? parsed.vocabularyTips : [],
    rephraseVariations: parsed.rephraseVariations || undefined,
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
