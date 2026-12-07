/**
 * POS passcode guessing lockout.
 *
 * A passcode is only 4–6 digits, so unlimited guesses from a signed-in till
 * session would eventually let someone sell (or clock in/out) under another
 * staff member's name. Every place that verifies a passcode — POST
 * /staff/verify-pin, till clock in/out, and the current-passcode check when
 * changing your own — goes through this one lockout, so the counters are
 * shared and switching endpoint does not buy more guesses.
 *
 * Keyed by staff member alone, across all sessions and IPs: keying by
 * session/IP would multiply the guess budget by the number of till logins.
 * The trade-off is that five wrong tries at any till lock that person's
 * passcode everywhere for the lockout period; recovery is waiting it out or
 * an admin passcode reset (resetStaffPin / updateStaff clear the lock), and
 * self-service clock-in with their own login is unaffected.
 *
 * Limits: 5 failed attempts within 15 minutes locks the passcode for
 * 15 minutes from the fifth failure. A correct passcode clears the count.
 * In-memory like utils/rateLimit.js: resets on restart, per-process.
 */
import { createFailureLockout } from './rateLimit.js';

export const PIN_MAX_FAILURES = 5;
export const PIN_LOCKOUT_MS = 15 * 60 * 1000;

const lockout = createFailureLockout({
  maxFailures: PIN_MAX_FAILURES,
  windowMs: PIN_LOCKOUT_MS,
  lockoutMs: PIN_LOCKOUT_MS,
});

const keyFor = (staffId) => `pin:${String(staffId)}`;

/** Call before comparing a passcode. Returns { locked, retryAfterSeconds }. */
export function pinLockStatus(staffId) {
  return lockout.check(keyFor(staffId));
}

/** Count a wrong passcode; returns the resulting { locked, retryAfterSeconds }. */
export function recordPinFailure(staffId) {
  return lockout.recordFailure(keyFor(staffId));
}

/** A correct passcode forgives earlier typos. */
export function recordPinSuccess(staffId) {
  lockout.recordSuccess(keyFor(staffId));
}

/** An admin set/reset a new passcode: the lockout is lifted immediately. */
export function clearPinLockout(staffId) {
  lockout.clear(keyFor(staffId));
}

/** Till-facing explanation, with the wait rounded up to whole minutes. */
export function pinLockedMessage(retryAfterSeconds) {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return (
    `Too many incorrect passcode attempts — this passcode is locked for about ` +
    `${minutes} minute${minutes === 1 ? '' : 's'}. Wait and try again, or ask ` +
    `an admin to reset the passcode.`
  );
}
