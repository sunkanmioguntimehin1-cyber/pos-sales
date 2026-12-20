import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One staff member's notification preferences — how (and whether) each
 * kind of in-app notification reaches them. There is no global switch:
 * every person chooses for themselves, and every notification sender
 * must respect the recipient's preferences (see
 * notification.service.js).
 *
 * - `salesMode`: how sale notifications arrive. `immediate` = one
 *   message per sale, as it happens. `digest` (the default) = no
 *   per-sale message; instead one hourly "Sales summary" per branch
 *   (see salesDigest.service.js). Large sales and refunds always come
 *   straight away, whatever the mode.
 * - `largeSaleThreshold`: a sale of this total or more (naira) is a
 *   "Large sale" and always notifies immediately, even in digest mode.
 *   Default ₦50,000.
 * - `toggles`: one switch per event family. Turning one off means that
 *   person gets nothing of that kind — not even a digest line for sales.
 *   All default on. `leave` covers a staff member's own leave
 *   decisions (approved/rejected/withdrawn/cancelled) as well as the
 *   admin fan-out for their branch.
 *
 * A staff member with no row simply uses the defaults above; the row
 * is created the first time they change a setting.
 */
const notificationPreferenceSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    salesMode: { type: String, enum: ['immediate', 'digest'], default: 'digest' },
    /** Naira. A sale at or above this total always notifies immediately. */
    largeSaleThreshold: { type: Number, default: 50000, min: 0 },
    toggles: {
      clockInOut: { type: Boolean, default: true },
      sales: { type: Boolean, default: true },
      refunds: { type: Boolean, default: true },
      transfers: { type: Boolean, default: true },
      leave: { type: Boolean, default: true },
    },
  },
  { timestamps: true }
);

notificationPreferenceSchema.index({ branchId: 1 });

applyIdVirtual(notificationPreferenceSchema);

export const NotificationPreference = mongoose.model(
  'NotificationPreference',
  notificationPreferenceSchema
);

export const DEFAULT_NOTIFICATION_PREFERENCE = Object.freeze({
  salesMode: 'digest',
  largeSaleThreshold: 50000,
  toggles: Object.freeze({
    clockInOut: true,
    sales: true,
    refunds: true,
    transfers: true,
    leave: true,
  }),
});
