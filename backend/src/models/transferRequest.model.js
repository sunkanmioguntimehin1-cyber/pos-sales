import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * A branch asking another location to send it stock.
 *
 * A request moves nothing by itself. It sits `pending` until someone
 * authorised to move stock out of the source branch (`stock:transfer` —
 * a manager/admin, or source-branch staff holding that permission)
 * approves it, at which point the ordinary record-first, idempotent
 * transfer runs and `transferId` points at the StockTransfer that moved
 * the units. Rejection needs a reason, which the requester sees.
 *
 * `productName` is denormalised like StockTransfer items so the request
 * still names what was asked for if the product is later renamed/deleted.
 * `availableAtRequest` is the source shelf quantity when the request was
 * made: insufficient stock warns at request time but only blocks at
 * approval, because units may arrive (or sell) in between.
 */
const transferRequestSchema = new Schema(
  {
    fromBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    toBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true },
    // Size requested; '' for unsized products.
    size: { type: String, trim: true, default: '' },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'Requested quantity must be a whole number of units',
      },
    },
    availableAtRequest: { type: Number, min: 0 },
    note: { type: String, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'cancelled'],
      default: 'pending',
    },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    decidedAt: { type: Date },
    // Why a request was rejected; shown to the requester.
    rejectionReason: { type: String, trim: true, maxlength: 500 },
    // The StockTransfer created on approval. An approved request without
    // one means approval was interrupted mid-transfer; approving again
    // resumes it under the same transfer idempotency key, so the stock
    // still moves exactly once.
    transferId: { type: Schema.Types.ObjectId, ref: 'StockTransfer' },
  },
  { timestamps: true }
);

transferRequestSchema.index({ status: 1, createdAt: -1 });
transferRequestSchema.index({ fromBranchId: 1, createdAt: -1 });
transferRequestSchema.index({ toBranchId: 1, createdAt: -1 });
transferRequestSchema.index({ requestedBy: 1, createdAt: -1 });

applyIdVirtual(transferRequestSchema);

export const TransferRequest = mongoose.model('TransferRequest', transferRequestSchema);
