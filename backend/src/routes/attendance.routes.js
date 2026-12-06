import { Router } from 'express';
import {
  clockIn, clockOut, getMyAttendance, getAttendanceToday,
  getAttendanceHistory, correctAttendance, createManualAttendance,
} from '../controllers/attendance.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// Clocking: self-service (own login) or till (select staff + their
// passcode). The controller enforces who may clock whom, the assigned-
// branch rule, and that branch logins themselves never clock. No route
// permission: any signed-in staff member may clock themselves, and the
// till path is credentialed by the staff member's own passcode.
router.post('/clock-in', clockIn);
router.post('/clock-out', clockOut);

router.get('/me', getMyAttendance);
// Scoped in the controller: attendance:manage = all branches, branch login
// with attendance:view = its branch, everyone else = own records only.
router.get('/today', getAttendanceToday);
router.get('/', getAttendanceHistory);

// Corrections and manual entries are manager/admin work, with a reason.
router.post('/manual', requirePermission('attendance:manage'), createManualAttendance);
router.put('/:id/correct', requirePermission('attendance:manage'), correctAttendance);

export default router;
