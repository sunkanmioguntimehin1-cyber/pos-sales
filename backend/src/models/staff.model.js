import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * The Staff collection holds every login account — people (admin, manager,
 * cashier, custom roles) AND each branch's shared branch login (role
 * `branch`, one per location, created from Add/Edit Branch). The Branch
 * collection holds locations only, never accounts. There is no separate
 * User table: a "branch login" is a Staff document, not a Branch document
 * and not a person, so it has no POS passcode and never clocks in.
 */
const staffSchema = new Schema(
  {
    email: { type: String, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    passwordHash: { type: String },
    pinHash: { type: String },
    role: {
      type: String,
      required: true,
      default: 'cashier'
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active'
    },
    /**
     * The location this person works at. Sales are only possible at the
     * branch on the staff member's record (admins are exempt — they are not
     * location-bound), so this decides which POS shows them.
     *
     * Optional in the schema so pre-existing documents still validate;
     * `backfillStaffBranch()` fills in the head office on boot, so a missing
     * value only means "not yet backfilled", never "works everywhere".
     */
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },

    // Self-service password reset. Only the SHA-256 hash of the emailed token
    // is stored (never the raw token); cleared after use or expiry.
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },

    /**
     * Token version: bumped on every login-password change (see
     * auth.controller / staff.controller / branches.controller). JWTs carry
     * the version they were issued at and authMiddleware rejects a token
     * whose version no longer matches, so changing a password cancels all
     * existing logins immediately instead of leaving them valid for the
     * token's remaining 7 days. Passcode (POS PIN) changes do NOT bump it —
     * a PIN is not a JWT login, so resetting one must not sign anyone out.
     * Defaults to 0, which is also what a pre-existing token (issued before
     * this field existed, carrying no version claim) compares as.
     */
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

staffSchema.index({ email: 1 }, { sparse: true });
staffSchema.index({ role: 1 });
staffSchema.index({ status: 1 });
staffSchema.index({ branchId: 1 });

applyIdVirtual(staffSchema);

export const Staff = mongoose.model('Staff', staffSchema);
