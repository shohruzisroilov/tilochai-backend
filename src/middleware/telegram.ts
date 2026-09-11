import crypto from 'crypto';
import appConfig from '../config/env.js';

export interface TelegramInitUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  photo_url?: string;
}

/**
 * Why a launch was refused.
 *
 * 'expired' is the one worth telling apart from the rest. It does not mean somebody is
 * attacking us — it is the ordinary case of a mini app that Telegram kept alive in the
 * background and then resumed, handing it the initData it was launched with however
 * long ago. The person did nothing wrong and reopening fixes it, so the app can say so
 * instead of showing them a sign-in failure they cannot act on.
 */
export type InitDataFailure = 'no_token' | 'malformed' | 'bad_hash' | 'expired';

export type InitDataResult =
  | { ok: true; user: TelegramInitUser; ageSeconds: number }
  | { ok: false; reason: InitDataFailure; ageSeconds: number | null };

/**
 * Verifies a Telegram mini app launch.
 *
 * The signature is checked first and the age second, so an unsigned payload can never
 * be reported as merely "expired" — that would turn the reason code into a way of
 * probing which forgeries are close.
 */
export function parseInitData(initData: string, botToken: string): InitDataResult {
  if (!botToken) {
    console.error('[Telegram] bot token is not configured');
    return { ok: false, reason: 'no_token', ageSeconds: null };
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'malformed', ageSeconds: null };

  const entries: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') entries.push(`${key}=${value}`);
  }
  entries.sort();
  const dataCheckString = entries.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const actualBuf = Buffer.from(hash, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false, reason: 'bad_hash', ageSeconds: null };
  }

  const authDate = parseInt(params.get('auth_date') || '0', 10);
  if (!authDate || Number.isNaN(authDate)) {
    return { ok: false, reason: 'malformed', ageSeconds: null };
  }

  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;

  // A negative age beyond a few minutes means the two clocks disagree badly enough
  // that the age cannot be trusted either way.
  if (ageSeconds > appConfig.initDataMaxAgeSeconds || ageSeconds < -300) {
    return { ok: false, reason: 'expired', ageSeconds };
  }

  const userJson = params.get('user');
  if (!userJson) return { ok: false, reason: 'malformed', ageSeconds };

  try {
    return { ok: true, user: JSON.parse(userJson) as TelegramInitUser, ageSeconds };
  } catch {
    return { ok: false, reason: 'malformed', ageSeconds };
  }
}

/** The plain yes/no form, for callers that only need the user. */
export function validateTelegramInitData(
  initData: string,
  botToken: string
): TelegramInitUser | null {
  const result = parseInitData(initData, botToken);
  return result.ok ? result.user : null;
}
