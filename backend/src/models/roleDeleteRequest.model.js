import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * An admin (holding `roles:manage`, but not a super admin) asking a super
 * admin to delete a role.
 *
 * Deleting a role is super-admin only: a non-super-admin DELETE is refused
 * outright, so this request is the admin's route — it deletes nothing by
 * itself and sits `pending` until a super admin approves (the role is then
 * deleted under the usual guards, re-checked at approval time) or rejects
 * it with a reason the requester sees.
 *
 * `roleKey` / `roleName` and the requester/reviewer names are denormalised
 * so the record still says what was asked for, and by whom, after the role
 * (or a staff account) is gone — an approved request outlives its role.
 *
 * A role may be in use when the request is made: staff can be reassigned
 * while the request waits, so in-use blocks approval, not the request.
 */
const roleDeleteRequestSchema = new Schema(
  {
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true },
    roleKey: { type: String, required: true, trim: true },
    roleName: { type: String, required: true, trim: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    requestedByName: { type: String, trim: true },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    reviewedByName: { type: String, trim: true },
    // The super admin's note: required on rejection (the requester sees
    // why), optional on approval.
    reviewNote: { type: String, trim: true, maxlength: 500 },
    reviewedAt: { type: Date },
  },
  { timestamps: true }
);

roleDeleteRequestSchema.index({ status: 1, createdAt: -1 });
roleDeleteRequestSchema.index({ requestedBy: 1, createdAt: -1 });
// At most one pending request per role, enforced by the database so two
// admins asking at the same moment cannot both get through.
roleDeleteRequestSchema.index(
  { roleId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);

applyIdVirtual(roleDeleteRequestSchema);

export const RoleDeleteRequest = mongoose.model('RoleDeleteRequest', roleDeleteRequestSchema);
