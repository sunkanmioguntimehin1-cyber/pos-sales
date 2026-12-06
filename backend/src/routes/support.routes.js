import { Router } from 'express';
import {
  getSupportTickets,
  getSupportCounts,
  getSupportAssignees,
  getSupportTicket,
  createSupportTicket,
  addSupportComment,
  updateSupportTicket,
} from '../controllers/support.controller.js';
import { authMiddleware, requirePermission, requireAnyPermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// Reading is branch-scoped in the controller for `support:view-own`
// holders; `support:manage` (admin / super admin) sees every branch.
router.get('/', requireAnyPermission('support:view-own', 'support:manage'), getSupportTickets);
// Literal segments before `/:ticketId` so they are never read as an id.
router.get('/counts', requireAnyPermission('support:view-own', 'support:manage'), getSupportCounts);
router.get('/assignees', requirePermission('support:manage'), getSupportAssignees);
router.post('/', requireAnyPermission('support:create', 'support:manage'), createSupportTicket);
router.get('/:ticketId', requireAnyPermission('support:view-own', 'support:manage'), getSupportTicket);
router.post('/:ticketId/comments', requireAnyPermission('support:view-own', 'support:manage'), addSupportComment);
router.patch('/:ticketId', requirePermission('support:manage'), updateSupportTicket);

export default router;
