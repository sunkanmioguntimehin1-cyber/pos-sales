import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

const customerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, trim: true },
    address: { type: String, trim: true },
    weddingAnniversary: { type: Date },
    proposalAnniversary: { type: Date },
    tier: {
      type: String,
      enum: ['bronze', 'silver', 'gold', 'platinum'],
      default: 'bronze'
    },
    totalSpent: { type: Number, default: 0, min: 0 },
    visitCount: { type: Number, default: 0, min: 0 },
    lastVisit: { type: Date },
    notes: { type: String },
    /**
     * The branch this customer belongs to — where they were created or
     * first served. A branch login (and any staff locked to one branch)
     * only sees and creates customers of its own branch; admin/manager
     * roles holding `pos:any-branch` see everyone, with a branch filter.
     *
     * Optional so pre-existing customers still validate. A missing value
     * means "unassigned" (created before branch association existed):
     * those are visible to `pos:any-branch` holders only, never guessed
     * into a branch, until an admin assigns them one.
     */
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
  },
  { timestamps: true }
);

customerSchema.index({ email: 1 });
customerSchema.index({ phone: 1 }, { sparse: true });
customerSchema.index({ tier: 1 });
customerSchema.index({ branchId: 1 });
customerSchema.index({ name: 'text' });

applyIdVirtual(customerSchema);

export const Customer = mongoose.model('Customer', customerSchema);
