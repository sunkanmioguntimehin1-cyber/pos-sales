import { Router } from 'express';
import {
  getTransfers, getTransfer, createTransfer,
  createTransferRequest, getTransferRequests, getTransferRequest,
  approveTransferRequest, rejectTransferRequest, cancelTransferRequest,
} from '../controllers/transfers.controller.js';
import { authMiddleware, requirePermission, requireAnyPermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

router.get('/', requirePermission('stock:view'), getTransfers);
router.post('/', requirePermission('stock:transfer'), createTransfer);

// Transfer requests: a branch asks another location for stock
// (`transfers:request`); deciding one is moving stock, so approve/reject
// sit behind `stock:transfer` plus the controller's source-branch check.
// Declared before `/:transferId` or "requests" would be read as an id.
router.post('/requests', requirePermission('transfers:request'), createTransferRequest);
router.get('/requests', requireAnyPermission('stock:view', 'transfers:request'), getTransferRequests);
router.get('/requests/:requestId', requireAnyPermission('stock:view', 'transfers:request'), getTransferRequest);
router.post('/requests/:requestId/approve', requirePermission('stock:transfer'), approveTransferRequest);
router.post('/requests/:requestId/reject', requirePermission('stock:transfer'), rejectTransferRequest);
router.post('/requests/:requestId/cancel', requirePermission('transfers:request'), cancelTransferRequest);

router.get('/:transferId', requirePermission('stock:view'), getTransfer);

export default router;
