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

applyIdVirtual(attendanceSchema);

export const Attendance = mongoose.model('Attendance', attendanceSchema);
