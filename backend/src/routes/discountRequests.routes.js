import { Router } from 'express';
import {
  createDiscountRequest,
  getDiscountRequests,
  getDiscountRequest,
  approveDiscountRequest,
  rejectDiscountRequest,
  cancelDiscountRequest,
} from '../controllers/discountRequests.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

/**
 * Discount requests — discounts by approval, never by toggle.
 *
 * Any till staff may request a discount for the open sale (rate typed
 * per sale); the list / read is scoped server-side (super admin all
 * branches, `discounts:manage` holders own branch, everyone else only
 * their own requests). Approve / reject is `discounts:manage` only
 * (system roles any branch, the `administrator` role own branch only —
 * see decisionScopeError in the controller; managers do not hold it).
 * Cancel is the requester, or an in-scope admin.
 *
 * Mounted in backend/src/server.js:
 *   import discountRequestsRoutes from './routes/discountRequests.routes.js';
 *   app.use('/api/discount-requests', discountRequestsRoutes);
 */
const router = Router();

router.use(authMiddleware);

router.post('/', createDiscountRequest);
router.get('/', getDiscountRequests);
router.get('/:id', getDiscountRequest);
router.post('/:id/approve', requirePermission('discounts:manage'), approveDiscountRequest);
router.post('/:id/reject', requirePermission('discounts:manage'), rejectDiscountRequest);
router.post('/:id/cancel', cancelDiscountRequest);

export default router;
