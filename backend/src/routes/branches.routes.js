import { Router } from 'express';
import { getBranches, getBranch, getBranchDashboard, createBranch, updateBranch, deleteBranch, setBranchManager } from '../controllers/branches.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

router.get('/', requirePermission('branches:view'), getBranches);
router.post('/', requirePermission('branches:manage'), createBranch);
router.get('/:branchId/dashboard', requirePermission('branches:view'), getBranchDashboard);
router.get('/:branchId', requirePermission('branches:view'), getBranch);
router.put('/:branchId', requirePermission('branches:manage'), updateBranch);
router.put('/:branchId/manager', requirePermission('branches:manage'), setBranchManager);
router.delete('/:branchId', requirePermission('branches:manage'), deleteBranch);

export default router;