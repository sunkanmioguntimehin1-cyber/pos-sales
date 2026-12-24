import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One discount request for one sale.
 *
 * Discounts are by request only: the till asks for a percentage (typed
 * per sale — the store discount rate in Settings is only the suggested
 * rate prefilled on the request form) and a super admin / admin approves
 * or rejects it. No discount applies without an approved request:
 * createOrder only discounts a sale backed by an approved request
 * (see orders.controller.js) and records the request on the order.
 *
 * Status moves pending → approved / rejected, decided by a
 * `discounts:manage` holder (system roles any branch, the
 * `administrator` role own branch only — see the controller's
 * decisionScopeError, the same branch rule as leave). An approved
 * request is good for one sale only and expires 1 hour after approval
 * (`expiresAt`); using it marks it `used` with the order id, so the
 * same approval can never discount a second sale. A new request from
 * the same staff member supersedes their earlier pending/approved
 * ones (they are cancelled on create), and clearing the cart or
 * completing the sale without the discount cancels the open request
 * for that sale — a request never silently carries over.
 *
 * `saleTotal` / `itemCount` are a snapshot of the till at request time,
 * for the approver's context only; the server reprices the sale itself.
 */
const discountRequestSchema = new Schema(
  {
    requestedBy: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    requestedByName: { type: String, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    /** Discount percentage the till asked for: > 0 and ≤ 100. */
    requestedRate: { type: Number, required: true, min: 0, max: 100 },
    /** Optional reason from the till ("loyal customer", "damaged box", …). */
    reason: { type: String, trim: true, maxlength: 500 },
    /** Till snapshot at request time, for the approver's context only. */
    saleTotal: { type: Number, min: 0 },
    itemCount: { type: Number, min: 0 },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'cancelled', 'used'],
      default: 'pending',
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    decidedByName: { type: String, trim: true },
    decisionNote: { type: String, trim: true, maxlength: 500 },
    decidedAt: { type: Date },
    /** Set on approval: approvedAt + 1 hour. An approved request used after this is rejected by createOrder. */
    expiresAt: { type: Date },
    /** Order the approval was spent on (status 'used' only). */
    usedByOrderId: { type: Schema.Types.ObjectId, ref: 'Order' },
  },
  { timestamps: true }
);

discountRequestSchema.index({ branchId: 1, status: 1, createdAt: -1 });
discountRequestSchema.index({ requestedBy: 1, status: 1, createdAt: -1 });
discountRequestSchema.index({ status: 1, createdAt: -1 });

applyIdVirtual(discountRequestSchema);

export const DiscountRequest = mongoose.model('DiscountRequest', discountRequestSchema);
