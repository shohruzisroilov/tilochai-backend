import crypto from 'crypto';

const MAX_AUTH_AGE_SECONDS = 24 * 60 * 60; // 24 hours

export interface TelegramInitUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  photo_url?: string;
}

export function validateTelegramInitData(initData: string, botToken: string): TelegramInitUser | null {
  if (!botToken) {
    console.error('[Telegram] botToken yo\'q');
    return null;
  }

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) {
    console.error('[Telegram] hash yo\'q initData\'da');
    return null;
  }

  const entries: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key !== 'hash') entries.push(`${key}=${value}`);
  }
  entries.sort();
  const dataCheckString = entries.join('\n');

  const secretKey = crypto
    .createHmac('sha256', 'WebAppData')
    .update(botToken)
    .digest();

  const expectedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const actualBuf = Buffer.from(hash, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    console.error('[Telegram] HMAC mismatch — botToken noto\'g\'ri yoki initData buzilgan');
    return null;
  }

  const authDate = parseInt(params.get('auth_date') || '0', 10);
  if (!authDate || Number.isNaN(authDate)) {
    console.error('[Telegram] auth_date yo\'q yoki noto\'g\'ri');
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const ageSeconds = nowSeconds - authDate;
  console.log('[Telegram] auth_date age:', ageSeconds, 's, server time:', nowSeconds, 'auth_date:', authDate);

  if (ageSeconds > MAX_AUTH_AGE_SECONDS || ageSeconds < -300) {
    console.error('[Telegram] auth_date eskirgan yoki kelajakda:', ageSeconds, 's');
    return null;
  }

  const userJson = params.get('user');
  if (!userJson) {
    console.error('[Telegram] user field yo\'q initData\'da');
    return null;
  }

  try {
    return JSON.parse(userJson) as TelegramInitUser;
  } catch {
    console.error('[Telegram] user JSON parse xatosi');
    return null;
  }
}
