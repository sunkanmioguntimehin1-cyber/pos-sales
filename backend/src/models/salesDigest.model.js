import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One sent hourly sales digest: one row per branch per clock hour
 * (Africa/Lagos wall-clock hour). This is the idempotency record —
 * `runSalesDigest` creates the row *before* sending, and the unique
 * branch+hour index means a second run, a restart, or two overlapping
 * runs can never send the same branch-hour digest twice.
 *
 * `hourStart` is the Lagos wall-clock hour stored as a UTC instant
 * (see salesDigest.service.js for how it is computed). The figures
 * are snapshotted on the row so the sent digest can be audited later
 * without re-aggregating orders.
 */
const salesDigestSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    /** Start of the Lagos clock hour this digest covers, as a UTC instant. */
    hourStart: { type: Date, required: true },
    sentAt: { type: Date, required: true, default: () => new Date() },
    saleCount: { type: Number, required: true, default: 0, min: 0 },
    total: { type: Number, required: true, default: 0, min: 0 },
    /** { cash, transfer, pos } in naira, net of change given. */
    paymentBreakdown: {
      cash: { type: Number, default: 0, min: 0 },
      transfer: { type: Number, default: 0, min: 0 },
      pos: { type: Number, default: 0, min: 0 },
    },
    topSellerName: { type: String, trim: true },
    topSellerSales: { type: Number, default: 0, min: 0 },
    refundCount: { type: Number, default: 0, min: 0 },
    refundTotal: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

salesDigestSchema.index({ branchId: 1, hourStart: 1 }, { unique: true });
salesDigestSchema.index({ hourStart: 1 });

applyIdVirtual(salesDigestSchema);

export const SalesDigest = mongoose.model('SalesDigest', salesDigestSchema);
