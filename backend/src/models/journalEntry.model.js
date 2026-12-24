import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

/**
 * One journal entry: a balanced set of debit/credit lines.
 *
 * Immutable once posted — there is no update or delete endpoint. A
 * mistake is corrected by a reversing entry (see
 * accounting.service.js `reverseJournalEntry`), never by editing lines.
 * Marking an entry `isReversed` / `reversedBy` when its reversal posts
 * is a status flag on the entry, not an edit of its lines.
 *
 * `staffId` is the seller of record for sales (and the recorder for
 * expenses), so P&L / tax / cash reports can be filtered by staff with
 * the same scoping rules as every other report (reportScope.service.js).
 * `costLines` snapshots the product cost price used for COGS at posting
 * time, so a refund reverses exactly what the sale booked even if the
 * product's cost price has since changed.
 */
const journalLineSchema = new Schema(
  {
    accountCode: { type: String, required: true, trim: true },
    accountName: { type: String, required: true, trim: true },
    debit: { type: Number, default: 0, min: 0 },
    credit: { type: Number, default: 0, min: 0 },
    /** Payment leg this line came from (cash/transfer/pos), if any. */
    method: { type: String, trim: true },
    bankId: { type: String, trim: true },
    terminalId: { type: String, trim: true },
  },
  { _id: false }
);

const costLineSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product' },
    productName: { type: String, trim: true },
    quantity: { type: Number, min: 0 },
    unitCost: { type: Number, min: 0 },
    totalCost: { type: Number, min: 0 },
  },
  { _id: false }
);

const journalEntrySchema = new Schema(
  {
    entryNumber: { type: String, required: true, unique: true },
    date: { type: Date, required: true },
    type: {
      type: String,
      required: true,
      enum: ['sale', 'refund', 'cancel', 'expense', 'reversal'],
    },
    sourceType: { type: String, enum: ['order', 'expense', 'journal'], required: true },
    /** Order _id / Expense _id / reversed entry _id, depending on sourceType. */
    sourceId: { type: Schema.Types.ObjectId },
    orderNumber: { type: String, trim: true },
    memo: { type: String, trim: true, maxlength: 500 },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'Staff' },
    lines: { type: [journalLineSchema], required: true },
    costLines: { type: [costLineSchema], default: () => [] },
    /** The entry this one reverses (reversals only). */
    reverses: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
    isReversed: { type: Boolean, default: false },
    reversedBy: { type: Schema.Types.ObjectId, ref: 'JournalEntry' },
  },
  { timestamps: true }
);

journalEntrySchema.index({ branchId: 1, date: -1 });
journalEntrySchema.index({ staffId: 1, date: -1 });
journalEntrySchema.index({ type: 1, date: -1 });
// One sale journal per order, one refund/cancel journal per order, one
// reversal per reversed entry: backfill and re-runs are idempotent
// because a second post finds the first instead of booking twice. The
// index is partial on purpose — an edited expense posts a *new* expense
// journal for the same expense (after reversing the old one), so
// sourceType 'expense' is deliberately not unique here; the expense
// document's journalEntryId always points at its current entry.
// NOTE: do NOT add `sparse: true` here — MongoDB rejects an index that
// mixes `sparse` with `partialFilterExpression` ("cannot mix
// partialFilterExpression and sparse options"), which failed index
// creation at every boot and left the duplicate-journal guard
// unenforced. The partial filter already excludes expense entries, so
// sparse adds nothing.
journalEntrySchema.index(
  { sourceType: 1, sourceId: 1, type: 1 },
  { unique: true, partialFilterExpression: { sourceType: { $in: ['order', 'journal'] } } }
);
journalEntrySchema.index({ 'lines.accountCode': 1, date: -1 });

applyIdVirtual(journalEntrySchema);

export const JournalEntry = mongoose.model('JournalEntry', journalEntrySchema);

JournalEntry.on('index', (error) => {
  if (error) {
    console.error(`❌ JournalEntry index creation failed: ${error.message}`);
  }
});
JournalEntry.init().catch((error) => {
  console.error(`❌ JournalEntry indexes not ready: ${error.message}`);
});
