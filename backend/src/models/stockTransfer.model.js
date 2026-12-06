import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

const transferItemSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  // Denormalised so a historical transfer still names what moved even if the
  // product is later renamed or deleted.
  productName: { type: String, required: true },
  // Size moved; '' for unsized products.
  size: { type: String, trim: true, default: '' },
  quantity: {
    type: Number,
    required: true,
    min: 1,
    validate: {
      validator: Number.isInteger,
      message: 'Transfer quantity must be a whole number of units',
    },
  },
}, { _id: false });

/**
 * An immutable record of stock moving between two locations.
 *
 * Transfers apply immediately and are never edited. Reversing one is a new
 * transfer in the opposite direction, which is the only way to guarantee a
 * movement is never counted twice — an editable transfer invites cancelling
 * the same movement more than once and silently corrupting both locations.
 */
const stockTransferSchema = new Schema(
  {
    fromBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    toBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    items: {
      type: [transferItemSchema],
      required: true,
      validate: {
        validator: (items) => Array.isArray(items) && items.length > 0,
        message: 'A transfer needs at least one item',
      },
    },
    // 'pending' is written BEFORE any stock moves (record-first): a crash
    // mid-transfer leaves a visible pending record to reconcile instead of
    // relocated stock with no evidence, and it never claims success.
    // 'failed' is reserved for a transfer whose rollback also failed.
    status: {
      type: String,
      enum: ['pending', 'completed', 'cancelled', 'failed'],
      // Record-first: a transfer only earns 'completed' after its stock
      // has moved and been logged. Defaulting to 'completed' would let any
      // create path that forgets the status claim a movement that may
      // never have happened.
      default: 'pending',
    },
    staffId: { type: Schema.Types.ObjectId, ref: 'Staff' },
    // Bounded: the note is copied onto every movement-log row.
    notes: { type: String, trim: true, maxlength: 500 },
    /**
     * Client-generated UUID, one per submit attempt. A repeat request with
     * the same key (double-tap, network retry) returns the original
     * transfer instead of moving the stock a second time. Sparse-unique so
     * transfers created without a key (older clients, scripts) never
     * collide with each other.
     */
    idempotencyKey: { type: String, trim: true },
  },
  { timestamps: true }
);

stockTransferSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
stockTransferSchema.index({ createdAt: -1 });
stockTransferSchema.index({ fromBranchId: 1, createdAt: -1 });
stockTransferSchema.index({ toBranchId: 1, createdAt: -1 });

applyIdVirtual(stockTransferSchema);

export const StockTransfer = mongoose.model('StockTransfer', stockTransferSchema);

// Same boot-safety as Product: if pre-existing data somehow blocks the
// unique idempotency index, log loudly and keep serving rather than
// crashing; the controller's pre-check still deduplicates repeats.
StockTransfer.on('index', (error) => {
  if (error) {
    console.error(
      `❌ StockTransfer index creation failed — transfer idempotency is not ` +
      `database-enforced until this is fixed and the server restarted. (${error.message})`
    );
  }
});
StockTransfer.init().catch((error) => {
  console.error(`❌ StockTransfer indexes not ready: ${error.message}`);
});
