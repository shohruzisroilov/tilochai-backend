/**
 * Single source of truth for which Gemini models this project may call.
 *
 * This deployment's API key only serves Gemini 3.x and newer — calls to 1.5/2.x
 * models fail. The services used to each carry their own candidate list ending in
 * `gemini-2.5-flash` / `gemini-1.5-pro`, so every fallback path terminated in a model
 * that could never succeed: a transient error on the preferred model turned into a
 * long walk through dead ids before surfacing.
 *
 * Raise MIN_MAJOR_VERSION only; never add a sub-3 id back to the chain.
 */

/** Lowest Gemini major version this key can call. */
export const MIN_MAJOR_VERSION = 3;

/**
 * Tried in order. The first entry is also the default and the last-resort fallback.
 * Newer ids belong at the TOP of this list.
 */
export const GEMINI_MODEL_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
] as const;

export const DEFAULT_GEMINI_MODEL: string = GEMINI_MODEL_CHAIN[0];

/**
 * True when `name` is a Gemini model at or above MIN_MAJOR_VERSION.
 *
 * Unparseable names return false: an id we cannot version-check is not one we should
 * spend a request finding out about.
 */
export function isSupportedGeminiModel(name: string | null | undefined): boolean {
  const match = /^(?:models\/)?gemini-(\d+)(?:\.(\d+))?/i.exec(String(name ?? '').trim());
  if (!match) return false;
  return Number(match[1]) >= MIN_MAJOR_VERSION;
}

/**
 * Builds the ordered, de-duplicated list of models to try.
 *
 * `preferred` (the admin-configured model) goes first when it is supported;
 * an unsupported one is dropped rather than wasting the first attempt on it.
 */
export function buildCandidateModels(preferred?: string | null): string[] {
  const normalized = String(preferred ?? '').trim().replace(/^models\//, '');

  const candidates = isSupportedGeminiModel(normalized)
    ? [normalized, ...GEMINI_MODEL_CHAIN]
    : [...GEMINI_MODEL_CHAIN];

  return Array.from(new Set(candidates));
}
