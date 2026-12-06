import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One staff-activity entry: who did what, where, and to which record.
 *
 * Actor/branch names are snapshotted alongside the ids so the log still
 * reads correctly after a staff member or branch is renamed or deleted —
 * an audit trail that goes blank when its subject is removed is useless.
 *
 * `type` is a dotted string (`sale.completed`, `support.ticket_created`, …),
 * deliberately not a closed enum: other features (support tickets, transfer
 * requests) log through the same helper without a schema migration. The
 * helper in services/activity.service.js sanitises `metadata` — secrets
 * (passwords, passcodes, tokens, hashes) are stripped before anything is
 * stored, and callers must never pass them in the first place.
 */
const activityLogSchema = new Schema(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    actorName: { type: String, trim: true },
    actorRole: { type: String, trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    branchName: { type: String, trim: true },
    type: { type: String, required: true, trim: true },
    summary: { type: String, required: true, trim: true, maxlength: 500 },
    entityType: { type: String, trim: true },
    entityId: { type: String, trim: true },
    /** Human reference, e.g. an order number or ticket ref. */
    entityRef: { type: String, trim: true },
    metadata: { type: Schema.Types.Mixed, default: undefined },
  },
  { timestamps: true }
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ actorId: 1, createdAt: -1 });
activityLogSchema.index({ branchId: 1, createdAt: -1 });
activityLogSchema.index({ type: 1, createdAt: -1 });

applyIdVirtual(activityLogSchema);

export const ActivityLog = mongoose.model('ActivityLog', activityLogSchema);
