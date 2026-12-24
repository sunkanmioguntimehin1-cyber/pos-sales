import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * In-app notifications — no email, no SMS. A notification is written for
 * one staff member (`recipientId`) and read only by them; the list and
 * unread-count endpoints are scoped server-side to the signed-in user.
 *
 * `link` is always an in-app path the frontend can navigate to, never an
 * external URL. Leave notifications link to the Leave panel with the
 * request attached when one exists:
 *   `/dashboard?section=leave` (no specific request) or
 *   `/dashboard?section=leave&requestId=<leave request id>`
 * `entityType` / `entityId` name the thing the notification is about
 * (e.g. entityType 'leave-request', entityId the request's id) so a
 * client can deep-link or fetch it without parsing the link.
 *
 * Types are namespaced by module (`leave.requested`, `leave.approved`,
 * …) so other modules can add their own without colliding.
 *
 * Activity notifications for branch admins / super admins:
 *   `attendance.clock_in` / `attendance.clock_out` — a staff member
 *     clocked in/out (link: `/dashboard?section=attendance`).
 *   `sale.completed` — a sale completed at the till
 *     (link: `/dashboard?section=orders`).
 *   `order.refunded` / `order.cancelled` — a sale reversed
 *     (link: `/dashboard?section=orders`).
 *   `transfer.created` — a direct stock transfer moved stock
 *     (link: `/dashboard?section=transfers`).
 *   `transfer.requested` / `transfer.approved` / `transfer.rejected` —
 *     a transfer request lifecycle event
 *     (link: `/dashboard?section=transfers`).
 *   `discount.requested` / `discount.approved` / `discount.rejected` —
 *     a discount request lifecycle event. Requested goes to the branch
 *     admins / super admins (link: `/dashboard?section=orders`, Discount
 *     requests panel); the decision goes back to the requester.
 *     Gated by the same preference toggle as leave decisions.
 *   `sales.digest` — the hourly sales summary for a branch, sent to
 *     admins who chose digest mode (link: `/dashboard?section=orders`).
 * One notification per event, never per item. Sales are the noisy one:
 * an admin on digest mode gets one summary per branch-hour instead of
 * a message per sale; large sales and refunds still come straight
 * away (see notificationPreference.model.js).
 */
const notificationSchema = new Schema(
  {
    recipientId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    type: {
      type: String,
      required: true,
      enum: [
        'leave.requested',
        'leave.approved',
        'leave.rejected',
        'leave.withdrawn',
        'leave.cancelled',
        'leave.off_day_cancelled',
        'attendance.clock_in',
        'attendance.clock_out',
        'sale.completed',
        'order.refunded',
        'order.cancelled',
        'transfer.created',
        'transfer.requested',
        'transfer.approved',
        'transfer.rejected',
        'discount.requested',
        'discount.approved',
        'discount.rejected',
        'sales.digest',
      ],
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    body: { type: String, required: true, trim: true, maxlength: 1000 },
    /** In-app path, e.g. '/dashboard?section=leave&requestId=…'. */
    link: { type: String, trim: true, maxlength: 500 },
    entityType: { type: String, trim: true, maxlength: 100 },
    entityId: { type: String, trim: true, maxlength: 100 },
    read: { type: Boolean, default: false },
    readAt: { type: Date },
  },
  { timestamps: true }
);

// The inbox query (own notifications, newest first) and the unread badge.
notificationSchema.index({ recipientId: 1, createdAt: -1 });
notificationSchema.index({ recipientId: 1, read: 1 });

applyIdVirtual(notificationSchema);

export const Notification = mongoose.model('Notification', notificationSchema);
