import { Router } from 'express';
import { login, getMe, forgotPassword, verifyResetToken, resetPassword } from '../controllers/auth.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

router.post('/login', login);
router.post('/forgot-password', forgotPassword);
router.get('/reset-password/verify', verifyResetToken);
router.post('/reset-password', resetPassword);
router.get('/me', authMiddleware, getMe);

export default router;
