import mongoose from 'mongoose';
import { Notification } from '../models/notification.model.js';
import {
  NotificationPreference,
  DEFAULT_NOTIFICATION_PREFERENCE,
} from '../models/notificationPreference.model.js';
import { getPreference } from '../services/notification.service.js';
import { runSalesDigest } from '../services/salesDigest.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);
const hasPermission = (req, permission) => (req.user?.permissions || []).includes(permission);
/** Digest runs are an admin action: super admins, or branch admins who decide leave. */
const canRunDigest = (req) => isSuperAdmin(req) || hasPermission(req, 'leave:manage');
/**
 * Notification-settings admin: the same rule as Settings itself
 * (see canOpenSettings in frontend/src/lib/auth/can.tsx) — a super
 * admin (system roles), the `administrator` role (general admin), or
 * anyone holding `settings:manage`. A `leave:manage` holder who is
 * none of those (manager / mid-admin) is NOT a notification admin:
 * they get leave notifications about their branch, but they do not
 * decide how notifications are sent.
 */
const isNotificationAdmin = (req) =>
  isSuperAdmin(req) || req.user?.role === 'administrator' || hasPermission(req, 'settings:manage');
/** Admin-facing preference fields: sales mode, large-sale threshold, and the activity toggles. */
const ADMIN_PREFERENCE_FIELDS = ['salesMode', 'largeSaleThreshold'];
const ADMIN_TOGGLES = ['clockInOut', 'sales', 'refunds', 'transfers'];

/**
 * In-app notifications (no email, no SMS).
 *
 * Every endpoint is scoped server-side to the signed-in user: a caller
 * can only list, count or mark their own notifications. Asking for
 * someone else's id is a 404, never a leak — the id is never confirmed
 * to exist for another recipient.
 */
function presentNotification(notification) {
  const doc = notification.toObject ? notification.toObject({ virtuals: true }) : notification;
  return {
    id: String(doc._id),
    recipientId: String(doc.recipientId),
    branchId: doc.branchId ? String(doc.branchId) : undefined,
    type: doc.type,
    title: doc.title,
    body: doc.body,
    link: doc.link,
    entityType: doc.entityType,
    entityId: doc.entityId,
    read: doc.read,
    readAt: doc.readAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * GET /api/notifications — the signed-in user's notifications, newest
 * first. `?unreadOnly=true` keeps only unread ones. Paginated
 * (`?page=&limit=`, default 100); the response also carries the
 * unread count so the badge needs no second call.
 */
export async function getMyNotifications(req, res) {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const filter = { recipientId: req.user.userId };
    if (req.query.unreadOnly === 'true') filter.read = false;

    const [notifications, total, unreadCount] = await Promise.all([
      Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Notification.countDocuments(filter),
      Notification.countDocuments({ recipientId: req.user.userId, read: false }),
    ]);
    res.json({
      notifications: notifications.map(presentNotification),
      pagination: paginationMeta(pagination, total),
      unreadCount,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get notifications error', message: 'Failed to load notifications' });
  }
}

/** GET /api/notifications/unread-count — the signed-in user's unread total. */
export async function getUnreadCount(req, res) {
  try {
    const unreadCount = await Notification.countDocuments({
      recipientId: req.user.userId,
      read: false,
    });
    res.json({ unreadCount });
  } catch (error) {
    respondWithError(res, error, { context: 'Get unread count error', message: 'Failed to load unread count' });
  }
}

/**
 * POST /api/notifications/:id/read — mark one notification read. Only
 * the recipient may do it; any other id (including another recipient's)
 * is a 404.
 */
export async function markNotificationRead(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid notification id' });
      return;
    }
    const notification = await Notification.findOneAndUpdate(
      { _id: id, recipientId: req.user.userId },
      { $set: { read: true, readAt: new Date() } },
      { new: true }
    );
    if (!notification) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }
    res.json({ notification: presentNotification(notification) });
  } catch (error) {
    respondWithError(res, error, { context: 'Mark notification read error', message: 'Failed to mark notification read' });
  }
}

function presentPreference(preference) {
  const defaults = DEFAULT_NOTIFICATION_PREFERENCE;
  const doc = preference?.toObject ? preference.toObject({ virtuals: true }) : preference || {};
  return {
    staffId: doc.staffId ? String(doc.staffId) : undefined,
    salesMode: doc.salesMode || defaults.salesMode,
    largeSaleThreshold:
      typeof doc.largeSaleThreshold === 'number'
        ? doc.largeSaleThreshold
        : defaults.largeSaleThreshold,
    toggles: { ...defaults.toggles, ...(doc.toggles || {}) },
    updatedAt: doc.updatedAt,
  };
}

/**
 * GET /api/notifications/preferences — the signed-in user's own
 * notification preferences, merged over the defaults (see
 * notificationPreference.model.js). A user with no stored row simply
 * gets the defaults. Admins (super admin, administrator, or a
 * `settings:manage` holder) get the full set; everyone else gets only
 * their own leave toggle — sales mode, the large-sale threshold and
 * the activity toggles are admin-facing and are never returned to
 * non-admins.
 */
export async function getMyPreferences(req, res) {
  try {
    const preferences = await getPreference(req.user.userId);
    if (isNotificationAdmin(req)) {
      res.json({ preferences });
      return;
    }
    res.json({
      preferences: {
        staffId: preferences.staffId,
        toggles: { leave: preferences.toggles.leave },
      },
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get notification preferences error', message: 'Failed to load notification settings' });
  }
}

/**
 * PUT /api/notifications/preferences — the signed-in user changes
 * their own preferences only. Validates the sales mode, the large-sale
 * threshold (naira, >= 0) and each toggle (boolean). Unknown fields
 * are ignored, never stored. Admin-facing fields (sales mode,
 * large-sale threshold, and the clock-in / sales / refunds / transfers
 * toggles) are admin-only: a non-admin who sends them gets a 403 —
 * staff may only toggle their own leave notifications.
 */
export async function updateMyPreferences(req, res) {
  try {
    const body = req.body || {};
    const admin = isNotificationAdmin(req);
    if (!admin) {
      const forbiddenField = ADMIN_PREFERENCE_FIELDS.find((field) => body[field] !== undefined);
      const forbiddenToggle = body.toggles
        ? ADMIN_TOGGLES.find((key) => body.toggles[key] !== undefined)
        : undefined;
      if (forbiddenField || forbiddenToggle) {
        res.status(403).json({
          error:
            'Only admins can change sales and activity notification settings — ' +
            'you can only change your own leave notifications',
        });
        return;
      }
    }
    const update = {};
    if (body.salesMode !== undefined) {
      if (!['immediate', 'digest'].includes(body.salesMode)) {
        res.status(400).json({ error: 'salesMode must be "immediate" or "digest"' });
        return;
      }
      update.salesMode = body.salesMode;
    }
    if (body.largeSaleThreshold !== undefined) {
      const threshold = Number(body.largeSaleThreshold);
      if (!Number.isFinite(threshold) || threshold < 0) {
        res.status(400).json({ error: 'largeSaleThreshold must be a number of naira, 0 or more' });
        return;
      }
      update.largeSaleThreshold = Math.round(threshold);
    }
    if (body.toggles !== undefined) {
      if (typeof body.toggles !== 'object' || body.toggles === null || Array.isArray(body.toggles)) {
        res.status(400).json({ error: 'toggles must be an object' });
        return;
      }
      const toggles = {};
      for (const key of Object.keys(DEFAULT_NOTIFICATION_PREFERENCE.toggles)) {
        if (body.toggles[key] !== undefined) {
          if (typeof body.toggles[key] !== 'boolean') {
            res.status(400).json({ error: `toggles.${key} must be true or false` });
            return;
          }
          toggles[key] = body.toggles[key];
        }
      }
      if (Object.keys(toggles).length > 0) {
        for (const [key, value] of Object.entries(toggles)) {
          update[`toggles.${key}`] = value;
        }
      }
    }
    if (Object.keys(update).length === 0) {
      res.status(400).json({ error: 'Nothing to update' });
      return;
    }
    const saved = await NotificationPreference.findOneAndUpdate(
      { staffId: req.user.userId },
      { $set: { ...update, branchId: req.user.branchId || undefined } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    const presented = presentPreference(saved);
    // Non-admins only ever see their own leave toggle back, matching GET.
    res.json({
      preferences: isNotificationAdmin(req)
        ? presented
        : { staffId: presented.staffId, toggles: { leave: presented.toggles.leave } },
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Update notification preferences error', message: 'Failed to save notification settings' });
  }
}

/**
 * POST /api/notifications/digest/run — send due hourly sales digests
 * now, instead of waiting for the 5-minute scheduler (see server.js).
 * Admins only (super admin, or a branch admin who decides leave).
 * Body: `{ branchId? }` to limit to one branch, `{ hourStart? }` to
 * digest one specific completed Lagos clock hour (ISO date). Returns
 * the digests sent. Re-running it is a no-op: a sent branch-hour is
 * never sent twice.
 */
export async function runDigestNow(req, res) {
  try {
    if (!canRunDigest(req)) {
      res.status(403).json({ error: 'Only admins can run the sales digest' });
      return;
    }
    const body = req.body || {};
    let branchId;
    if (body.branchId !== undefined) {
      if (!mongoose.isValidObjectId(body.branchId)) {
        res.status(400).json({ error: 'branchId must be a valid id' });
        return;
      }
      branchId = body.branchId;
      // A branch admin may only run the digest for their own branch;
      // super admins may run any branch.
      if (!isSuperAdmin(req) && req.user.branchId && String(req.user.branchId) !== String(branchId)) {
        res.status(403).json({ error: 'You can only run the digest for your own branch' });
        return;
      }
    }
    let hourStart;
    if (body.hourStart !== undefined) {
      hourStart = new Date(body.hourStart);
      if (Number.isNaN(hourStart.getTime())) {
        res.status(400).json({ error: 'hourStart must be a valid date' });
        return;
      }
    }
    const sent = await runSalesDigest({ branchId, hourStart });
    res.json({
      sent: sent.map((digest) => ({
        branchId: String(digest.branchId),
        hourStart: digest.hourStart,
        saleCount: digest.saleCount,
        total: digest.total,
      })),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Run sales digest error', message: 'Failed to run the sales digest' });
  }
}

/** POST /api/notifications/read-all — mark every own unread notification read. */
export async function markAllNotificationsRead(req, res) {
  try {
    const result = await Notification.updateMany(
      { recipientId: req.user.userId, read: false },
      { $set: { read: true, readAt: new Date() } }
    );
    res.json({ updated: result.modifiedCount ?? 0, unreadCount: 0 });
  } catch (error) {
    respondWithError(res, error, { context: 'Mark all notifications read error', message: 'Failed to mark notifications read' });
  }
}
