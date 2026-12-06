import mongoose, { Schema } from 'mongoose';
import { applyIdVirtual } from './plugins/applyIdVirtual.js';

const sizeStockSchema = new Schema(
  {
    size: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 0, default: 0 },
  },
  { _id: false }
);

/**
 * One stone slot (main or side). Only meaningful when the product's
 * category enables stones (Category.hasStones, inherited parent →
 * child); the controller enforces that, plus "enabled ⇒ valid type".
 * A disabled stone is always stored with type '' and details ''.
 * `details` is free text (carat / clarity / colour / count) and is
 * also where an 'other' stone is named (e.g. "Sapphire, 1.2ct").
 */
const stoneSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    type: {
      type: String,
      trim: true,
      enum: ['', 'diamond', 'cubic-zirconia', 'moissanite', 'other'],
      default: '',
    },
    details: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const emptyStone = () => ({ enabled: false, type: '', details: '' });

const productSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true },
    barcode: { type: String, trim: true },
    description: { type: String, trim: true },
    size: { type: String, trim: true },
    // Captured at product creation: 'female' | 'male' | '' (custom/unspecified).
    sex: { type: String, trim: true, enum: ['', 'female', 'male'], default: '' },
    // Per-size quantity breakdown: a CACHE of the per-branch Stock rows
    // (the source of truth), reconciled on every stock write by
    // stock.service.js. Non-empty means this is a sized product — its
    // stock lives in sized Stock rows, one per branch+size, and these
    // quantities are the company-wide sum per size. Empty = unsized.
    sizeStocks: { type: [sizeStockSchema], default: [] },
    // Main/side stones for stone-category products (e.g. rings). Each
    // slot toggles independently; both disabled = no stones, which is
    // the default so existing products are unaffected.
    stones: {
      type: new Schema(
        {
          mainStone: { type: stoneSchema, default: emptyStone },
          sideStone: { type: stoneSchema, default: emptyStone },
        },
        { _id: false }
      ),
      default: () => ({ mainStone: emptyStone(), sideStone: emptyStone() }),
    },
    colour: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    costPrice: { type: Number, min: 0 },
    // Informational per-unit cost breakdown on top of costPrice (shown in the
    // product view panel; not factored into checkout or profit analysis).
    overheadCost: { type: Number, min: 0, default: 0 },
    operatingCost: { type: Number, min: 0, default: 0 },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category' },
    image: { type: String },
    stock: { type: Number, default: 0, min: 0 },
    lowStockThreshold: { type: Number, default: 10, min: 0 },
    isActive: { type: Boolean, default: true },
    // Whether this product attracts the store's tax rate at checkout.
    taxable: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// Unique where present: two products sharing a barcode/SKU make scanning
// and code-based lookups ambiguous (the till sells whichever it finds
// first). Sparse so products without a code — and the many with no SKU —
// do not collide on a missing value. Controllers normalise '' to absent,
// because an empty string is a value and would collide under sparse too.
productSchema.index({ sku: 1 }, { unique: true, sparse: true });
productSchema.index({ barcode: 1 }, { unique: true, sparse: true });
productSchema.index({ categoryId: 1 });
productSchema.index({ isActive: 1 });
productSchema.index({ name: 'text', description: 'text' });

/**
 * Business-wide total across all locations.
 *
 * `stock` holds the total on disk, but GET /api/products?branchId=X rewrites it
 * in the response to that location's quantity. Stashing the real total in
 * $locals and reading it back through this virtual means the client can show
 * "3 here / 40 company-wide" from one payload. When the response is not
 * location-scoped it simply mirrors `stock`.
 */
productSchema.virtual('totalStock').get(function getTotalStock() {
  return this.$locals.totalStock ?? this.stock ?? 0;
});

/**
 * This response's stock baseline for restock flags.
 *
 * GET /api/products?branchId=X swaps in that location's per-shelf minimum, so
 * the Inventory screen compares against the branch's own target. Without a
 * branch the company default (the product threshold) applies. Like totalStock,
 * the value is stashed in $locals — it is a view-specific number, never
 * persisted onto the product document.
 */
productSchema.virtual('minQuantity').get(function getMinQuantity() {
  return this.$locals.minQuantity ?? this.lowStockThreshold ?? 0;
});

/**
 * A product is sized exactly when it carries a per-size breakdown. This
 * is the single definition every stock path keys off; the virtual keeps
 * callers from re-deriving it (and disagreeing) inline.
 */
productSchema.virtual('isSized').get(function getIsSized() {
  return Array.isArray(this.sizeStocks) && this.sizeStocks.length > 0;
});

applyIdVirtual(productSchema);

export const Product = mongoose.model('Product', productSchema);

// Index creation is asynchronous (Mongoose autoIndex on first use). If an
// existing database already holds duplicate barcodes/SKUs, building the
// unique indexes above fails — that must be loud but must NOT crash the
// server on boot: the shop keeps trading, the create/update endpoints
// still reject new duplicates with a friendly 409 (they pre-check), and
// the operator deduplicates the old rows, after which a restart builds
// the indexes. Without this handler the failure surfaces as an unhandled
// rejection / uncaught 'index' error and can take the process down.
Product.on('index', (error) => {
  if (error) {
    console.error(
      '❌ Product index creation failed — duplicate barcode/SKU values probably ' +
      'already exist. The server keeps running and new duplicates are rejected, ' +
      `but uniqueness is NOT enforced by the database until duplicates are removed and the server restarted. (${error.message})`
    );
  }
});
Product.init().catch((error) => {
  console.error(`❌ Product indexes not ready: ${error.message}`);
});
