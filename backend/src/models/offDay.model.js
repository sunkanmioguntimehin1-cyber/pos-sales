import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One ad-hoc off day a staff member marked for themselves (or an admin
 * marked for them): a single date they are off and cannot clock in or
 * sell. Only one record per staff member per date (unique index).
 *
 * This is only for ad-hoc days. A weekly off day from the staff member's
 * leave pattern (LeaveSetting.offDays) needs no record — it is derived
 * from the pattern wherever "off" is judged — and approved leave is a
 * LeaveRequest, not an OffDay. So an OffDay row always means "someone
 * chose this one day".
 */
const offDaySchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    /** Local-midnight date of the off day. */
    date: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 500 },
    /** Who marked it: the staff member themselves, or an admin for them. */
    source: { type: String, enum: ['self', 'admin'], default: 'self' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    createdByName: { type: String, trim: true },
  },
  { timestamps: true }
);

offDaySchema.index({ staffId: 1, date: 1 }, { unique: true });
offDaySchema.index({ branchId: 1, date: 1 });

applyIdVirtual(offDaySchema);

export const OffDay = mongoose.model('OffDay', offDaySchema);
