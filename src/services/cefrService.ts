import { GoogleGenAI, Type } from '@google/genai';
import { getSetting } from './settingsService.js';

const FALLBACK_MODEL = 'gemini-3.5-flash-lite';

async function resolveKey(): Promise<string> {
  const dbKey = String((await getSetting('gemini_api_key')) || '').trim();
  if (dbKey) return dbKey;
  return String(process.env.GEMINI_API_KEY || '').trim();
}

async function getClient(): Promise<GoogleGenAI | null> {
  const key = await resolveKey();
  if (!key) return null;
  return new GoogleGenAI({ apiKey: key });
}

async function getModel(): Promise<string> {
  const dbModel = String((await getSetting('gemini_model')) || '').trim();
  if (dbModel) return dbModel;
  return String(process.env.GEMINI_MODEL || '').trim() || FALLBACK_MODEL;
}

const CRITERION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    score: { type: Type.STRING, description: 'Score out of 18 or CEFR rating' },
    comment: { type: Type.STRING, description: 'Detailed feedback comment' },
  },
  required: ['score', 'comment'],
};

const CEFR_FEEDBACK_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    cefrLevel: {
      type: Type.STRING,
      description: 'Estimated CEFR Level: A1, A2, B1, B2, or C1',
    },
    estimatedScore: {
      type: Type.STRING,
      description: 'Estimated score out of 75, e.g. "58 / 75 (AI ESTIMATED SPEAKING SCORE)"',
    },
    partPerformance: {
      type: Type.OBJECT,
      properties: {
        part1_1: CRITERION_SCHEMA,
        part1_2: CRITERION_SCHEMA,
        part2: CRITERION_SCHEMA,
        part3: CRITERION_SCHEMA,
      },
      required: ['part1_1', 'part1_2', 'part2', 'part3'],
    },
    skills: {
      type: Type.OBJECT,
      properties: {
        fluency: CRITERION_SCHEMA,
        vocabulary: CRITERION_SCHEMA,
        grammar: CRITERION_SCHEMA,
        pronunciation: CRITERION_SCHEMA,
      },
      required: ['fluency', 'vocabulary', 'grammar', 'pronunciation'],
    },
    strengths: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3-5 specific strengths of the candidate',
    },
    weaknesses: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3-5 main problem areas of the candidate',
    },
    improvementPlan: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '3-5 concrete actionable recommendations for improvement',
    },
  },
  required: [
    'cefrLevel',
    'estimatedScore',
    'partPerformance',
    'skills',
    'strengths',
    'weaknesses',
    'improvementPlan',
  ],
};

export interface CefrAnswerItem {
  part: string;
  question: string;
  audio?: Buffer | null;
  mime?: string;
  durationMs?: number;
}

export async function gradeCefrTest(answers: CefrAnswerItem[]): Promise<any> {
  const client = await getClient();
  if (!client) {
    throw new Error('Gemini API key is not configured');
  }

  const model = await getModel();

  const systemPrompt = `You are an official examiner evaluating the Multilevel Speaking examination.

Follow the official evaluation principles:
1. Determine the estimated CEFR Level: A1, A2, B1, B2, or C1.
2. Determine the Estimated Speaking Score out of 75 (clearly label it as "AI ESTIMATED SPEAKING SCORE").
3. Evaluate Part 1.1 (A1/A2), Part 1.2 (B1), Part 2 (B2), and Part 3 (C1).
4. Evaluate four skills: Fluency & Coherence, Vocabulary, Grammar, Pronunciation.
5. Provide 3-5 specific strengths, 3-5 main weaknesses, and 3-5 actionable improvement recommendations.

Evaluate accurately and objectively. Output valid JSON in the requested schema.`;

  const contentsParts: any[] = [{ text: systemPrompt }];

  answers.forEach((ans, idx) => {
    contentsParts.push({
      text: `\n--- Answer #${idx + 1} (Part ${ans.part}) ---\nQuestion: "${ans.question}"\nDuration: ${Math.round((ans.durationMs || 0) / 1000)} seconds`,
    });

    if (ans.audio && ans.audio.length > 0) {
      const mimeType = (ans.mime || 'audio/webm').split(';')[0].trim();
      contentsParts.push({
        inlineData: {
          mimeType: mimeType.startsWith('audio/') ? mimeType : 'audio/webm',
          data: ans.audio.toString('base64'),
        },
      });
    }
  });

  const candidateModels = Array.from(new Set([model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash']));
  let lastErr: any = null;
  let responseText = '';

  for (const m of candidateModels) {
    try {
      const response = await client.models.generateContent({
        model: m,
        contents: [{ role: 'user', parts: contentsParts }],
        config: {
          maxOutputTokens: 2500,
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: CEFR_FEEDBACK_SCHEMA as any,
        },
      });
      responseText = String(response.text || '').trim();
      if (responseText) break;
    } catch (err: any) {
      lastErr = err;
      console.warn(`[cefr-service] Model "${m}" failed: ${err?.message}. Retrying next...`);
    }
  }

  if (!responseText) {
    throw lastErr || new Error('Failed to generate CEFR grading response from Gemini API');
  }

  try {
    return JSON.parse(responseText);
  } catch (err) {
    console.error('[cefr-service] Json parse error:', responseText);
    throw new Error('Failed to parse CEFR feedback JSON');
  }
}
