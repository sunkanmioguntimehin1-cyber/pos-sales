import { Router } from 'express';
import { getRequests } from '../controllers/requests.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

/**
 * Requests module — one per-branch overview of every request and
 * approval in the app (leave, discount, transfer, role deletion, off
 * days). Read-only: deciding still goes through each kind's own
 * endpoint and permission.
 *
 * Deliberately NO requirePermission on this route: the module itself
 * is gated in the UI by `requests:view` (super admin, general admin,
 * manager), but the endpoint must stay callable for staff without it
 * so their own requests can be scoped server-side (super admin all
 * branches, admin/manager/branch login own branch, everyone else only
 * their own). The controller enforces that scoping.
 *
 * Mounted in backend/src/server.js:
 *   import requestsRoutes from './routes/requests.routes.js';
 *   app.use('/api/requests', requestsRoutes);
 */
const router = Router();

router.use(authMiddleware);

router.get('/', getRequests);

export default router;
