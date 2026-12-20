import { Router } from 'express';
import {
  getLeaveSettings,
  setLeaveSetting,
  getMyLeaveBalance,
  getLeaveBalanceForStaff,
  markOffDay,
  cancelOffDay,
  getOffDays,
  applyForLeave,
  getLeaveRequests,
  getLeaveRequest,
  approveLeaveRequest,
  rejectLeaveRequest,
  withdrawLeaveRequest,
  cancelLeaveRequest,
  getLeaveCalendar,
} from '../controllers/leave.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

/**
 * Leave & off days.
 *
 * Permissions: `leave:manage` (super admin / admin) sets allowances and
 * off-day patterns and approves/rejects leave; `leave:apply` (all staff)
 * applies for own leave and marks own off days. The controller enforces
 * "own record only" on top of the permission, and branch logins are
 * read-only (calendar + their branch's requests) by role, never by a
 * permission they hold.
 *
 * NOTE: this router is not mounted yet — the integrator adds two lines
 * to backend/src/server.js (see the wiring note at the bottom of
 * leave.controller.js):
 *   import leaveRoutes from './routes/leave.routes.js';
 *   app.use('/api/leave', leaveRoutes);
 */
const router = Router();

router.use(authMiddleware);

// Balances: own balance for any staff member; one staff member's balance
// for them, their branch login, or a leave manager.
router.get('/balance', getMyLeaveBalance);
router.get('/balance/:staffId', getLeaveBalanceForStaff);

// Settings: allowances + weekly off-day patterns (store default or a
// per-staff override). Super admin / admin only.
router.get('/settings', requirePermission('leave:manage'), getLeaveSettings);
router.put('/settings', requirePermission('leave:manage'), setLeaveSetting);

// Off days: mark/cancel an off day (own, or any for a manager),
// list ad-hoc off days in scope. Cancelling a weekly-pattern day
// records a one-off exception for that date only (see
// cancelOffDay in the controller); it never changes the pattern.
router.post('/off-days', requirePermission('leave:apply'), markOffDay);
router.delete('/off-days/:date', requirePermission('leave:apply'), cancelOffDay);
router.get('/off-days', getOffDays);

// Leave requests: apply for own leave; list / read in scope; approve /
// reject for super admin / admin only (branch-scoped: a leave:manage
// holder decides only their own branch, super admin any branch).
// Withdraw: the requester, or an in-scope admin (pending, or approved
// and not yet started). Cancel: an in-scope admin, for approved leave
// any time before its end date (including leave that has started).
router.post('/requests', requirePermission('leave:apply'), applyForLeave);
router.get('/requests', getLeaveRequests);
router.get('/requests/:id', getLeaveRequest);
router.post('/requests/:id/approve', requirePermission('leave:manage'), approveLeaveRequest);
router.post('/requests/:id/reject', requirePermission('leave:manage'), rejectLeaveRequest);
router.post('/requests/:id/withdraw', withdrawLeaveRequest);
router.post('/requests/:id/cancel', requirePermission('leave:manage'), cancelLeaveRequest);

// Calendar: who is off / on leave per day. Branch logins see only their
// branch; staff see only themselves; managers see all or a branch.
router.get('/calendar', getLeaveCalendar);

export default router;
