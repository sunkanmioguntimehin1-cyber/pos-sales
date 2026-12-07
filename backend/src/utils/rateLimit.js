/**
 * Tiny in-memory rate limiters for sensitive endpoints (login, forgot/reset
 * password, receipt email) and credential-guessing lockouts (POS passcode,
 * via utils/pinLockout.js).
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

/**
 * Failure-counting lockout, for credential guessing (login passwords, POS
 * passcodes) where only *failed* attempts should count and a success should
 * forgive earlier typos.
 *
 * Semantics: failures are counted in a fixed window starting at the first
 * failure. Reaching `maxFailures` locks the key for `lockoutMs` from that
 * moment (attempts during the lock do not extend it). Once the lock and the
 * window have both passed, the next failure starts a fresh count.
 * `recordSuccess` / `clear` drop the bucket entirely.
 *
 * Same in-memory caveats as `rateLimit` above: counters reset on restart and
 * are per-process.
 */
export function createFailureLockout({ maxFailures, windowMs, lockoutMs = windowMs }) {
  const attempts = new Map();

  function prune(now) {
    if (attempts.size < 10000) return;
    for (const [key, bucket] of attempts) {
      if (bucket.lockedUntil <= now && bucket.windowResetAt <= now) attempts.delete(key);
    }
  }

  function liveBucket(key, now) {
    const bucket = attempts.get(key);
    if (bucket && bucket.lockedUntil <= now && bucket.windowResetAt <= now) {
      attempts.delete(key);
      return undefined;
    }
    return bucket;
  }

  function status(bucket, now) {
    const locked = Boolean(bucket) && bucket.lockedUntil > now;
    return {
      locked,
      failures: bucket?.failures ?? 0,
      retryAfterSeconds: locked
        ? Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000))
        : 0,
    };
  }

  return {
    /** Is this key currently locked out? Call before checking a credential. */
    check(key) {
      const now = Date.now();
      return status(liveBucket(key, now), now);
    },
    /** Count one failed attempt; returns the resulting lock status. */
    recordFailure(key) {
      const now = Date.now();
      prune(now);
      let bucket = liveBucket(key, now);
      if (!bucket) {
        bucket = { failures: 0, windowResetAt: now + windowMs, lockedUntil: 0 };
        attempts.set(key, bucket);
      }
      // Already locked: the credential should not have been checked at all,
      // and poking the lock must not extend it.
      if (bucket.lockedUntil > now) return status(bucket, now);
      bucket.failures += 1;
      if (bucket.failures >= maxFailures) {
        bucket.lockedUntil = now + lockoutMs;
      }
      return status(bucket, now);
    },
    /** A correct credential forgives earlier failures. */
    recordSuccess(key) {
      attempts.delete(key);
    },
    /** Administrative reset (e.g. an admin sets a new passcode). */
    clear(key) {
      attempts.delete(key);
    },
  };
}

/**
 * Express middleware version of the failure lockout, for endpoints where the
 * outcome is known from the response status (login: 401 = wrong credential).
 * Requests are let through until the key is locked; a response whose status
 * is in `failureStatuses` counts as a failure, and a success status clears
 * the bucket (unless `resetOnSuccess` is false, for shared backstop buckets
 * like per-IP where one person's success must not forgive another's
 * guessing). Locked requests get 429 + Retry-After and never reach the
 * handler, so even the correct credential is refused until the lock expires
 * — that is what makes the guessing limit real.
 *
 * `message` may be a string or a function of retryAfterSeconds.
 */
export function failureRateLimit({
  windowMs,
  maxFailures,
  lockoutMs = windowMs,
  keyGenerator,
  message,
  failureStatuses = [401],
  successStatuses,
  resetOnSuccess = true,
}) {
  const lockout = createFailureLockout({ maxFailures, windowMs, lockoutMs });

  const middleware = (req, res, next) => {
    const key = keyGenerator(req);
    const { locked, retryAfterSeconds } = lockout.check(key);
    if (locked) {
      res.set('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error:
          typeof message === 'function'
            ? message(retryAfterSeconds)
            : message || 'Too many failed attempts. Please wait a few minutes and try again.',
        retryAfterSeconds,
      });
      return;
    }

    res.on('finish', () => {
      if (failureStatuses.includes(res.statusCode)) {
        lockout.recordFailure(key);
      } else if (
        resetOnSuccess &&
        (successStatuses
          ? successStatuses.includes(res.statusCode)
          : res.statusCode >= 200 && res.statusCode < 300)
      ) {
        lockout.recordSuccess(key);
      }
    });
    next();
  };

  // Exposed for tests and administrative clearing; not used by routes.
  middleware.lockout = lockout;
  return middleware;
}
