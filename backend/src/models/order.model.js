import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

const orderItemSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true },
  // Size sold; '' for unsized products. `sex` snapshots the product's
  // ring sizing (female/male) at sale time so receipts stay truthful if
  // the product is later re-categorised; '' for custom/unsized.
  size: { type: String, trim: true, default: '' },
  sex: { type: String, trim: true, enum: ['', 'female', 'male'], default: '' },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  totalPrice: { type: Number, required: true, min: 0 },
  /**
   * The location this unit was actually drawn from, which is not necessarily
   * the order header's branchId (the POS lets a cashier pick which till's
   * location to sell from). Restoring stock on cancel or refund has to credit
   * back the location it left, or the totals drift.
   *
   * Optional: orders placed before per-location stock existed have no value
   * here and fall back to the header branch.
   */
  locationId: { type: Schema.Types.ObjectId, ref: 'Branch' },
}, { _id: false });

/**
 * One recorded leg of how a sale was paid (Pass A). Amounts are validated
 * server-side against the server-computed total before the order is saved;
 * bank/terminal names are snapshots from Settings at sale time so history
 * and reconciliation stay truthful after Settings change. `changeDue` is
 * only ever set on a cash line that overpaid. Orders placed before this
 * existed simply have no payments array and keep their paymentMethod label.
 */
const orderPaymentSchema = new Schema({
  method: { type: String, enum: ['cash', 'transfer', 'pos'], required: true },
  amount: { type: Number, required: true, min: 0 },
  bankId: { type: String, trim: true, maxlength: 100 },
  bankName: { type: String, trim: true, maxlength: 80 },
  terminalId: { type: String, trim: true, maxlength: 100 },
  terminalName: { type: String, trim: true, maxlength: 80 },
  /** Optional transfer/card reference the cashier keyed in. */
  reference: { type: String, trim: true, maxlength: 100 },
  changeDue: { type: Number, default: 0, min: 0 },
}, { _id: false });

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    items: { type: [orderItemSchema], required: true },
    subtotal: { type: Number, required: true, min: 0 },
    /**
     * Tax recorded on this sale, computed server-side in kobo. When
     * `taxIncluded` is true this is the tax portion already inside the
     * selling prices (extracted, never added on top, so `total` is the
     * selling-price subtotal less any discount); when false it is tax
     * added on top at the till, or 0 when the POS tax toggle was off.
     * `taxRate` (%) and `taxIncluded` snapshot the store Settings at sale
     * time so reprints/receipt emails stay truthful after Settings change.
     * No defaults: orders placed before the snapshot existed leave them
     * unset and readers fall back to current Settings.
     */
    tax: { type: Number, default: 0, min: 0 },
    taxRate: { type: Number, min: 0, max: 100 },
    taxIncluded: { type: Boolean },
    /**
     * Discount actually given on this sale: the amount deducted from the
     * tax-inclusive total, plus the approved request's rate (%) that
     * produced it. Stored so receipts, order history and reports can show
     * what was given up rather than only the net total. Both are computed
     * server-side from the approved discount request — never from the
     * store rate and never from a client figure.
     */
    discount: { type: Number, default: 0, min: 0 },
    discountRate: { type: Number, default: 0, min: 0, max: 100 },
    /** Approved discount request this sale spent (null when no discount). */
    discountRequestId: { type: Schema.Types.ObjectId, ref: 'DiscountRequest' },
    total: { type: Number, required: true, min: 0 },
    /** Display label generated server-side from `payments` (back-compat). */
    paymentMethod: { type: String },
    payments: { type: [orderPaymentSchema], default: () => [] },
    /** Total cash change handed back on this sale (sum of payment changeDue). */
    changeDue: { type: Number, default: 0, min: 0 },
    /**
     * Client-generated key for one checkout attempt. A retry/double-submit
     * with the same key returns this order instead of selling twice; the
     * same key with a different payload is a 409. Sparse unique index below.
     */
    idempotencyKey: { type: String, trim: true, maxlength: 128 },
    /** Hash of the canonical checkout payload, to detect key reuse. */
    idempotencyFingerprint: { type: String },
    /** When a receipt was last emailed, and to whom (manual send only). */
    receiptEmailedAt: { type: Date },
    receiptEmailRecipient: { type: String, trim: true, maxlength: 254 },
    status: {
      type: String,
      enum: ['pending', 'completed', 'cancelled', 'refunded'],
      default: 'completed'
    },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer' },
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch' },
    notes: { type: String },
  },
  { timestamps: true }
);

orderSchema.index({ status: 1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ staffId: 1 });
orderSchema.index({ customerId: 1 });
orderSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });

applyIdVirtual(orderSchema);

export const Order = mongoose.model('Order', orderSchema);

// Same dirty-data guard as Product/StockTransfer: if duplicate idempotency
// keys already exist, index creation fails loudly but must not crash boot.
Order.on('index', (error) => {
  if (error) {
    console.error(
      '❌ Order index creation failed — duplicate idempotency keys probably ' +
      'already exist. The server keeps running, but order idempotency is NOT ' +
      `enforced by the database until duplicates are removed and the server restarted. (${error.message})`
    );
  }
});
Order.init().catch((error) => {
  console.error(`❌ Order indexes not ready: ${error.message}`);
});
