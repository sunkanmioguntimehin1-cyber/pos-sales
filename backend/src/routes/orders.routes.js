import { Router } from 'express';
import { getOrders, createOrder, getOrder, updateOrderStatus, emailOrderReceipt } from '../controllers/orders.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';
import { rateLimit, clientIp } from '../utils/rateLimit.js';

const router = Router();

router.use(authMiddleware);

// Manual receipt email: generous for a till, bounded against abuse of the
// shop's Resend quota. 30 per hour per IP.
const receiptEmailLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `receipt-email:${clientIp(req)}`,
  message: 'Too many receipt emails sent. Please wait a while and try again.',
});

router.get('/', requirePermission('orders:view'), getOrders);
// Ringing an order up is the POS action itself.
router.post('/', requirePermission('pos'), createOrder);
router.get('/:orderId', requirePermission('orders:view'), getOrder);
// Emailing the customer their receipt is part of completing a sale at the
// till, so `pos` (which cashiers hold) is the right gate.
router.post('/:orderId/email-receipt', requirePermission('pos'), receiptEmailLimit, emailOrderReceipt);
router.put('/:orderId/status', requirePermission('orders:manage'), updateOrderStatus);

export default router;
