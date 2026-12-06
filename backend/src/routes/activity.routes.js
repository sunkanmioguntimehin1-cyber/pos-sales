import { Router } from 'express';
import { getActivity } from '../controllers/activity.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// Super-admin only: `activity:view` is seeded only on the system roles,
// and the controller re-checks the role so a custom role granted the
// permission still cannot read the log. Branch logins never see it.
router.get('/', requirePermission('activity:view'), getActivity);

export default router;
