import mongoose from 'mongoose';
import { ActivityLog } from '../models/activityLog.model.js';
import { Branch } from '../models/branch.model.js';

/**
 * Staff activity logging — the one helper every feature logs through.
 *
 *   import { logActivity } from '../services/activity.service.js';
 *
 *   await logActivity({
 *     req,                              // optional: actor/branch from req.user
 *     type: 'support.ticket_created',   // dotted string, see ACTIVITY_TYPES
 *     summary: 'Opened support ticket "Printer offline"',
 *     entityType: 'supportTicket',
 *     entityId: ticket._id,
 *     entityRef: ticket.ref,            // optional human reference
 *     branchId: ticket.branchId,        // optional; defaults to actor's branch
 *     metadata: { priority: 'high' },   // optional; secrets are stripped
 *   });
 *
 * Support tickets / transfer requests: call exactly as above with types
 * `support.ticket_created`, `support.ticket_updated`,
 * `support.ticket_resolved`, `transfer.requested`, `transfer.approved`,
 * `transfer.rejected`. No registration needed.
 *
 * Guarantees:
 * - Never throws. Activity logging must not fail the sale/clock-in/ticket it
 *   describes; a failed write is logged to the server console and the caller
 *   carries on. Returns the created entry, or null if it could not be written.
 * - Never stores secrets. Metadata keys that look like credentials
 *   (password/passcode/pin/token/secret/hash/authorization, at any depth)
 *   are dropped. Callers still must not pass secrets — this is the backstop.
 * - Actor defaults to `req.user` (the signed-in account). Pass
 *   `actorId`/`actorName`/`actorRole` to attribute the event to someone else
 *   (e.g. the seller a branch till attributed a sale to, or the staff member
 *   who clocked in with their passcode).
 */
export const ACTIVITY_TYPES = [
  'auth.login',
  'attendance.clock_in',
  'attendance.clock_out',
  'attendance.corrected',
  'attendance.manual_entry',
  'sale.completed',
  'order.refunded',
  'order.cancelled',
  'order.status_changed',
  'stock.received',
  'stock.adjusted',
  'transfer.created',
  'transfer.requested',
  'transfer.approved',
  'transfer.rejected',
  'product.created',
  'product.updated',
  'product.deleted',
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'staff.created',
  'staff.updated',
  'staff.deleted',
  'staff.passcode_reset',
  'branch.created',
  'branch.updated',
  'branch.deleted',
  'role.delete_requested',
  'role.delete_approved',
  'role.delete_rejected',
  'role.deleted',
  // Boot-time additive top-up (role.service.js): a built-in role was
  // granted permissions added since it was seeded. Logged so an admin can
  // see what was granted and when, in the staff activity log.
  'role.permissions_granted',
  'support.ticket_created',
  'support.ticket_updated',
  'support.ticket_resolved',
];

const SECRET_KEY = /password|passcode|(^|_)pin(_|$)|token|secret|hash|authorization|credential/i;

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return undefined;
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    // ObjectIds and other class instances are stored as their string form.
    if (value._bsontype || value instanceof mongoose.Types.ObjectId) return String(value);
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) continue;
      const clean = sanitize(entry, depth + 1);
      if (clean !== undefined) out[key] = clean;
    }
    return out;
  }
  if (typeof value === 'string') return value.slice(0, 500);
  return value;
}

function validId(value) {
  return value && mongoose.isValidObjectId(value) ? value : undefined;
}

export async function logActivity({
  req,
  actorId,
  actorName,
  actorRole,
  branchId,
  branchName,
  type,
  summary,
  entityType,
  entityId,
  entityRef,
  metadata,
} = {}) {
  try {
    if (!type || !summary) return null;

    const resolvedBranchId = validId(branchId ?? req?.user?.branchId);
    let resolvedBranchName = branchName;
    if (resolvedBranchId && !resolvedBranchName) {
      const branch = await Branch.findById(resolvedBranchId).select('name').lean();
      resolvedBranchName = branch?.name;
    }

    return await ActivityLog.create({
      actorId: validId(actorId ?? req?.user?.userId),
      actorName: actorName ?? req?.user?.name,
      actorRole: actorRole ?? req?.user?.role,
      branchId: resolvedBranchId,
      branchName: resolvedBranchName,
      type: String(type).slice(0, 100),
      summary: String(summary).slice(0, 500),
      entityType: entityType ? String(entityType).slice(0, 100) : undefined,
      entityId: entityId ? String(entityId) : undefined,
      entityRef: entityRef ? String(entityRef).slice(0, 100) : undefined,
      metadata: metadata ? sanitize(metadata) : undefined,
    });
  } catch (error) {
    console.error('Activity log write failed:', error.message);
    return null;
  }
}
