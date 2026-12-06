import { Router } from 'express';
import { login, getMe, forgotPassword, verifyResetToken, resetPassword } from '../controllers/auth.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { rateLimit, clientIp, hashKeyPart } from '../utils/rateLimit.js';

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

router.post('/login', login);
router.post('/forgot-password', forgotByIp, forgotByIpAndEmail, forgotPassword);
router.get('/reset-password/verify', resetByIp, verifyResetToken);
router.post('/reset-password', resetByIp, resetPassword);
router.get('/me', authMiddleware, getMe);

export default router;
