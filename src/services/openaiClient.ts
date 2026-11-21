import { getSetting, maskSecret } from './settingsService.js';

/**
 * Thin OpenAI wrapper shared by the AI partner and the IELTS/CEFR graders.
 *
 * Called over plain fetch rather than the `openai` package: the three calls used here
 * (chat completions, transcription, speech) are small, and it keeps the dependency
 * list to what the project actually needs.
 */

export const DEFAULT_CHAT_MODEL = 'gpt-4o';
export const DEFAULT_GRADER_MODEL = 'gpt-5.5';

// The faster transcription and speech models. Both fall back to the older, universally
// available model if this key cannot reach them, so a key without access degrades in
// latency rather than breaking.
export const DEFAULT_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';
export const LEGACY_TRANSCRIBE_MODEL = 'whisper-1';
export const DEFAULT_TTS_MODEL = 'gpt-4o-mini-tts';
export const LEGACY_TTS_MODEL = 'tts-1';
export const DEFAULT_TTS_VOICE = 'alloy';

/**
 * Voices that read as female and male.
 *
 * The examiner opens by introducing themselves by name — "My name is Sarah Jenkins" —
 * so the voice has to agree with the name. `alloy` reads as male to most listeners,
 * which is why a female-named examiner sounded wrong.
 */
export const FEMALE_TTS_VOICE = 'nova';
export const MALE_TTS_VOICE = 'onyx';

/** Models this key turned out not to have; avoids paying the 404 on every call. */
const unavailableModels = new Set<string>();

/**
 * Forgets which models were unreachable.
 *
 * The set is keyed by model name but the thing that decides availability is the API
 * key. Swapping in a key with wider access left every model this process had already
 * given up on still marked unusable, so grading silently stayed on the fallback until
 * someone restarted the server — and the admin panel reported success either way.
 * Called whenever the key or a model setting changes.
 */
export function resetModelAvailability(): void {
  unavailableModels.clear();
  clearError();
}

const API = 'https://api.openai.com/v1';

let _lastError: string | null = null;

export function noteError(message: string) {
  _lastError = message ? String(message).slice(0, 300) : null;
}

export function clearError() {
  _lastError = null;
}

export function lastError() {
  return _lastError;
}

export async function resolveKey(): Promise<{ key: string; source: 'panel' | 'env' | null }> {
  const fromPanel = String((await getSetting('openai_api_key')) || '').trim();
  if (fromPanel) return { key: fromPanel, source: 'panel' };

  const fromEnv = String(process.env.OPENAI_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'env' };

  return { key: '', source: null };
}

export async function getChatModel(): Promise<string> {
  const configured = String((await getSetting('openai_model')) || '').trim();
  return configured || process.env.OPENAI_MODEL?.trim() || DEFAULT_CHAT_MODEL;
}

export async function getGraderModel(): Promise<string> {
  const configured = String((await getSetting('openai_grader_model')) || '').trim();
  return configured || process.env.OPENAI_GRADER_MODEL?.trim() || DEFAULT_GRADER_MODEL;
}

/**
 * The examiner's speaking voice, matched to `examiner_gender` — the same setting that
 * decides whether the examiner is called Sarah or Alex. `examiner_tts_voice` overrides
 * it when an admin wants a specific voice.
 */
export async function getExaminerVoice(): Promise<string> {
  const explicit = String((await getSetting('examiner_tts_voice')) || '').trim();
  if (explicit) return explicit;

  const gender = String((await getSetting('examiner_gender')) || 'female')
    .trim()
    .toLowerCase();
  return gender === 'male' ? MALE_TTS_VOICE : FEMALE_TTS_VOICE;
}

export async function isAiEnabled(): Promise<boolean> {
  if ((await getSetting('ai_enabled')) === 'false') return false;
  const { key } = await resolveKey();
  return Boolean(key);
}

export async function describeKey() {
  const { key, source } = await resolveKey();
  return {
    configured: Boolean(key),
    source,
    masked: maskSecret(key),
    model: await getChatModel(),
    graderModel: await getGraderModel(),
    modelAuto: false,
    fallbackModel: DEFAULT_CHAT_MODEL,
    lastError: _lastError,
  };
}

/** Human-readable reason plus a retry hint, for surfacing to the client. */
export function describeError(err: any): { message: string; status: number; retryAfter?: number } {
  const raw = String(err?.message || err || 'Unknown error');
  const status = Number(err?.status) || 0;

  if (status === 401 || /invalid[_ ]api[_ ]key|incorrect api key/i.test(raw)) {
    return { message: 'The OpenAI API key is missing or invalid.', status: 401 };
  }
  if (/quota|insufficient_quota|billing|credit/i.test(raw)) {
    return {
      message: 'OpenAI quota exceeded. Please check your account balance and billing at platform.openai.com/settings/organization/billing',
      status: 429,
    };
  }
  if (status === 429 || /rate limit/i.test(raw)) {
    const m = raw.match(/try again in ([\d.]+)s/i);
    return {
      message: raw.length > 10 && raw.length < 180 ? raw : 'OpenAI rate limit reached. Please try again in a few moments.',
      status: 429,
      retryAfter: m ? Math.ceil(Number(m[1])) : 20,
    };
  }
  if (status === 404 || /does not exist|model_not_found/i.test(raw)) {
    return { message: 'The configured OpenAI model is not available to this key.', status: 404 };
  }
  if (/timeout|ETIMEDOUT|ECONNRESET|fetch failed/i.test(raw)) {
    return { message: 'Could not reach OpenAI. Check the server connection.', status: 503 };
  }
  return { message: raw.slice(0, 200), status: status || 503 };
}

class OpenAiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const { key } = await resolveKey();
  if (!key) throw new OpenAiError('OpenAI API key is not configured', 401);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${API}${path}`, {
      ...init,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, ...(init.headers || {}) },
    });

    if (!res.ok) {
      const body = await res.text();
      let detail = body.slice(0, 400);
      try {
        detail = JSON.parse(body)?.error?.message || detail;
      } catch {
        /* keep the raw body */
      }
      throw new OpenAiError(detail, res.status);
    }

    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The GPT-5 and o-series models reject the sampling parameters the 4o-era chat models
 * expect: `max_tokens` has to be sent as `max_completion_tokens`, and `temperature`
 * only accepts its default. Sending the older shape earns a 400, so the body is built
 * per model rather than once for all of them.
 */
function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o[1345])/i.test(model);
}

function completionParams(
  model: string,
  opts: { maxTokens: number; temperature: number }
): Record<string, any> {
  if (!isReasoningModel(model)) {
    return { model, max_tokens: opts.maxTokens, temperature: opts.temperature };
  }
  // Reasoning tokens are drawn from the same ceiling as the visible answer, and they
  // are spent first: a budget sized for the answer alone comes back empty with
  // finish_reason "length". Give the thinking its own headroom.
  return { model, max_completion_tokens: Math.max(opts.maxTokens * 2, 4000) };
}

/**
 * True when the failure is about the model rather than the content of the request —
 * the key cannot reach it, or it speaks a different dialect than the body we built.
 * Only these are worth retrying on a different model.
 */
function isModelUnusable(err: any): boolean {
  const msg = String(err?.message || '');
  if (err?.status === 404) return true;
  if (/does not exist|model_not_found|do not have access/i.test(msg)) return true;
  return (
    err?.status === 400 &&
    /unsupported[_ ](parameter|value)|not supported with this model/i.test(msg)
  );
}

/** The requested model first, then the one every key is known to carry. */
function candidatesFor(requested: string): string[] {
  const list = unavailableModels.has(requested)
    ? [DEFAULT_CHAT_MODEL]
    : [requested, DEFAULT_CHAT_MODEL];
  return [...new Set(list)];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Chat completion constrained to a JSON object.
 *
 * `json_object` mode requires the word "JSON" somewhere in the messages; the callers
 * all spell out the shape they want, which satisfies it.
 */
export async function chatJSON<T = any>(opts: {
  messages: ChatMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<T> {
  const requestedModel = opts.model || (await getChatModel());

  let lastErr: any = null;

  for (const model of candidatesFor(requestedModel)) {
    try {
      const res = await request(
        '/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...completionParams(model, {
              maxTokens: opts.maxTokens ?? 1200,
              temperature: opts.temperature ?? 0.3,
            }),
            messages: opts.messages,
            response_format: { type: 'json_object' },
          }),
        },
        opts.timeoutMs ?? 90_000
      );

      const data: any = await res.json();
      const content = data?.choices?.[0]?.message?.content ?? '';
      const finish = data?.choices?.[0]?.finish_reason;

      if (finish === 'length') {
        // Truncated output is not valid JSON; say so rather than surfacing a parse error.
        throw new OpenAiError('The model ran out of output tokens before finishing.', 502);
      }

      try {
        return JSON.parse(content) as T;
      } catch {
        throw new OpenAiError('The model did not return valid JSON.', 502);
      }
    } catch (err: any) {
      lastErr = err;
      if (isModelUnusable(err) && model !== DEFAULT_CHAT_MODEL) {
        unavailableModels.add(model);
        console.warn(
          `[openai] chat/grader model "${model}" unusable (${err?.status}: ` +
            `${String(err?.message || '').slice(0, 120)}) — falling back to "${DEFAULT_CHAT_MODEL}"`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new OpenAiError('Chat completion failed', 500);
}

/** Plain-text completion, for short generative tasks like a follow-up question. */
export async function chatText(opts: {
  messages: ChatMessage[];
  model?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<string> {
  const requestedModel = opts.model || (await getChatModel());

  let lastErr: any = null;

  for (const model of candidatesFor(requestedModel)) {
    try {
      const res = await request(
        '/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...completionParams(model, {
              maxTokens: opts.maxTokens ?? 120,
              temperature: opts.temperature ?? 0.6,
            }),
            messages: opts.messages,
          }),
        },
        opts.timeoutMs ?? 30_000
      );

      const data: any = await res.json();
      return String(data?.choices?.[0]?.message?.content || '').trim();
    } catch (err: any) {
      lastErr = err;
      if (isModelUnusable(err) && model !== DEFAULT_CHAT_MODEL) {
        unavailableModels.add(model);
        console.warn(
          `[openai] chat/grader model "${model}" unusable (${err?.status}: ` +
            `${String(err?.message || '').slice(0, 120)}) — falling back to "${DEFAULT_CHAT_MODEL}"`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new OpenAiError('Chat text failed', 500);
}

/**
 * Chat completion delivered token by token.
 *
 * The AI partner's reply used to arrive whole, after the whole thing had been
 * generated — three or four seconds of a blank screen for two sentences. The tokens
 * are already produced incrementally by the API; this hands them on as they land, so
 * the reply starts appearing about as fast as a person starts talking.
 *
 * Returns the full text once the stream closes, so callers that also need to store or
 * summarise the reply do not have to reassemble it themselves. `onDelta` may be called
 * many times per sentence, and an aborted `signal` ends the stream cleanly with
 * whatever had arrived by then rather than throwing.
 */
export async function chatStream(
  opts: {
    messages: ChatMessage[];
    model?: string;
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
  onDelta: (delta: string) => void
): Promise<string> {
  const requestedModel = opts.model || (await getChatModel());

  let lastErr: any = null;

  for (const model of candidatesFor(requestedModel)) {
    try {
      return await streamOnce(model, opts, onDelta);
    } catch (err: any) {
      lastErr = err;
      if (isModelUnusable(err) && model !== DEFAULT_CHAT_MODEL) {
        unavailableModels.add(model);
        console.warn(
          `[openai] chat model "${model}" unusable for streaming (${err?.status}) — ` +
            `falling back to "${DEFAULT_CHAT_MODEL}"`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastErr || new OpenAiError('Chat stream failed', 500);
}

/**
 * One attempt at a streamed completion.
 *
 * Split out of chatStream so the model fallback above reads as a loop over candidates
 * rather than a loop wrapped around eighty lines of parsing. The timeout here guards
 * the time to the *first* token only — once tokens are flowing, an abort would cut a
 * reply mid-sentence, and the caller's own signal is what should end it.
 */
async function streamOnce(
  model: string,
  opts: {
    messages: ChatMessage[];
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
  onDelta: (delta: string) => void
): Promise<string> {
  const { key } = await resolveKey();
  if (!key) throw new OpenAiError('OpenAI API key is not configured', 401);

  const controller = new AbortController();
  const abortUpstream = () => controller.abort();
  opts.signal?.addEventListener('abort', abortUpstream, { once: true });

  let firstTokenTimer: NodeJS.Timeout | null = setTimeout(
    () => controller.abort(),
    opts.timeoutMs ?? 30_000
  );
  const clearFirstTokenTimer = () => {
    if (firstTokenTimer) {
      clearTimeout(firstTokenTimer);
      firstTokenTimer = null;
    }
  };

  try {
    const res = await fetch(`${API}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...completionParams(model, {
          maxTokens: opts.maxTokens ?? 300,
          temperature: opts.temperature ?? 0.7,
        }),
        messages: opts.messages,
        stream: true,
      }),
    });

    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '');
      let detail = body.slice(0, 400);
      try {
        detail = JSON.parse(body)?.error?.message || detail;
      } catch {
        /* keep the raw body */
      }
      throw new OpenAiError(detail || 'Stream failed to open', res.status);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';

    while (true) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err: any) {
        // An abort after tokens have already arrived is the caller stopping the reply,
        // not a failure — hand back what was said before the stop.
        if (opts.signal?.aborted && full) break;
        throw err;
      }
      if (chunk.done) break;

      // Carriage returns are stripped so the frame separator is always "\n\n",
      // whatever a proxy in between decided to use for line endings.
      buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r/g, '');

      // SSE frames are separated by a blank line; a frame can straddle two reads, so
      // only whole ones are taken and the remainder stays in the buffer.
      let split = buffer.indexOf('\n\n');
      while (split !== -1) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        split = buffer.indexOf('\n\n');

        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const parsed = JSON.parse(payload);
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) {
              clearFirstTokenTimer();
              full += delta;
              onDelta(delta);
            }
          } catch {
            // A frame that does not parse is not worth killing the reply over.
          }
        }
      }

      if (opts.signal?.aborted) break;
    }

    return full;
  } finally {
    clearFirstTokenTimer();
    opts.signal?.removeEventListener('abort', abortUpstream);
  }
}

export interface Transcript {
  text: string;
  /** Seconds of audio, as reported by the model. */
  duration: number;
  /** Words per minute over the spoken portion — a fluency signal. */
  wordsPerMinute: number;
  /** Silences longer than 1.5s between segments — a hesitation signal. */
  longPauses: number;
  /**
   * Mean segment log-probability. Closer to 0 means the model heard the speech
   * clearly; strongly negative means it struggled. Used as an intelligibility proxy,
   * which is the closest a transcript gets to pronunciation.
   */
  clarity: number | null;
}

const LONG_PAUSE_SECONDS = 1.5;

/**
 * Transcribes one answer and derives the delivery metrics the graders need.
 *
 * Grading from a transcript alone loses the audio, so these numbers carry what the
 * text cannot: pace, hesitation, and how cleanly the words came through.
 */
export async function transcribeAudio(
  audio: Buffer,
  mime = 'audio/webm',
  opts: { language?: string; prompt?: string } = {}
): Promise<Transcript> {
  const configured = String((await getSetting('openai_transcribe_model')) || DEFAULT_TRANSCRIBE_MODEL);
  const candidates = unavailableModels.has(configured)
    ? [LEGACY_TRANSCRIBE_MODEL]
    : [configured, LEGACY_TRANSCRIBE_MODEL];

  let data: any = null;
  let lastErr: any = null;

  for (const model of [...new Set(candidates)]) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), filenameFor(mime));
    form.append('model', model);
    // verbose_json is what carries the segment timings and log-probabilities the
    // graders use; the newer models only support it for some formats, hence the retry.
    form.append('response_format', 'verbose_json');
    if (opts.language) form.append('language', opts.language);
    if (opts.prompt) form.append('prompt', opts.prompt.slice(0, 220));

    try {
      const res = await request('/audio/transcriptions', { method: 'POST', body: form }, 120_000);
      data = await res.json();
      break;
    } catch (err: any) {
      lastErr = err;
      if (err?.status === 404 || err?.status === 400) {
        unavailableModels.add(model);
        console.warn(`[openai] transcription model "${model}" unavailable — falling back`);
        continue;
      }
      throw err;
    }
  }

  if (!data) throw lastErr || new Error('Transcription failed');

  const text = String(data?.text || '').trim();
  const duration = Number(data?.duration) || 0;
  const segments: any[] = Array.isArray(data?.segments) ? data.segments : [];

  let longPauses = 0;
  let logprobSum = 0;
  let logprobCount = 0;
  let previousEnd: number | null = null;

  for (const seg of segments) {
    const start = Number(seg?.start);
    const end = Number(seg?.end);
    if (previousEnd !== null && Number.isFinite(start) && start - previousEnd >= LONG_PAUSE_SECONDS) {
      longPauses += 1;
    }
    if (Number.isFinite(end)) previousEnd = end;

    const lp = Number(seg?.avg_logprob);
    if (Number.isFinite(lp)) {
      logprobSum += lp;
      logprobCount += 1;
    }
  }

  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;

  return {
    text,
    duration,
    wordsPerMinute: duration > 0 ? Math.round((words / duration) * 60) : 0,
    longPauses,
    clarity: logprobCount ? Number((logprobSum / logprobCount).toFixed(3)) : null,
  };
}

function filenameFor(mime: string): string {
  const m = String(mime || '').toLowerCase();
  if (m.includes('webm')) return 'speech.webm';
  if (m.includes('ogg') || m.includes('opus')) return 'speech.ogg';
  if (m.includes('wav')) return 'speech.wav';
  if (m.includes('mpeg') || m.includes('mp3')) return 'speech.mp3';
  if (m.includes('flac')) return 'speech.flac';
  // Whisper rejects unknown extensions, and mp4/m4a is what iOS produces.
  return 'speech.m4a';
}

/**
 * Text to speech. Returns a data URI, or null when speech is unavailable.
 *
 * `voiceOverride` lets a caller speak in a voice other than the configured default —
 * the mock examiner uses it to match the gender it introduces itself with.
 */
export async function speak(text: string, voiceOverride?: string): Promise<string | null> {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  try {
    const [model, configuredVoice] = await Promise.all([
      getSetting('openai_tts_model'),
      getSetting('openai_tts_voice'),
    ]);
    const voice = String(voiceOverride || '').trim() || configuredVoice;

    const configured = String(model || DEFAULT_TTS_MODEL);
    const candidates = unavailableModels.has(configured)
      ? [LEGACY_TTS_MODEL]
      : [configured, LEGACY_TTS_MODEL];

    for (const ttsModel of [...new Set(candidates)]) {
      try {
        const res = await request(
          '/audio/speech',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: ttsModel,
              input: trimmed.slice(0, 4000),
              voice: voice || DEFAULT_TTS_VOICE,
              response_format: 'mp3',
            }),
          },
          45_000
        );
        const buf = Buffer.from(await res.arrayBuffer());
        return `data:audio/mp3;base64,${buf.toString('base64')}`;
      } catch (err: any) {
        if (err?.status === 404 || err?.status === 400) {
          unavailableModels.add(ttsModel);
          console.warn(`[openai] speech model "${ttsModel}" unavailable — falling back`);
          continue;
        }
        throw err;
      }
    }

    return null;
  } catch (err: any) {
    console.error('[openai-tts]', err?.message);
    return null;
  }
}

/** Chat models available to this key, newest-looking first. */
export async function listModels(): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  try {
    const res = await request('/models', { method: 'GET' }, 20_000);
    const data: any = await res.json();
    const models = (Array.isArray(data?.data) ? data.data : [])
      .map((m: any) => String(m?.id || ''))
      .filter((id: string) => /^(gpt|o[13]|chatgpt)/i.test(id))
      .sort();
    return { ok: true, models };
  } catch (err: any) {
    return { ok: false, error: describeError(err).message };
  }
}

/**
 * Verifies the key and both configured models with one cheap call each.
 *
 * The grader is checked separately rather than assumed: it is usually a different
 * family than the chat model and takes a different request shape, so a working chat
 * model says nothing about whether grading will run.
 */
export async function testConnection(): Promise<{
  ok: boolean;
  model?: string;
  graderModel?: string;
  warning?: string;
  error?: string;
}> {
  const { key } = await resolveKey();
  if (!key) return { ok: false, error: 'OpenAI API key is not configured' };

  const [model, graderModel] = await Promise.all([getChatModel(), getGraderModel()]);
  const ping = { role: 'user' as const, content: 'Reply with: ok' };

  try {
    await chatText({ messages: [ping], model, maxTokens: 5, timeoutMs: 20_000 });
    if (graderModel !== model) {
      // A reasoning grader spends tokens thinking before it answers, so allow longer.
      await chatText({ messages: [ping], model: graderModel, maxTokens: 5, timeoutMs: 45_000 });
    }

    // chatText degrades to DEFAULT_CHAT_MODEL rather than throwing, so a green result
    // can still hide a grader the key cannot reach. Say so instead of implying it works.
    if (unavailableModels.has(graderModel)) {
      const warning =
        `Grader model "${graderModel}" is not available to this key — ` +
        `grading is falling back to "${DEFAULT_CHAT_MODEL}", which scores noticeably worse.`;
      noteError(warning);
      return { ok: true, model, graderModel, warning };
    }

    clearError();
    return { ok: true, model, graderModel };
  } catch (err: any) {
    const described = describeError(err);
    noteError(described.message);
    return { ok: false, error: described.message };
  }
}
