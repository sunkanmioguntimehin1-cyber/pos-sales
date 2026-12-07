import { Router } from 'express';
import {
  getRoles,
  getRole,
  createRole,
  updateRole,
  deleteRole,
  getRoleDeleteRequests,
  createRoleDeleteRequest,
  approveRoleDeleteRequest,
  rejectRoleDeleteRequest,
} from '../controllers/role.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// The role list backs the staff form's dropdown (staff:view) and the Roles &
// Permissions screen (roles:manage), so view is the looser of the two.
router.get('/', requirePermission('staff:view'), getRoles);
router.post('/', requirePermission('roles:manage'), createRole);

// Role deletion is super-admin only. An admin with roles:manage requests
// the deletion and a super admin approves or rejects it; the controller
// enforces the super-admin side (a non-super-admin DELETE/approve/reject
// is a 403 even with roles:manage). Declared before /:roleId so
// "delete-requests" is never read as a role id.
router.get('/delete-requests', requirePermission('roles:manage'), getRoleDeleteRequests);
router.post('/delete-requests/:requestId/approve', requirePermission('roles:manage'), approveRoleDeleteRequest);
router.post('/delete-requests/:requestId/reject', requirePermission('roles:manage'), rejectRoleDeleteRequest);
router.post('/:roleId/delete-requests', requirePermission('roles:manage'), createRoleDeleteRequest);

router.get('/:roleId', requirePermission('staff:view'), getRole);
router.put('/:roleId', requirePermission('roles:manage'), updateRole);
router.delete('/:roleId', requirePermission('roles:manage'), deleteRole);

export default router;
