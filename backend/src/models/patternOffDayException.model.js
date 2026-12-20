import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * A one-off exception to a weekly off-day pattern: one specific date a
 * staff member works even though their leave pattern says that weekday
 * is off. Created when an admin (or the staff member) cancels a
 * pattern off day for that one date — the pattern itself is untouched,
 * so the same weekday next week is still off.
 *
 * This is only for pattern days. An ad-hoc off day (an OffDay row) is
 * cancelled by deleting the row; there is nothing to except. Approved
 * leave is never excepted here — a leave day is cancelled by cancelling
 * the leave request instead.
 *
 * Invariant: an exception and an OffDay row never coexist for the same
 * staff member and date. Marking an off day for a date that has an
 * exception deletes the exception first (the new off-day choice wins);
 * cancelling an off day for a pattern date deletes the OffDay row (if
 * any) and creates the exception.
 */
const patternOffDayExceptionSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    /** Local-midnight date of the one date that is worked instead. */
    date: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 500 },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    cancelledByName: { type: String, trim: true },
  },
  { timestamps: true }
);

patternOffDayExceptionSchema.index({ staffId: 1, date: 1 }, { unique: true });
patternOffDayExceptionSchema.index({ branchId: 1, date: 1 });

applyIdVirtual(patternOffDayExceptionSchema);

export const PatternOffDayException = mongoose.model(
  'PatternOffDayException',
  patternOffDayExceptionSchema
);
