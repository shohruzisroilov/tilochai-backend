import appConfig from './env.js';

/**
 * Single source of truth for which browser origins may talk to this backend.
 *
 * Shared by the Express CORS middleware and the Socket.IO server so the two can
 * never drift apart. Lives in its own module because server.ts imports
 * socketService.ts, and socketService.ts needs this — importing it back from
 * server.ts would be a cycle.
 *
 * Host matching is exact or suffix-on-a-dot. Substring checks like
 * `origin.includes('shohruzisroilov.uz')` would also match
 * `shohruzisroilov.uz.attacker.com`.
 */
export function isOriginAllowed(origin: string): boolean {
  if (appConfig.allowedOrigins.includes(origin)) return true;
  if (appConfig.frontendUrl && origin === appConfig.frontendUrl) return true;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const host = url.hostname;

  // Local development, any port.
  if (!appConfig.isProduction && (host === 'localhost' || host === '127.0.0.1')) return true;

  // Own domain and its subdomains.
  if (host === 'shohruzisroilov.uz' || host.endsWith('.shohruzisroilov.uz')) return true;

  // This project's Vercel deployments, including preview URLs.
  if (host === 'tilochai.vercel.app' || host === 'tilochai-admin.vercel.app') return true;
  if (/^tilochai(-admin)?-[a-z0-9-]+\.vercel\.app$/.test(host)) return true;
  if (host === 'suhbatdosh.vercel.app' || host === 'suhbatdosh-admin.vercel.app') return true;
  if (/^suhbatdosh(-admin)?-[a-z0-9-]+\.vercel\.app$/.test(host)) return true;

  // Telegram web clients, which embed the mini app in an iframe.
  if (host === 'telegram.org' || host.endsWith('.telegram.org')) return true;
  if (host === 't.me') return true;

  return false;
}
