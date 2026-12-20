import { Router } from 'express';
import {
  getMyNotifications,
  getUnreadCount,
  markNotificationRead,
  markAllNotificationsRead,
  getMyPreferences,
  updateMyPreferences,
  runDigestNow,
} from '../controllers/notifications.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

/**
 * In-app notifications (no email, no SMS). Auth required; every
 * endpoint is scoped server-side to the signed-in user — a caller only
 * ever sees their own notifications (see notifications.controller.js).
 *
 *   GET  /api/notifications             own notifications, newest first (?unreadOnly=true, ?page=&limit=)
 *   GET  /api/notifications/unread-count  own unread total
 *   POST /api/notifications/:id/read    mark one read
 *   POST /api/notifications/read-all    mark all own notifications read
 *   GET  /api/notifications/preferences own notification preferences — full set for
 *        admins (super admin / administrator / settings:manage), leave toggle only for others
 *   PUT  /api/notifications/preferences change your own preferences — staff may only toggle
 *        their own leave notifications; admin-facing fields are admin-only (403 otherwise)
 *   POST /api/notifications/digest/run  send due hourly sales digests now (admins only)
 */
const router = Router();

router.use(authMiddleware);

router.get('/', getMyNotifications);
router.get('/unread-count', getUnreadCount);
router.get('/preferences', getMyPreferences);
router.put('/preferences', updateMyPreferences);
router.post('/digest/run', runDigestNow);
router.post('/:id/read', markNotificationRead);
router.post('/read-all', markAllNotificationsRead);

export default router;
