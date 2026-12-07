import { Router } from 'express';
import { login, getMe, forgotPassword, verifyResetToken, resetPassword } from '../controllers/auth.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { rateLimit, failureRateLimit, clientIp, hashKeyPart } from '../utils/rateLimit.js';

const router = Router();

// Password-reset endpoints are unauthenticated, so they are rate-limited
// (in-memory fixed window; see utils/rateLimit.js):
//  - forgot-password: 5 per 15 min per IP+email, 20 per 15 min per IP
//  - reset-password + verify: 10 per 15 min per IP
const forgotByIpAndEmail = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req) =>
    `forgot:${clientIp(req)}:${hashKeyPart(String(req.body?.email || '').trim().toLowerCase())}`,
  message: 'Too many password reset requests. Please wait a few minutes and try again.',
});
const forgotByIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => `forgot-ip:${clientIp(req)}`,
  message: 'Too many password reset requests. Please wait a few minutes and try again.',
});
const resetByIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `reset:${clientIp(req)}`,
  message: 'Too many password reset attempts. Please wait a few minutes and try again.',
});

// Login counts *failed* attempts only (401 = wrong email/password), so a
// busy shop signing in all day never trips it; a correct password clears the
// per-account count. Limits are shop-friendly because the whole shop shares
// one connection/IP:
//  - per IP+email: 10 failures within 15 min locks that account from that IP
//    for 15 min (the same person can still sign in from another network,
//    and colleagues on the shop connection are unaffected);
//  - per IP backstop: 60 failures within 15 min locks the IP for 15 min,
//    which stops password-spraying across many accounts from one address.
//    Successes do not reset this bucket — one good sign-in must not forgive
//    a spray. 60 genuine typos in 15 minutes is not a plausible shop morning.
// 403 (inactive account) means the password was correct, so it resets the
// per-account count like a success. See utils/rateLimit.js.
const loginLockedMessage = (retryAfterSeconds) => {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return (
    `Too many failed sign-in attempts — sign-in is paused for about ` +
    `${minutes} minute${minutes === 1 ? '' : 's'}. Please wait, then try again.`
  );
};
const loginByIpAndEmail = failureRateLimit({
  windowMs: 15 * 60 * 1000,
  maxFailures: 10,
  lockoutMs: 15 * 60 * 1000,
  keyGenerator: (req) =>
    `login:${clientIp(req)}:${hashKeyPart(String(req.body?.email || '').trim().toLowerCase())}`,
  message: loginLockedMessage,
  successStatuses: [200, 403],
});
const loginByIp = failureRateLimit({
  windowMs: 15 * 60 * 1000,
  maxFailures: 60,
  lockoutMs: 15 * 60 * 1000,
  keyGenerator: (req) => `login-ip:${clientIp(req)}`,
  message: loginLockedMessage,
  resetOnSuccess: false,
});

router.post('/login', loginByIp, loginByIpAndEmail, login);
router.post('/forgot-password', forgotByIp, forgotByIpAndEmail, forgotPassword);
router.get('/reset-password/verify', resetByIp, verifyResetToken);
router.post('/reset-password', resetByIp, resetPassword);
router.get('/me', authMiddleware, getMe);

export default router;
