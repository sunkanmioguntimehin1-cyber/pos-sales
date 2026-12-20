import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * Chart of accounts — one shop-wide chart (banks/terminals come from the
 * store-wide Settings, so accounts are global, not per branch; branch
 * scoping lives on journal entries and expenses, not on the chart).
 *
 * `code` is the stable key: base accounts use fixed numbers, Bank/POS
 * accounts carry the configured bank/terminal id (`1010:<bankId>`).
 * Names are editable; an account with journal entries can never be
 * deleted (see accounting.controller.js).
 */
const accountSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, trim: true, maxlength: 120 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    type: {
      type: String,
      required: true,
      enum: ['asset', 'liability', 'income', 'expense', 'equity'],
    },
    /** payment | income | cogs | tax | inventory | expense | equity */
    category: { type: String, required: true, trim: true, maxlength: 40 },
    /** Configured bank id (Bank accounts) or terminal id (POS accounts). */
    refId: { type: String, trim: true, maxlength: 100 },
    /** Base chart rows are system rows; Bank/POS rows are created from Settings. */
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true }
);

accountSchema.index({ type: 1, category: 1 });

applyIdVirtual(accountSchema);

export const Account = mongoose.model('Account', accountSchema);
