import { GoogleGenAI, ApiError, Type } from '@google/genai';
import { getSetting, maskSecret } from './settingsService.js';
import appConfig from '../config/env.js';
import {
  GEMINI_MODEL_CHAIN,
  DEFAULT_GEMINI_MODEL,
  isSupportedGeminiModel,
} from '../config/geminiModels.js';

// Model chain lives in config/geminiModels.ts — this key cannot call Gemini < 3.
const FALLBACK_MODEL = DEFAULT_GEMINI_MODEL;
const MODEL_PREFERENCE: readonly string[] = GEMINI_MODEL_CHAIN;

const PRICEY_RE = /(pro|ultra|thinking)/i;

function isPreviewModel(name: string): boolean {
  return /(preview|experimental|-exp\b|-exp-|antigravity)/i.test(String(name || ''));
}

const MAX_TOKENS = 2600;
const AUDIO_BUDGET_BYTES = 12 * 1024 * 1024;

let _client: GoogleGenAI | null = null;
let _clientKey: string | null = null;
let _warned = false;

let _autoModel: string | null = null;
let _autoModelKey: string | null = null;
const _badModels = new Set<string>();

let _lastError: { at: string; message: string } | null = null;
let _lastModel: string | null = null;

function noteError(message: string) {
  _lastError = { at: new Date().toISOString(), message };
}

function clearError() {
  _lastError = null;
}

async function resolveKey(): Promise<{ key: string; source: 'panel' | 'env' | null }> {
  const fromDb = String((await getSetting('gemini_api_key')) || '').trim();
  if (fromDb) return { key: fromDb, source: 'panel' };

  const fromEnv = String(process.env.GEMINI_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };

  return { key: '', source: null };
}

async function manualModel(): Promise<string> {
  const fromDb = String((await getSetting('gemini_model')) || '').trim();
  return fromDb || String(process.env.GEMINI_MODEL || '').trim();
}

async function resolveAutoModel(): Promise<string> {
  const { key } = await resolveKey();
  if (!key) return FALLBACK_MODEL;
  if (_autoModel && _autoModelKey === key) return _autoModel;

  const list = await listModels();
  if (!list.ok || !list.models || !list.models.length) return FALLBACK_MODEL;

  const models = list.models;
  const available = new Set(models);
  const usable = (m: string) => available.has(m) && !_badModels.has(m);
  const ok = (m: string) =>
    isSupportedGeminiModel(m) && !isPreviewModel(m) && !PRICEY_RE.test(m) && !_badModels.has(m);

  const picked =
    MODEL_PREFERENCE.find(usable) ||
    models.find((m) => /flash/i.test(m) && !/lite/i.test(m) && ok(m)) ||
    models.find((m) => /flash/i.test(m) && ok(m)) ||
    models.find(ok) ||
    FALLBACK_MODEL;

  _autoModel = picked;
  _autoModelKey = key;
  console.log(`[ielts] model auto-selected: ${picked}`);
  return picked;
}

export async function getModel(): Promise<string> {
  return (await manualModel()) || (await resolveAutoModel());
}

export async function isAiEnabled(): Promise<boolean> {
  const enabledSetting = await getSetting('ai_enabled');
  if (enabledSetting === 'false') return false;
  const { key } = await resolveKey();
  return Boolean(key);
}

export async function describeKey() {
  const { key, source } = await resolveKey();
  const manual = await manualModel();
  return {
    configured: Boolean(key),
    source,
    masked: maskSecret(key),
    model: manual || (key ? await resolveAutoModel() : FALLBACK_MODEL),
    modelAuto: !manual,
    fallbackModel: FALLBACK_MODEL,
    lastError: _lastError,
  };
}

async function getClient(): Promise<GoogleGenAI | null> {
  const { key } = await resolveKey();
  if (!key) return null;

  if (!_client || _clientKey !== key) {
    _client = new GoogleGenAI({ apiKey: key });
    _clientKey = key;
    _warned = false;
    clearError();
    _autoModel = null;
    _badModels.clear();
  }
  return _client;
}

const BAND_VALUES = [
  '3.0', '3.5', '4.0', '4.5', '5.0', '5.5', '6.0', '6.5',
  '7.0', '7.5', '8.0', '8.5', '9.0',
];

const CRITERION = {
  type: Type.OBJECT,
  properties: {
    band: { type: Type.STRING, enum: BAND_VALUES, description: 'Band for this criterion.' },
    comment: {
      type: Type.STRING,
      description:
        'Three or four sentences: first what the candidate did well at this band, quoting them, ' +
        'then what is holding the band back and what would lift it.',
    },
  },
  required: ['band', 'comment'],
};

const FEEDBACK_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    fluency: CRITERION,
    lexical: CRITERION,
    grammar: CRITERION,
    pronunciation: CRITERION,
    partNotes: {
      type: Type.OBJECT,
      description: 'One sentence on how the candidate handled each part of the test.',
      properties: {
        part1: { type: Type.STRING },
        part2: { type: Type.STRING },
        part3: { type: Type.STRING },
      },
      required: ['part1', 'part2', 'part3'],
    },
    fixes: {
      type: Type.ARRAY,
      description: 'Three to five things the candidate actually said, rewritten at a higher band.',
      items: {
        type: Type.OBJECT,
        properties: {
          said: { type: Type.STRING, description: 'What the candidate actually said.' },
          better: { type: Type.STRING, description: 'A stronger way to say it.' },
          why: { type: Type.STRING, description: 'Why it is better, in under twelve words.' },
        },
        required: ['said', 'better', 'why'],
      },
    },
    strongPoints: {
      type: Type.ARRAY,
      description: 'The candidate strongest performance areas.',
      items: { type: Type.STRING },
    },
    mainProblems: {
      type: Type.ARRAY,
      description: 'The candidate main weaknesses or key problem areas.',
      items: { type: Type.STRING },
    },
    betterAnswer: {
      type: Type.OBJECT,
      description: 'A short example showing how the candidate could improve one of their weaker answers.',
      properties: {
        original: { type: Type.STRING },
        improved: { type: Type.STRING },
        explanation: { type: Type.STRING },
      },
      required: ['original', 'improved', 'explanation'],
    },
    advice: {
      type: Type.STRING,
      description:
        'Three to five specific actionable recommendations on how to improve.',
    },
  },
  required: ['fluency', 'lexical', 'grammar', 'pronunciation', 'partNotes', 'fixes', 'advice'],
};

const JSON_INSTRUCTION = [
  '',
  '# Output',
  'Reply with a JSON object and nothing else, in this exact shape:',
  '{"fluency":{"band":"6.0","comment":""},"lexical":{"band":"6.0","comment":""},' +
    '"grammar":{"band":"6.0","comment":""},"pronunciation":{"band":"6.0","comment":""},' +
    '"partNotes":{"part1":"","part2":"","part3":""},' +
    '"fixes":[{"said":"","better":"","why":""}],"advice":""}',
  'Every band must be one of: ' + BAND_VALUES.join(', ') + '.',
].join('\n');

const SYSTEM = [
  'You are a certified IELTS Speaking examiner marking a practice test.',
  '',
  'You will receive the audio of a candidate answering IELTS Speaking questions, in order.',
  'Each answer is labelled with its part and the exact question that was asked.',
  '',
  '# Marking',
  'Mark the candidate on the four official IELTS Speaking criteria, each on the 0-9 band scale:',
  'Fluency and Coherence, Lexical Resource, Grammatical Range and Accuracy, and Pronunciation.',
  'Apply the public band descriptors as written. A band is a description of performance, not a reward for effort.',
  '',
  '# Rules you must not break',
  'Mark accurately, neither harshly nor generously.',
  'Every band must be justified by something the candidate actually said. Quote them.',
  'Judge Pronunciation from the audio itself.',
  'No markdown, no bullet characters, no emoji — the app formats it.',
].join('\n');

const MODE_NOTE = {
  quick:
    '\n\n# This test\n' +
    'This is a short practice test: Part 1 only, three questions, about three minutes.',
  full:
    '\n\n# This test\n' +
    'This is a full test: Part 1, Part 2 and Part 3. Mark it as a complete Speaking test.',
};

function normalizeMime(mime?: string): string {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (!m || m === 'audio/' || !m.startsWith('audio/')) return 'audio/mp4';

  const allowed = [
    'audio/webm', 'audio/ogg', 'audio/opus', 'audio/mp4', 'audio/aac',
    'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/flac',
  ];
  if (allowed.includes(m)) return m;

  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac') || m.includes('3gp') || m.includes('mov')) {
    return 'audio/mp4';
  }
  if (m.includes('webm')) return 'audio/webm';
  if (m.includes('ogg') || m.includes('opus')) return 'audio/ogg';
  if (m.includes('wav')) return 'audio/wav';
  if (m.includes('mp3') || m.includes('mpeg')) return 'audio/mpeg';

  return 'audio/mp4';
}

function secs(ms?: number): number {
  return Math.round((Number(ms) || 0) / 1000);
}

function normalizeBand(raw: any): string | null {
  const n = parseFloat(String(raw ?? '').replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(Math.max(n, 0), 9);
  return (Math.round(clamped * 2) / 2).toFixed(1);
}

function overallBand(bands: Array<string | null>): string | null {
  const nums = bands.map((b) => parseFloat(b || '')).filter(Number.isFinite);
  if (nums.length !== 4) return null;
  const avg = nums.reduce((a, b) => a + b, 0) / 4;
  return (Math.round(avg * 2) / 2).toFixed(1);
}

function parseCriterion(obj: any) {
  return {
    band: normalizeBand(obj?.band) || '0.0',
    comment: String(obj?.comment || '').slice(0, 1200),
  };
}

const CALL_PLANS = [
  { schema: true },
  { schema: false },
];

const _modelPlan = new Map<string, number>();

export interface AnswerItem {
  part: number;
  question: string;
  audio?: Buffer | null;
  mime?: string;
  durationMs?: number;
}

export async function gradeTest({ answers, mode = 'full' }: { answers: AnswerItem[]; mode?: 'quick' | 'full' }) {
  const client = await getClient();
  if (!client) throw new Error('AI is not configured');

  const parts: any[] = [];
  let used = 0;
  let dropped = 0;

  parts.push({
    text:
      (mode === 'quick'
        ? 'Here is the short Part 1 test, in order.'
        : 'Here is the full test, in order.') +
      ' Each answer follows the question it responds to.\n' +
      'Mark the candidate now.',
  });

  for (const a of answers) {
    const label = `\n[Part ${a.part}] EXAMINER: ${a.question}\nCANDIDATE (${secs(a.durationMs)}s):`;

    if (!a.audio || !a.audio.length) {
      parts.push({ text: `${label} (no answer recorded)` });
      continue;
    }
    if (used + a.audio.length > AUDIO_BUDGET_BYTES) {
      dropped += 1;
      parts.push({ text: `${label} (recording not included)` });
      continue;
    }

    used += a.audio.length;
    parts.push({ text: label });
    parts.push({
      inlineData: {
        mimeType: normalizeMime(a.mime),
        data: a.audio.toString('base64'),
      },
    });
  }

  if (dropped) console.warn(`[ielts] ${dropped} recordings exceeded size limit`);

  const model = await getModel();
  _lastModel = model;

  try {
    return await callModel(client, model, parts, mode);
  } catch (err: any) {
    if (statusOf(err) !== 404 || (await manualModel())) throw err;

    _badModels.add(model);
    _autoModel = null;
    const next = await getModel();
    if (next === model) throw err;

    console.warn(`[ielts] "${model}" not found — retrying with "${next}"`);
    _lastModel = next;
    return await callModel(client, next, parts, mode);
  }
}

async function callModel(client: GoogleGenAI, model: string, parts: any[], mode: 'quick' | 'full' = 'full') {
  let planIdx = _modelPlan.get(model) ?? 0;
  let lastErr: any;
  const system = SYSTEM + (MODE_NOTE[mode] || MODE_NOTE.full);

  while (planIdx < CALL_PLANS.length) {
    const plan = CALL_PLANS[planIdx];
    const config: any = {
      systemInstruction: plan.schema ? system : system + JSON_INSTRUCTION,
      maxOutputTokens: MAX_TOKENS,
    };
    if (plan.schema) {
      config.responseMimeType = 'application/json';
      config.responseSchema = FEEDBACK_SCHEMA;
    }

    try {
      const response = await client.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config,
      });

      _modelPlan.set(model, planIdx);
      const feedback = parseFeedback(response.text);
      clearError();
      return feedback;
    } catch (err: any) {
      lastErr = err;
      if (!isBadArgument(err)) throw err;

      planIdx += 1;
      if (planIdx < CALL_PLANS.length) {
        console.warn(`[ielts] "${model}" fell back to plan ${planIdx} (400 INVALID_ARGUMENT)`);
        _modelPlan.set(model, planIdx);
      }
    }
  }

  if (!(await manualModel())) {
    _badModels.add(model);
    _autoModel = null;
    console.warn(`[ielts] "${model}" marked bad`);
  }

  throw lastErr;
}

function parseFeedback(raw: string | undefined) {
  const text = String(raw || '').trim();
  const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Feedback parse failed');

  const obj = JSON.parse(unfenced.slice(start, end + 1));

  const fluency = parseCriterion(obj.fluency);
  const lexical = parseCriterion(obj.lexical);
  const grammar = parseCriterion(obj.grammar);
  const pronunciation = parseCriterion(obj.pronunciation);

  return {
    overall: overallBand([fluency.band, lexical.band, grammar.band, pronunciation.band]) || '0.0',
    fluency,
    lexical,
    grammar,
    pronunciation,
    partNotes: {
      part1: String(obj.partNotes?.part1 || ''),
      part2: String(obj.partNotes?.part2 || ''),
      part3: String(obj.partNotes?.part3 || ''),
    },
    fixes: Array.isArray(obj.fixes)
      ? obj.fixes
          .slice(0, 5)
          .map((f: any) => ({
            said: String(f?.said || '').slice(0, 400),
            better: String(f?.better || '').slice(0, 400),
            why: String(f?.why || '').slice(0, 200),
          }))
          .filter((f: any) => f.said && f.better)
      : [],
    advice: String(obj.advice || '').slice(0, 800),
  };
}

function statusOf(err: any): number {
  return err instanceof ApiError && Number.isInteger(err.status) ? err.status : 0;
}

function isKeyProblem(err: any): boolean {
  const status = statusOf(err);
  if (status === 401 || status === 403) return true;
  return status === 400 && /api[_ ]?key/i.test(err?.message || '');
}

function isBadArgument(err: any): boolean {
  return statusOf(err) === 400 && !isKeyProblem(err);
}

function retryAfterOf(err: any): number {
  const m = /retryDelay["'\s:]+(\d+(?:\.\d+)?)s/i.exec(String(err?.message || ''));
  const secs = m ? Math.ceil(Number(m[1])) : 0;
  return Math.min(Math.max(secs || 30, 5), 120);
}

export function describeError(err: any) {
  const status = statusOf(err);

  if (status === 429) {
    const retryAfter = retryAfterOf(err);
    noteError(
      isPreviewModel(_lastModel || '')
        ? `Rate limit hit (429, ~${retryAfter}s). "${_lastModel}" preview model.`
        : `Rate limit hit (429, ~${retryAfter}s).`
    );
    return {
      status: 429,
      message: 'The examiner is busy right now. Try again in a moment.',
      retryAfter,
    };
  }
  if (isKeyProblem(err)) {
    if (!_warned) {
      console.error('[ielts] Gemini key invalid');
      _warned = true;
    }
    noteError('Key rejected.');
    return { status: 503, message: 'Marking is unavailable right now.' };
  }
  if (status === 404) {
    noteError('Model not found or not available.');
    return { status: 503, message: 'Marking is unavailable right now.' };
  }
  if (status === 413 || /too large|payload/i.test(err?.message || '')) {
    noteError('Audio recording too large.');
    return { status: 502, message: 'The recording was too large to mark.' };
  }
  if (status >= 500) {
    noteError(`Google server error (${status}).`);
    return { status: 502, message: 'Marking failed. Try again.' };
  }
  if (status) {
    noteError(`API error (${status}): ${String(err.message || '').slice(0, 200)}`);
    return { status: 502, message: 'Marking failed. Try again.' };
  }
  noteError(`Could not connect: ${String(err?.message || err).slice(0, 200)}`);
  return { status: 503, message: 'Could not reach the examiner. Try again.' };
}

export async function listModels() {
  const client = await getClient();
  if (!client) return { ok: false, error: 'Key not set' };

  try {
    const pager = await client.models.list();
    const names: string[] = [];
    for await (const m of pager) {
      const name = String(m.name || '').replace(/^models\//, '');
      if (!name) continue;
      if (/embedding|aqa|imagen|veo|tts|image|antigravity|agent|live/i.test(name)) continue;
      names.push(name);
      if (names.length >= 60) break;
    }
    return { ok: true, models: names.sort() };
  } catch (err: any) {
    if (isKeyProblem(err)) return { ok: false, error: 'Key invalid or revoked' };
    console.error('[ielts] models.list error:', err?.message);
    return { ok: false, error: 'Could not fetch models' };
  }
}

export async function testConnection() {
  const client = await getClient();
  if (!client) return { ok: false, error: 'Key not set' };

  const model = await getModel();
  _lastModel = model;

  try {
    const response = await client.models.generateContent({
      model,
      contents: [{
        role: 'user',
        parts: [{ text: 'Reply with exactly: IELTS marking is ready.' }],
      }],
      config: { maxOutputTokens: 40 },
    });
    clearError();
    return { ok: true, model, sample: String(response.text || '').trim().slice(0, 120) };
  } catch (err: any) {
    const status = statusOf(err);

    if (isKeyProblem(err)) {
      noteError('Key rejected.');
      return { ok: false, error: 'Key invalid' };
    }
    if (status === 404) {
      noteError(`Model "${model}" not available.`);
      return { ok: false, error: `Model not found: ${model}` };
    }
    if (status === 429) {
      return { ok: true, model, warning: 'Key working, but rate limited' };
    }
    if (status >= 500) return { ok: false, error: `Google server error (${status})` };
    if (status === 400) {
      return { ok: false, error: `"${model}" rejected request parameters.` };
    }
    return { ok: false, error: "Could not reach Google API" };
  }
}

export async function generateAdaptiveFollowUpQuestion(params: {
  part: number;
  currentQuestion: string;
  userAnswerAudio?: Buffer | null;
  mimeType?: string | null;
  topicTitle?: string;
}): Promise<string | null> {
  try {
    const client = await getClient();
    if (!client) return null;

    const model = await getModel();

    const partRules = params.part === 3
      ? "Part 3 (Two-way Discussion): Make the question abstract, analytical, requiring opinions, reasons, comparisons, or future trends."
      : "Part 1 (Introduction & Interview): Keep the question familiar, personal, and simple.";

    const prompt = `You are an official IELTS Speaking Examiner conducting Part ${params.part} of a formal Speaking test.
Previous Question Asked: "${params.currentQuestion}".
Topic: "${params.topicTitle || 'General Speaking'}".

Rules for Examiner:
- ${partRules}
- Be strictly neutral, polite, and professional.
- Do NOT praise ("Great answer!", "Excellent!"), correct mistakes, or converse casually.
- Ask EXACTLY ONE clear follow-up question (1 sentence, maximum 20 words) based directly on what the candidate spoke in their audio answer.
- Output ONLY the raw question text in natural British/International English. No quotation marks, no preamble.`;

    const parts: any[] = [{ text: prompt }];

    if (params.userAnswerAudio && params.userAnswerAudio.length > 0) {
      parts.unshift({
        inlineData: {
          mimeType: normalizeMime(params.mimeType || 'audio/webm'),
          data: params.userAnswerAudio.toString('base64'),
        },
      });
    }

    const response = await client.models.generateContent({
      model,
      contents: [{ role: 'user', parts }],
      config: { maxOutputTokens: 60, temperature: 0.6 },
    });

    const question = String(response.text || '').trim().replace(/^["']|["']$/g, '');
    if (question && question.length > 8 && question.endsWith('?')) {
      return question;
    }
    return null;
  } catch (err: any) {
    console.warn('[ielts-adaptive-question] fallback:', err?.message);
    return null;
  }
}
