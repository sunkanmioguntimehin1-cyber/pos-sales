import { Router } from 'express';
import { getStaff, getStaffMember, createStaff, updateStaff, resetStaffPin, deleteStaff, verifyPin, setMyPin, changeMyPassword } from '../controllers/staff.controller.js';
import { authMiddleware, requirePermission, requireAnyPermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// The list backs the Staff screen (`staff:view`) and the POS attribution
// picker (`pos`). Cashiers no longer hold `staff:view`; the controller
// strips email/phone for callers who only hold `pos`.
router.get('/', requireAnyPermission('staff:view', 'pos'), getStaff);
router.post('/', requirePermission('staff:manage'), createStaff);
router.post('/verify-pin', requirePermission('pos'), verifyPin);
// Self-service: any signed-in staff manages their own passcode and password.
// Declared before the `/:staffId` routes so the literal "me" is never read as an id.
router.put('/me/pin', setMyPin);
router.put('/me/password', changeMyPassword);
router.get('/:staffId', requirePermission('staff:view'), getStaffMember);
router.put('/:staffId', requirePermission('staff:manage'), updateStaff);
// Admin set/reset of a POS passcode (forgotten, or never set). No current
// passcode needed. No permission guard here on purpose: the controller is
// the authority — `staff:manage` holders reset under the role ceiling, and
// managers reset only when the store toggle "Managers may reset staff
// passcodes" is ON, only for staff in their own branch, never for admins.
// Declared after `/me/pin` so "me" is never read as an id.
router.put('/:staffId/pin', resetStaffPin);
router.delete('/:staffId', requirePermission('staff:manage'), deleteStaff);

export default router;