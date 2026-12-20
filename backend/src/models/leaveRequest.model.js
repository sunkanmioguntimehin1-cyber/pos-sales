import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One leave application: a staff member asks for `days` calendar days
 * starting on `startDate` (endDate is derived, start + days − 1).
 *
 * Days are calendar days in the range, including any weekly off days
 * inside it — the balance math counts the same way, so what is approved
 * is exactly what is deducted. Status moves pending → approved/rejected,
 * decided by a `leave:manage` holder (super admin / admin) with a note;
 * the note is required on rejection. Only approved leave blocks clock-in
 * and selling and deducts from the balance; pending leave only reserves
 * it (it counts as "planned" in the remaining balance so two pending
 * requests cannot together overspend the allowance).
 */
const leaveRequestSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    /** Local-midnight dates: leave is whole calendar days, never hours. */
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    /** Calendar days in [startDate, endDate], inclusive. */
    days: { type: Number, required: true, min: 1, max: 365 },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    decidedByName: { type: String, trim: true },
    decisionNote: { type: String, trim: true, maxlength: 500 },
    decidedAt: { type: Date },
  },
  { timestamps: true }
);

leaveRequestSchema.index({ staffId: 1, startDate: 1 });
leaveRequestSchema.index({ branchId: 1, status: 1, startDate: 1 });
leaveRequestSchema.index({ status: 1, startDate: 1 });

applyIdVirtual(leaveRequestSchema);

export const LeaveRequest = mongoose.model('LeaveRequest', leaveRequestSchema);
