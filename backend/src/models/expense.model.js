import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One shop expense (rent, salaries, transport, …).
 *
 * `category` is an expense-account code from the chart of accounts and
 * `paidFrom` is a payment-account code (Cash, a Bank account, a POS
 * terminal account). Recording an expense posts a journal entry
 * (Debit expense account / Credit paid-from account); editing it reverses
 * the old entry and posts a new one, and deleting it reverses its entry —
 * the journal itself is never edited. Every edit/delete also writes a
 * staff activity log entry, and `history` keeps the before/after on the
 * document so the audit trail survives even if the activity log is
 * filtered.
 */
const expenseHistorySchema = new Schema(
  {
    action: { type: String, required: true, enum: ['created', 'updated', 'deleted'] },
    by: { type: Schema.Types.ObjectId, ref: 'Staff' },
    byName: { type: String, trim: true },
    at: { type: Date, default: Date.now },
    note: { type: String, trim: true, maxlength: 500 },
    changes: { type: Schema.Types.Mixed, default: undefined },
  },
  { _id: false }
);

const expenseSchema = new Schema(
  {
    date: { type: Date, required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    /** Expense-account code, e.g. `6000` (Rent). */
    category: { type: String, required: true, trim: true, maxlength: 120 },
    amount: { type: Number, required: true, min: 0.01 },
    /** Payment-account code, e.g. `1000` (Cash) or `1010:<bankId>`. */
    paidFrom: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 500 },
    receiptNote: { type: String, trim: true, maxlength: 500, default: '' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    history: { type: [expenseHistorySchema], default: () => [] },
  },
  { timestamps: true }
);

expenseSchema.index({ branchId: 1, date: -1 });
expenseSchema.index({ recordedBy: 1, date: -1 });
expenseSchema.index({ category: 1, date: -1 });

applyIdVirtual(expenseSchema);

export const Expense = mongoose.model('Expense', expenseSchema);
