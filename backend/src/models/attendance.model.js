import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One clock-in/clock-out pair for one staff member at one branch.
 *
 * There is no shift schedule in settings, so a record is simply when the
 * person resumed (`clockInAt`) and when they closed (`clockOutAt`, null while
 * still in). `status` is stored on write and re-derived on read (see the
 * controller): an open record from a previous day reads as
 * `missing-clock-out` even though nothing wrote to it overnight.
 *
 * Admin corrections never silently rewrite history: `editedBy`/`editReason`
 * hold the latest correction and `corrections` keeps every one, with the
 * times as they were before it.
 */
const correctionSchema = new Schema(
  {
    editedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    editedByName: { type: String, trim: true },
    reason: { type: String, required: true, trim: true },
    previousClockInAt: { type: Date },
    previousClockOutAt: { type: Date },
    clockInAt: { type: Date },
    clockOutAt: { type: Date },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const attendanceSchema = new Schema(
  {
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    clockInAt: { type: Date, required: true },
    clockOutAt: { type: Date, default: null },
    /** Minutes between in and out; null while still clocked in. */
    durationMinutes: { type: Number, default: null },
    status: {
      type: String,
      enum: ['present', 'still-clocked-in', 'missing-clock-out'],
      default: 'still-clocked-in',
    },
    /** How the clock-in was recorded: own login, branch till + passcode, or an admin entry. */
    source: { type: String, enum: ['self', 'till', 'admin'], default: 'self' },
    clockOutSource: { type: String, enum: ['self', 'till', 'admin'] },
    notes: { type: String, trim: true, maxlength: 500 },
    editedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    editedByName: { type: String, trim: true },
    editReason: { type: String, trim: true, maxlength: 500 },
    corrections: { type: [correctionSchema], default: [] },
  },
  { timestamps: true }
);

attendanceSchema.index({ staffId: 1, clockInAt: -1 });
attendanceSchema.index({ branchId: 1, clockInAt: -1 });
// The "no double clock-in" lookup: open records per staff member.
attendanceSchema.index({ staffId: 1, clockOutAt: 1 });
// At most ONE open record per staff member, enforced by the database, not
// just the controller's check-then-create (two tills clocking the same
// person in at the same moment must not both succeed — the loser gets a
// duplicate-key error the controller turns into the same 409). Closed
// records are outside the partial filter, so history is unlimited.
// NOTE: if a database already holds duplicate open records for someone
// (created before this index), index creation will fail until those are
// closed/corrected — check the boot log after deploying.
attendanceSchema.index(
  { staffId: 1 },
  { unique: true, partialFilterExpression: { clockOutAt: null } }
);

applyIdVirtual(attendanceSchema);

export const Attendance = mongoose.model('Attendance', attendanceSchema);
