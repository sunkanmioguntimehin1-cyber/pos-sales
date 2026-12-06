import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * A support ticket: a staff/branch report or request for the shop's admins.
 *
 * Three kinds share one record because they share one workflow (open ->
 * in progress -> resolved/closed, comments, an assignee):
 *  - `issue`           — "Report an issue" (till problem, stock discrepancy…)
 *  - `product_request` — a customer asked for a product the shop does not
 *                        stock yet; carries the `productRequest` details and
 *                        the customer's name/phone so admin can follow up.
 *  - `other`           — anything else. Stock transfer requests deliberately
 *                        do NOT live here; they stay in Transfers.
 *
 * Visibility is branch-scoped (enforced in the controller, not here): a
 * ticket belongs to the branch it was raised from, that branch (and its
 * creator) can see it, and holders of `support:manage` (admin / super
 * admin) see every branch's tickets.
 *
 * Names are snapshotted alongside the refs (branch, creator, reporter,
 * assignee, comment authors) so the thread still reads correctly after a
 * staff member is renamed/deleted or a branch is removed — the same
 * denormalisation transfers use for product names.
 */

export const SUPPORT_TYPES = ['issue', 'product_request', 'other'];
export const SUPPORT_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
export const SUPPORT_PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const productRequestSchema = new Schema(
  {
    /** What the customer asked for, in the staff member's words. */
    productName: { type: String, trim: true, maxlength: 200 },
    /** Suggested category (free text — the product may need a new one). */
    categorySuggestion: { type: String, trim: true, maxlength: 120 },
    /** Size / stone / variant notes, e.g. "Size 8, moissanite main stone". */
    sizeStoneNotes: { type: String, trim: true, maxlength: 500 },
    quantityWanted: {
      type: Number,
      min: 1,
      max: 100000,
      validate: {
        validator: Number.isInteger,
        message: 'Quantity wanted must be a whole number',
      },
    },
    /** True when the customer is waiting on this (in shop / will return). */
    customerWaiting: { type: Boolean, default: false },
  },
  { _id: false }
);

const supportCommentSchema = new Schema(
  {
    /** The signed-in account that posted (a branch login, staff, or admin). */
    authorId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    authorName: { type: String, trim: true },
    authorRole: { type: String, trim: true },
    /**
     * When a shared branch login posts, the staff member it attributes the
     * comment to (attribution only — branch logins have no passcode, so
     * this is never an authentication claim). Absent for personal logins,
     * where the author IS the person.
     */
    reportedByStaffId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    reportedByName: { type: String, trim: true },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const supportTicketSchema = new Schema(
  {
    type: { type: String, enum: SUPPORT_TYPES, required: true, default: 'issue' },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 4000 },
    priority: { type: String, enum: SUPPORT_PRIORITIES, default: 'normal' },
    status: { type: String, enum: SUPPORT_STATUSES, default: 'open' },

    /** The branch the ticket was raised from — auto-filled from the creator. */
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    branchName: { type: String, trim: true },

    /** The signed-in account that created it (may be a branch login). */
    createdBy: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    createdByName: { type: String, trim: true },
    createdByRole: { type: String, trim: true },
    /**
     * The person who raised it. For a personal login this is the creator;
     * for a shared branch login it is the staff member picked in the form
     * (optional — absent means "the branch" raised it).
     */
    reportedByStaffId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    reportedByName: { type: String, trim: true },

    /** Optional customer follow-up details (mainly product requests). */
    customerName: { type: String, trim: true, maxlength: 120 },
    customerPhone: { type: String, trim: true, maxlength: 40 },

    /** Only meaningful when type is `product_request`. */
    productRequest: { type: productRequestSchema, default: undefined },

    /** Admin handling it; must hold `support:manage` (checked in controller). */
    assigneeId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    assigneeName: { type: String, trim: true },

    resolutionNote: { type: String, trim: true, maxlength: 4000 },
    resolvedAt: { type: Date },
    closedAt: { type: Date },

    comments: { type: [supportCommentSchema], default: [] },
  },
  { timestamps: true }
);

supportTicketSchema.index({ branchId: 1, status: 1, updatedAt: -1 });
supportTicketSchema.index({ status: 1, updatedAt: -1 });
supportTicketSchema.index({ createdBy: 1, updatedAt: -1 });
supportTicketSchema.index({ assigneeId: 1, status: 1 });

applyIdVirtual(supportTicketSchema);

export const SupportTicket = mongoose.model('SupportTicket', supportTicketSchema);
