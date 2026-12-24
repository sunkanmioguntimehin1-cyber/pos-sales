import { Notification } from '../models/notification.model.js';
import {
  NotificationPreference,
  DEFAULT_NOTIFICATION_PREFERENCE,
} from '../models/notificationPreference.model.js';
import { Role } from '../models/role.model.js';
import { Staff } from '../models/staff.model.js';

/**
 * In-app notifications (no email, no SMS).
 *
 * `createNotification` writes one notification for one staff member.
 * `notifyAdminsOfBranch` fans a payload out to the people who decide
 * leave for a branch: staff holding `leave:manage` in that branch, plus
 * super admins (holders of a system role — `super-admin` / `admin`),
 * who decide leave for every branch. Inactive accounts never get one.
 *
 * Both helpers never throw: a failed notification write is logged to the
 * server console and the caller carries on — a notification must never
 * fail the leave action it describes (same guarantee as logActivity).
 *
 * Preferences: every send goes through the recipient's
 * NotificationPreference (see notificationPreference.model.js). A
 * toggled-off event family sends nothing to that person, and sales
 * obey the per-admin `salesMode` — `notifySaleCompleted` sends an
 * immediate message only to immediate-mode admins (and to anyone for
 * a large sale); digest-mode admins get the hourly summary instead
 * (salesDigest.service.js). A staff member with no preference row
 * uses the defaults (digest mode, ₦50,000 large-sale threshold, all
 * toggles on).
 */

/**
 * Which preference toggle gates a notification type. Unknown types
 * default to `leave` — the oldest family — so a new type is never
 * silently un-gated; add it here when the type is introduced.
 */
export function toggleKeyForType(type = '') {
  if (type.startsWith('attendance.')) return 'clockInOut';
  if (type === 'sale.completed' || type === 'sales.digest') return 'sales';
  if (type.startsWith('order.')) return 'refunds';
  if (type.startsWith('transfer.')) return 'transfers';
  if (type.startsWith('leave.')) return 'leave';
  // Discount requests are decided by the same people as leave, so they
  // share the leave toggle — an admin who silenced leave decisions
  // silences discount requests too, and there is no separate toggle to
  // keep in sync.
  if (type.startsWith('discount.')) return 'leave';
  return 'leave';
}

/** A staff member's effective preferences: stored row merged over the defaults. Never throws. */
export async function getPreference(staffId) {
  const defaults = DEFAULT_NOTIFICATION_PREFERENCE;
  if (!staffId) {
    return {
      staffId: null,
      salesMode: defaults.salesMode,
      largeSaleThreshold: defaults.largeSaleThreshold,
      toggles: { ...defaults.toggles },
    };
  }
  try {
    const stored = await NotificationPreference.findOne({ staffId }).lean();
    if (!stored) {
      return {
        staffId: String(staffId),
        salesMode: defaults.salesMode,
        largeSaleThreshold: defaults.largeSaleThreshold,
        toggles: { ...defaults.toggles },
      };
    }
    return {
      staffId: String(stored.staffId),
      branchId: stored.branchId ? String(stored.branchId) : undefined,
      salesMode: stored.salesMode || defaults.salesMode,
      largeSaleThreshold:
        typeof stored.largeSaleThreshold === 'number'
          ? stored.largeSaleThreshold
          : defaults.largeSaleThreshold,
      toggles: { ...defaults.toggles, ...(stored.toggles || {}) },
    };
  } catch (error) {
    console.error('Notification preference read failed:', error.message);
    return {
      staffId: String(staffId),
      salesMode: defaults.salesMode,
      largeSaleThreshold: defaults.largeSaleThreshold,
      toggles: { ...defaults.toggles },
    };
  }
}

/** Preferences for several staff members at once, keyed by staff id string. Never throws. */
export async function getPreferences(staffIds) {
  const ids = [...new Set((staffIds || []).filter(Boolean).map(String))];
  const map = new Map();
  await Promise.all(
    ids.map(async (id) => {
      map.set(id, await getPreference(id));
    })
  );
  return map;
}

/**
 * Write one notification to one person, honouring their preference
 * toggle for the notification's type — a toggled-off family sends
 * nothing. Returns the created notification, or null when the
 * recipient has that family off or the write failed. Never throws.
 */
export async function notifyOne({ recipientId, branchId, type, ...payload } = {}) {
  if (!recipientId) return null;
  try {
    const preference = await getPreference(recipientId);
    if (preference.toggles[toggleKeyForType(type)] === false) return null;
    return await createNotification({ ...payload, recipientId, branchId, type });
  } catch (error) {
    console.error('Notification send failed:', error.message);
    return null;
  }
}

/**
 * Write one notification. `link` is an in-app path (see
 * notification.model.js for the shape); `entityType`/`entityId` name
 * the thing it is about. Returns the created notification, or null when
 * it could not be written.
 *
 * Prefer `notifyOne` / `notifyBranchAdmins` / `notifySaleCompleted`
 * over calling this directly: this raw write does NOT check the
 * recipient's preferences.
 */
export async function createNotification({
  recipientId,
  branchId,
  type,
  title,
  body,
  link,
  entityType,
  entityId,
} = {}) {
  if (!recipientId) return null;
  try {
    return await Notification.create({
      recipientId,
      branchId: branchId || undefined,
      type,
      title,
      body,
      link,
      entityType,
      entityId: entityId ? String(entityId) : undefined,
    });
  } catch (error) {
    console.error('Notification write failed:', error.message);
    return null;
  }
}

/**
 * The admin set for a branch: `leave:manage` holders in that branch
 * (admin / manager / mid-admin — the people who decide things for the
 * branch) plus system-role staff (super admins), who decide for every
 * branch. `branchIds` may be one branch id or an array (a transfer
 * touches two branches); each person is notified once even if they
 * qualify through both. Inactive accounts never get one.
 * `excludeStaffId` skips one person (e.g. the actor, who may
 * themselves hold `leave:manage` — nobody is notified about their own
 * action). Never throws: a failed fan-out is logged and returns [].
 */
export async function findBranchAdminRecipients(branchIds) {
  // A branch ref may arrive as a populated document (leave requests
  // populate branchId) or a raw id — take the id either way. Taking
  // String() of a populated document gives its inspected text, which
  // Mongoose then fails to cast to ObjectId and the whole fan-out
  // dies silently (the service never throws).
  const ids = (Array.isArray(branchIds) ? branchIds : [branchIds])
    .filter(Boolean)
    .map((id) => String(id?._id || id));
  const [manageRoles, systemRoles] = await Promise.all([
    Role.find({ permissions: 'leave:manage', isSystem: { $ne: true } })
      .select('key')
      .lean(),
    Role.find({ isSystem: true }).select('key').lean(),
  ]);
  const manageKeys = manageRoles.map((role) => role.key);
  const systemKeys = systemRoles.map((role) => role.key);
  if (manageKeys.length === 0 && systemKeys.length === 0) return [];
  return Staff.find({
    status: 'active',
    $or: [
      // Branch admins decide only their own branch.
      ...(manageKeys.length && ids.length
        ? [{ role: { $in: manageKeys }, branchId: { $in: ids } }]
        : []),
      // System roles decide every branch.
      ...(systemKeys.length ? [{ role: { $in: systemKeys } }] : []),
    ],
  })
    .select('_id')
    .lean();
}

async function fanOutToRecipients(recipients, branchId, payload, { excludeStaffId } = {}) {
  const created = [];
  const seen = new Set();
  // One preference read for the whole fan-out; a toggled-off family
  // sends nothing to that recipient (see notifyOne).
  const preferences = await getPreferences(recipients.map((r) => r._id));
  for (const recipient of recipients) {
    const id = String(recipient._id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (excludeStaffId && id === String(excludeStaffId)) continue;
    const preference = preferences.get(id);
    if (preference && preference.toggles[toggleKeyForType(payload.type)] === false) continue;
    const notification = await createNotification({
      ...payload,
      recipientId: recipient._id,
      branchId: branchId || payload.branchId,
    });
    if (notification) created.push(notification);
  }
  return created;
}

/**
 * Notify the leave deciders for `branchId` — `leave:manage` holders in
 * that branch, plus system-role staff (super admins) from any branch.
 * `excludeStaffId` skips one person (e.g. the applicant, who may
 * themselves hold `leave:manage`). Returns the notifications created.
 */
export async function notifyAdminsOfBranch(branchId, payload, { excludeStaffId } = {}) {
  try {
    const recipients = await findBranchAdminRecipients(branchId);
    return fanOutToRecipients(recipients, branchId, payload, { excludeStaffId });
  } catch (error) {
    console.error('Notify leave admins failed:', error.message);
    return [];
  }
}

/**
 * Notify the branch admins / super admins for one or more branches
 * about an activity event (clock in/out, sale, transfer). Same
 * recipient rule as `notifyAdminsOfBranch` — the leave deciders are
 * the branch's admins — so activity notifications go to the same
 * people who already decide leave for that branch, plus super admins.
 * `branchId` may be a single id or an array of ids.
 */
export async function notifyBranchAdmins(branchId, payload, { excludeStaffId } = {}) {
  try {
    const recipients = await findBranchAdminRecipients(branchId);
    const firstBranch = Array.isArray(branchId) ? branchId[0] : branchId;
    return fanOutToRecipients(recipients, firstBranch, payload, { excludeStaffId });
  } catch (error) {
    console.error('Notify branch admins failed:', error.message);
    return [];
  }
}

/**
 * Sale notification, routed per admin by their own preference
 * (notificationPreference.model.js):
 *
 * - `sales` toggle off → nothing, for that admin.
 * - Sale total at or above the admin's `largeSaleThreshold` → an
 *   immediate "Large sale" notification, even in digest mode.
 * - `salesMode: 'immediate'` → one immediate notification per sale.
 * - `salesMode: 'digest'` (the default) → nothing now; the sale is
 *   picked up by the hourly digest (salesDigest.service.js).
 *
 * `order.total` is in naira (see orders.controller.js). The seller
 * never notifies themselves. Never throws.
 */
export async function notifySaleCompleted({
  branchId,
  branchName,
  order,
  sellerId,
  sellerName,
  paymentLabel,
} = {}) {
  try {
    const recipients = await findBranchAdminRecipients(branchId);
    if (recipients.length === 0) return [];
    const preferences = await getPreferences(recipients.map((r) => r._id));
    const created = [];
    const seen = new Set();
    const total = Number(order?.total || 0);
    const itemCount = order?.items?.length || 0;
    for (const recipient of recipients) {
      const id = String(recipient._id);
      if (seen.has(id)) continue;
      seen.add(id);
      if (sellerId && id === String(sellerId)) continue;
      const preference = preferences.get(id);
      if (!preference || preference.toggles.sales === false) continue;
      const isLargeSale = total >= (preference.largeSaleThreshold ?? 50000);
      if (!isLargeSale && preference.salesMode === 'digest') continue;
      const notification = await createNotification({
        recipientId: recipient._id,
        branchId,
        type: 'sale.completed',
        title: isLargeSale
          ? `Large sale — ${formatNaira(total)} at ${branchName}`
          : `Sale of ${formatNaira(total)} at ${branchName}`,
        body:
          `${sellerName} made a sale of ${formatNaira(total)} at ${branchName} ` +
          `(${itemCount} item${itemCount === 1 ? '' : 's'}, ${paymentLabel || 'sale'})` +
          (isLargeSale ? ' — large sale, sent straight away' : ''),
        link: '/dashboard?section=orders',
        entityType: 'order',
        entityId: String(order._id),
      });
      if (notification) created.push(notification);
    }
    return created;
  } catch (error) {
    console.error('Notify sale failed:', error.message);
    return [];
  }
}

const formatNaira = (naira) =>
  `₦${Number(naira).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
