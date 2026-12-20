import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * Leave rules: how many annual leave days a staff member may take, and
 * which weekdays are their regular off days (e.g. Sundays).
 *
 * One document per staff member (`staffId` set) is an override; the single
 * document with `staffId: null` is the store default every staff member
 * without an override inherits. There is no per-role default — a role
 * default would be ambiguous the moment someone changes role, and the
 * task's "per-role/store defaults" is covered by the store default plus
 * per-staff overrides. Only `leave:manage` holders (super admin / admin)
 * write these; `setBy`/`setByName`/`setAt` record who set it and when.
 *
 * A missing setting entirely (fresh database, nothing set yet) behaves as
 * the documented default: 21 annual leave days, no weekly off days.
 */
const leaveSettingSchema = new Schema(
  {
    /** Null = the store default; otherwise the staff member this overrides. */
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
    /** Annual leave days allowed for the year (e.g. 21). */
    annualDaysAllowed: { type: Number, required: true, min: 0, max: 365, default: 21 },
    /**
     * Regular weekly off day(s) as weekday numbers, 0 = Sunday … 6 =
     * Saturday. A staff member whose pattern includes today is Off for
     * that day automatically — no record is created for pattern days.
     */
    offDays: {
      type: [Number],
      default: [],
      validate: {
        validator: (days) =>
          Array.isArray(days) &&
          days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6),
        message: 'offDays must be weekday numbers 0 (Sunday) to 6 (Saturday)',
      },
    },
    setBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    setByName: { type: String, trim: true },
    setAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// At most one override per staff member. The partial filter excludes the
// store-default document (staffId null), which the controller keeps unique
// by upserting on { staffId: null }.
leaveSettingSchema.index(
  { staffId: 1 },
  { unique: true, partialFilterExpression: { staffId: { $type: 'objectId' } } }
);

applyIdVirtual(leaveSettingSchema);

export const LeaveSetting = mongoose.model('LeaveSetting', leaveSettingSchema);
