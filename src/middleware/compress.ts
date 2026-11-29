import type { NextFunction, Request, Response } from 'express';
import zlib from 'node:zlib';

const MIN_COMPRESS_BYTES = 1024;

/**
 * Lightweight gzip compression middleware using Node's built-in zlib.
 * Skips SSE streams, small payloads (<1 KB), and already-encoded responses.
 */
export function compress(req: Request, res: Response, next: NextFunction): void {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding) || req.method === 'HEAD') {
    next();
    return;
  }

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origJson(body);
    }
    const contentType = String(res.getHeader('Content-Type') || '');
    if (contentType.includes('text/event-stream')) {
      return origJson(body);
    }

    const serialized = JSON.stringify(body);
    if (!serialized || Buffer.byteLength(serialized, 'utf8') < MIN_COMPRESS_BYTES) {
      return origJson(body);
    }

    zlib.gzip(Buffer.from(serialized, 'utf8'), (err, compressed) => {
      if (err || res.headersSent) {
        if (!res.headersSent) origJson(body);
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      res.end(compressed);
    });
    return res;
  }) as typeof res.json;

  next();
}
