import { Router } from 'express';
import {
  clockIn, clockOut, getMyAttendance, getAttendanceToday,
  getAttendanceHistory, correctAttendance, createManualAttendance,
} from '../controllers/attendance.controller.js';
import { authMiddleware, requirePermission, requireRole, TILL_ATTENDANCE_ROLES } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// Clocking: self-service (own login) or till (select staff + their
// passcode). The controller enforces who may clock whom, the assigned-
// branch rule, and that branch logins themselves never clock. No route
// permission: any signed-in staff member may clock themselves, and the
// till path is credentialed by the staff member's own passcode. The
// clock endpoints stay open on purpose: the branch login's Attendance
// screen clocks staff in/out through them, and the server-side sale
// gate (clock-in + staff attribution) is unchanged.
router.post('/clock-in', clockIn);
router.post('/clock-out', clockOut);

// Own record only (My clock card, Leave panel): every staff member may
// read their own attendance. The board and history below are stricter.
router.get('/me', getMyAttendance);
// The attendance board and history are till-level data: only a branch
// login, a super admin, or the general admin may read them — every
// other staff account is refused here even though its role may still
// hold `attendance:view`. Scoping inside the controller is unchanged
// (attendance:manage = all branches, branch login = its branch).
router.get('/today', requireRole(...TILL_ATTENDANCE_ROLES), getAttendanceToday);
router.get('/', requireRole(...TILL_ATTENDANCE_ROLES), getAttendanceHistory);

// Corrections and manual entries are manager/admin work, with a reason.
router.post('/manual', requirePermission('attendance:manage'), createManualAttendance);
router.put('/:id/correct', requirePermission('attendance:manage'), correctAttendance);

export default router;
