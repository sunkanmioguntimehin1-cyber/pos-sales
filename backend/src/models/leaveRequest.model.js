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
 *
 * Leave types (`type`): 'annual' (default — the legacy behaviour),
 * 'sick', or 'unpaid'. Annual and sick draw on their own yearly
 * allowances; unpaid has no balance, is never balance-checked, but
 * still needs approval and blocks clock-in/selling when approved.
 *
 * Half-day leave (`halfDay` 'morning' | 'afternoon'): exactly 0.5 days
 * on a single date (startDate == endDate, days == 0.5). Morning is
 * before 12:00 local, afternoon from 12:00 local — a half-day blocks
 * only its half (see leave.service.js). Morning + afternoon on the same
 * date are allowed together (a full day between two requests); the same
 * half twice, or a full day over a half-day, overlap and are rejected.
 *
 * Withdrawal / cancellation: a pending request, or an approved request
 * that has not started yet, can be withdrawn (status 'withdrawn',
 * staff-initiated or admin-initiated); an admin can cancel an approved
 * request any time before its end date (status 'cancelled'). Both free
 * the dates, so the balance is restored — only approved/pending requests
 * count towards used/planned. A rejected, withdrawn or cancelled request
 * can be neither withdrawn nor cancelled.
 */
const leaveRequestSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    /** Local-midnight dates: leave is whole calendar days, never hours. */
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    /** Calendar days in [startDate, endDate], inclusive — 0.5 for a half-day. */
    days: { type: Number, required: true, min: 0.5, max: 365 },
    /** Which allowance this draws on. Unpaid leave has no balance. */
    type: {
      type: String,
      enum: ['annual', 'sick', 'unpaid'],
      default: 'annual',
    },
    /** Half of one day, or null for full days. A half-day is always 0.5 days on one date. */
    halfDay: {
      type: String,
      enum: ['morning', 'afternoon'],
      default: null,
    },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'withdrawn', 'cancelled'],
      default: 'pending',
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    decidedByName: { type: String, trim: true },
    decisionNote: { type: String, trim: true, maxlength: 500 },
    decidedAt: { type: Date },
  },
  { timestamps: true }
);

/** Same calendar day (local), ignoring the time of day. */
function sameCalendarDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

leaveRequestSchema.pre('validate', function validateHalfDay(next) {
  if (this.halfDay) {
    if (this.days !== 0.5) {
      this.invalidate('days', 'A half-day leave request is 0.5 days');
    }
    if (!sameCalendarDay(new Date(this.startDate), new Date(this.endDate))) {
      this.invalidate('endDate', 'A half-day leave request covers a single date');
    }
  } else if (!Number.isInteger(this.days)) {
    this.invalidate('days', 'Full-day leave must be a whole number of days');
  }
  next();
});

leaveRequestSchema.index({ staffId: 1, startDate: 1 });
leaveRequestSchema.index({ branchId: 1, status: 1, startDate: 1 });
leaveRequestSchema.index({ status: 1, startDate: 1 });

applyIdVirtual(leaveRequestSchema);

export const LeaveRequest = mongoose.model('LeaveRequest', leaveRequestSchema);
