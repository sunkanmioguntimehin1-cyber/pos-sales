/**
 * Tiny in-memory rate limiter for sensitive unauthenticated endpoints
 * (forgot/reset password, receipt email).
 *
 * One shop, one backend process: an in-memory fixed-window counter is
 * proportionate here and avoids a new dependency. It resets on restart and
 * does not coordinate across multiple server instances — if this ever runs
 * behind more than one process, move the counters to a shared store.
 *
 * Keys are derived by the caller (IP, optionally IP+email). Raw emails are
 * hashed before use as a key so the limiter never holds a list of addresses
 * in memory longer than the window.
 */
import crypto from 'crypto';

const buckets = new Map();

function prune(now) {
  if (buckets.size < 10000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function clientIp(req) {
  // Express `req.ip` honours trust-proxy when configured; we do not enable
  // trust proxy by default, so this is the socket address and cannot be
  // spoofed with an X-Forwarded-For header from the open internet.
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function hashKeyPart(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
}

/**
 * Returns an Express middleware allowing `max` requests per `windowMs`
 * per key. Over the limit: 429 with a generic message (no hint about which
 * part of the key tripped, so it cannot be used to probe accounts).
 */
export function rateLimit({ windowMs, max, keyGenerator, message }) {
  return (req, res, next) => {
    const now = Date.now();
    prune(now);
    const key = keyGenerator(req);
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      res.status(429).json({
        error: message || 'Too many requests. Please wait a few minutes and try again.',
      });
      return;
    }
    next();
  };
}
