import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * Leave rules: how many leave days a staff member may take, and which
 * weekdays are their regular off days (e.g. Sundays).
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
 * the documented default: 21 annual leave days, 10 sick days, no weekly
 * off days.
 *
 * Allowances are per leave type: `allowances.annual` (default 21) and
 * `allowances.sick` (default 10). Unpaid leave has no allowance — it is
 * never balance-checked. The legacy `annualDaysAllowed` field is kept in
 * sync with `allowances.annual` (see the pre-save hook and the controller's
 * findOneAndUpdate, which writes both) so settings and requests created
 * before per-type allowances keep working: reads take the annual allowance
 * from `allowances.annual` and fall back to `annualDaysAllowed`.
 */
export const DEFAULT_ANNUAL_LEAVE_DAYS = 21;
export const DEFAULT_SICK_LEAVE_DAYS = 10;

const leaveSettingSchema = new Schema(
  {
    /** Null = the store default; otherwise the staff member this overrides. */
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', default: null },
    /** Annual leave days allowed for the year (e.g. 21). Legacy mirror of allowances.annual. */
    annualDaysAllowed: { type: Number, required: true, min: 0, max: 365, default: 21 },
    /** Per-type yearly allowances. Unpaid leave has no allowance. */
    allowances: {
      annual: { type: Number, min: 0, max: 365, default: 21 },
      sick: { type: Number, min: 0, max: 365, default: 10 },
    },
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

/**
 * Keep `annualDaysAllowed` and `allowances.annual` in sync on save: the
 * side that was explicitly changed wins, and a legacy document loaded
 * without `allowances` inherits its legacy annual figure (with the sick
 * default). Documents written through the controller's findOneAndUpdate
 * are synced there instead — this hook covers direct saves.
 */
leaveSettingSchema.pre('save', function syncAnnualAllowance() {
  if (this.isModified('allowances.annual')) {
    this.annualDaysAllowed = this.allowances.annual;
  } else if (typeof this.annualDaysAllowed === 'number') {
    this.set('allowances.annual', this.annualDaysAllowed);
  }
  if (this.allowances?.sick == null) {
    this.set('allowances.sick', DEFAULT_SICK_LEAVE_DAYS);
  }
});

// At most one override per staff member. The partial filter excludes the
// store-default document (staffId null), which the controller keeps unique
// by upserting on { staffId: null }.
leaveSettingSchema.index(
  { staffId: 1 },
  { unique: true, partialFilterExpression: { staffId: { $type: 'objectId' } } }
);

applyIdVirtual(leaveSettingSchema);

export const LeaveSetting = mongoose.model('LeaveSetting', leaveSettingSchema);
