import mongoose from 'mongoose';
import { Stock } from '../models/stock.model.js';
import { Product } from '../models/product.model.js';
import { Branch } from '../models/branch.model.js';
import { Staff } from '../models/staff.model.js';
import { recordMovements } from './stockLog.service.js';

/**
 * Thrown when a decrement would take a location below zero. Distinct from a
 * generic error so callers can decide between clamping (the manual stock
 * screen's historical behaviour) and rejecting (a sale must not oversell).
 */
export class InsufficientStockError extends Error {
  constructor(productId, branchId, requested, available, size = '') {
    super(
      `Insufficient stock${size ? ` (size ${size})` : ''} at this location: ` +
      `${available} available, ${requested} requested`
    );
    this.name = 'InsufficientStockError';
    this.productId = productId;
    this.branchId = branchId;
    this.requested = requested;
    this.available = available;
    this.size = size;
  }
}

function toObjectId(value) {
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value));
}

/** Canonical size key: trimmed string, '' for unsized. */
export function normalizeStockSize(size) {
  return String(size ?? '').trim();
}

/**
 * Size ordering for display/cache: numeric sizes numerically (7 before
 * 10), everything else locale/numeric-aware (S, M, L stay alphabetical —
 * the cache preserves the product's existing size order first, so a
 * custom S/M/L/XL list is not reshuffled by reconciliation).
 */
export function compareSizes(a, b) {
  const left = normalizeStockSize(a);
  const right = normalizeStockSize(b);
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (left !== '' && right !== '' && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }
  return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
}

/** A product is sized exactly when its per-size breakdown is non-empty. */
export function productIsSized(product) {
  return Array.isArray(product?.sizeStocks) && product.sizeStocks.length > 0;
}

/**
 * Refuses a stock write for a product or branch that does not exist.
 *
 * Stock rows are keyed by bare ObjectIds with no foreign-key enforcement,
 * so an upsert for a deleted/typo'd product or a phantom branch would
 * happily create an orphan row: units booked somewhere no screen can reach,
 * inflating nothing visible yet corrupting every later total. Controllers
 * validate first and answer 404; this guard is the last line so no internal
 * path (product edit, transfer, order compensation) can write phantom
 * stock either. Two indexed existence checks per write — negligible for
 * one shop, and only on writes.
 *
 * Returns the product (lean, sizeStocks included) so size guards below
 * do not need a second read.
 */
export async function assertProductAndBranchExist(productId, branchId) {
  if (!mongoose.isValidObjectId(productId)) {
    throw new Error(`Invalid product id: ${productId}`);
  }
  if (!mongoose.isValidObjectId(branchId)) {
    throw new Error(`Invalid branch id: ${branchId}`);
  }
  const [product, branch] = await Promise.all([
    Product.findById(toObjectId(productId)).select('sizeStocks lowStockThreshold').lean(),
    Branch.exists({ _id: toObjectId(branchId) }),
  ]);
  if (!product) throw new Error(`Product ${productId} not found — refusing to write orphan stock`);
  if (!branch) throw new Error(`Branch ${branchId} not found — refusing to book stock to a phantom branch`);
  return product;
}

/**
 * The size half of the orphan guard: a sized product's units live in
 * sized rows and an unsized product's in the '' row, never the other way
 * round. Without this, a caller that forgets `size` would silently book
 * ring stock into an unsized row no size-aware screen can sell from.
 * The allow* options exist only for the product-edit conversion paths,
 * which legitimately touch the old row shape mid-conversion.
 */
function assertSizeMatchesProduct(product, size, { allowUnsizedRow = false, allowSizedRow = false } = {}) {
  if (productIsSized(product) && size === '' && !allowUnsizedRow) {
    throw new Error('Size is required — this product is stocked per size');
  }
  if (!productIsSized(product) && size !== '' && !allowSizedRow) {
    throw new Error(`Size "${size}" was supplied but this product is not stocked per size`);
  }
}

/**
 * Guarantees the app has exactly one head office and returns it.
 *
 * Idempotent and self-healing, because three different things depend on it
 * being true: the POS falls back to it, product creation books stock into it,
 * and the branch list must never be empty. Safe to call on every request.
 */
export async function ensureHeadOffice() {
  const existing = await Branch.findOne({ type: 'head_office' });
  if (existing) {
    // isDefault is legacy state; keep it pointing at the head office so any
    // client still keying off it agrees with the new `type`.
    if (!existing.isDefault) {
      await Branch.updateMany({}, { isDefault: false });
      return Branch.findOneAndUpdate(
        { _id: existing._id },
        { $set: { isDefault: true } },
        { new: true }
      );
    }
    return existing;
  }

  // Installations that predate the head office already have a branch they
  // marked as default. Promote that one rather than creating a second
  // location beside it, which would strand their existing stock.
  const existingDefault = await Branch.findOne({ isDefault: true }).sort({ createdAt: 1 });
  if (existingDefault) {
    return Branch.findOneAndUpdate(
      { _id: existingDefault._id },
      { $set: { type: 'head_office', isDefault: true } },
      { new: true }
    );
  }

  try {
    return await Branch.create({
      name: 'Head Office',
      status: 'active',
      type: 'head_office',
      isDefault: true,
    });
  } catch (error) {
    // A partial unique index on `type: 'head_office'` means two concurrent
    // callers racing here can both lose: the winner's document is correct, so
    // just read it back rather than surfacing a duplicate-key error.
    if (error?.code === 11000) {
      const raced = await Branch.findOne({ type: 'head_office' });
      if (raced) return raced;
    }
    throw error;
  }
}

export async function getHeadOfficeId() {
  return (await ensureHeadOffice())._id;
}

/**
 * Quantity held at one location. Absent row means zero, not missing data.
 *
 * With a size (including '' for unsized) this reads that one row; without
 * one it totals every size row at the location, which is what branch-level
 * callers that do not care about sizes have always meant.
 */
export async function getLocationStock(productId, branchId, sizeOrOptions) {
  const size = sizeOrOptions && typeof sizeOrOptions === 'object'
    ? sizeOrOptions.size
    : sizeOrOptions;
  if (size === undefined || size === null) {
    const [row] = await Stock.aggregate([
      { $match: { productId: toObjectId(productId), branchId: toObjectId(branchId) } },
      { $group: { _id: null, total: { $sum: '$quantity' } } },
    ]);
    return row?.total ?? 0;
  }
  const row = await Stock.findOne({
    productId: toObjectId(productId),
    branchId: toObjectId(branchId),
    size: normalizeStockSize(size),
  })
    .select('quantity')
    .lean();
  return row?.quantity ?? 0;
}

/** Every location/size row holding this product, populated with branch name and type. */
export async function getProductStockLevels(productId) {
  const levels = await Stock.find({ productId: toObjectId(productId) })
    .populate('branchId', 'name type status')
    .lean();
  // Head office first, then branches by name, sizes in size order. Done
  // in JS because the branch fields only exist after populate.
  return levels.sort((a, b) => {
    const aHq = a.branchId?.type === 'head_office' ? 0 : 1;
    const bHq = b.branchId?.type === 'head_office' ? 0 : 1;
    if (aHq !== bHq) return aHq - bHq;
    const byBranch = String(a.branchId?.name || '').localeCompare(String(b.branchId?.name || ''));
    if (byBranch !== 0) return byBranch;
    return compareSizes(a.size, b.size);
  });
}

/**
 * Builds the Product.sizeStocks cache from sized rows: company-wide
 * quantity per size, in the product's existing size order where known
 * (so S/M/L/XL keeps its authored order), new sizes appended in size
 * order. Zero-quantity sizes with a row stay listed — the size is still
 * stocked, it is just out of stock.
 */
function sizeStocksCacheFromRows(rows, existingSizeStocks) {
  const bySize = new Map();
  for (const row of rows) {
    const size = normalizeStockSize(row.size);
    if (size === '') continue;
    bySize.set(size, (bySize.get(size) || 0) + (row.quantity || 0));
  }
  const ordered = [];
  for (const entry of existingSizeStocks || []) {
    const size = normalizeStockSize(entry?.size);
    if (size && bySize.has(size) && !ordered.includes(size)) ordered.push(size);
  }
  for (const size of [...bySize.keys()].sort(compareSizes)) {
    if (!ordered.includes(size)) ordered.push(size);
  }
  return ordered.map((size) => ({ size, quantity: bySize.get(size) }));
}

/**
 * Reconciles the denormalised caches on Product from the Stock rows (the
 * source of truth): `stock` becomes the sum of every row, and
 * `sizeStocks` the per-size company-wide sums. Every stock write in this
 * service calls this, so the caches can only drift via writes that bypass
 * the service — which the boot backfill then repairs.
 *
 * Two deliberate exceptions, both protecting a sized product whose rows
 * have not been migrated yet (see backfillHeadOfficeStock):
 *  - no rows at all: leave the product untouched rather than zeroing a
 *    total whose rows are simply missing;
 *  - rows exist but none are sized while the cache says sized: update
 *    the total, keep the cache. Wiping it would reclassify the product
 *    as unsized and destroy the only record of its size breakdown.
 */
export async function reconcileProductTotals(productId) {
  const [product, rows] = await Promise.all([
    Product.findById(toObjectId(productId)).select('stock sizeStocks').lean(),
    Stock.find({ productId: toObjectId(productId) }).select('size quantity').lean(),
  ]);
  if (!product) return { stock: 0, total: 0, sizeStocks: [] };
  if (rows.length === 0) {
    return {
      stock: product.stock ?? 0,
      total: product.stock ?? 0,
      sizeStocks: product.sizeStocks ?? [],
    };
  }

  const total = rows.reduce((sum, row) => sum + (row.quantity || 0), 0);
  const hasSizedRows = rows.some((row) => normalizeStockSize(row.size) !== '');
  const sizeStocks = hasSizedRows
    ? sizeStocksCacheFromRows(rows, product.sizeStocks)
    : productIsSized(product)
      ? product.sizeStocks
      : [];

  await Product.updateOne(
    { _id: toObjectId(productId) },
    { $set: { stock: total, sizeStocks } }
  );
  return { stock: total, total, sizeStocks };
}

/**
 * Recomputes Product.stock as the total held across all locations (and
 * the sizeStocks cache with it). Returns the total, as it always has.
 */
export async function syncProductStockTotal(productId) {
  return (await reconcileProductTotals(productId)).total;
}

/** Back-compat alias: reconcile and return the company-wide total. */
export async function reconcileProductStock(productId) {
  return syncProductStockTotal(productId);
}

/** Sets the absolute quantity held at one location (one size row). */
export async function setLocationStock(productId, branchId, quantity, options = {}) {
  // Units are whole things. Callers validate user input and answer 400; this
  // guard is the last line so no internal path can write a fractional or
  // negative shelf quantity either.
  if (!Number.isInteger(Number(quantity)) || Number(quantity) < 0) {
    throw new Error(`Stock quantity must be a non-negative integer, got ${quantity}`);
  }
  const safeQuantity = Number(quantity);
  const size = normalizeStockSize(options.size);

  const product = await assertProductAndBranchExist(productId, branchId);
  assertSizeMatchesProduct(product, size, options);

  const set = { quantity: safeQuantity };
  const setOnInsert = {};

  // An explicit target is a decision applied now; otherwise a fresh row
  // inherits the product's default threshold ($setOnInsert means an existing
  // row's target is never touched — minQuantity is a decision, not a side
  // effect of setting stock). Both operators must not name the same path.
  // Sized rows default to 0, not the product threshold: the threshold is a
  // product/branch-level figure, and copying it onto every size row would
  // multiply the branch target by the number of sizes. Product creation
  // puts the threshold on the first size row explicitly.
  if (options.minQuantity !== undefined) {
    set.minQuantity = Math.max(0, Number(options.minQuantity) || 0);
  } else {
    setOnInsert.minQuantity = size === '' ? (product.lowStockThreshold ?? 0) : 0;
  }

  await Stock.findOneAndUpdate(
    { productId: toObjectId(productId), branchId: toObjectId(branchId), size },
    { $set: set, $setOnInsert: setOnInsert },
    { upsert: true, new: true }
  );

  return syncProductStockTotal(productId);
}

/**
 * Applies a signed delta at one location (one size row).
 *
 * Decrements use a conditional update whose `quantity: { $gte: n }` guard is
 * re-evaluated by MongoDB as part of the write. A read-then-write would let
 * two concurrent sales each see enough stock and both succeed; this cannot.
 */
export async function adjustLocationStock(productId, branchId, delta, options = {}) {
  if (!Number.isInteger(Number(delta))) {
    throw new Error(`Stock adjustment must be a whole number of units, got ${delta}`);
  }
  const change = Number(delta);
  const size = normalizeStockSize(options.size);
  if (change === 0) return getLocationStock(productId, branchId, size);

  const product = await assertProductAndBranchExist(productId, branchId);
  assertSizeMatchesProduct(product, size, options);
  const { allowNegative = false } = options;

  const filter = { productId: toObjectId(productId), branchId: toObjectId(branchId), size };
  const existing = await Stock.findOne(filter).select('quantity').lean();

  if (!existing) {
    if (change < 0 && !allowNegative) {
      throw new InsufficientStockError(productId, branchId, Math.abs(change), 0, size);
    }
    // The whole row is new (first time a transfer touches this shelf here), so
    // it also inherits the product's default minimum target (unsized rows
    // only — see setLocationStock for why sized rows start at 0).
    try {
      await Stock.create({
        ...filter,
        quantity: Math.max(0, change),
        minQuantity: size === '' ? (product.lowStockThreshold ?? 0) : 0,
      });
    } catch (error) {
      // A concurrent write created the row first (unique product+branch+size
      // index). Fall through to an atomic increment on that row instead of
      // failing a legitimate stock movement.
      if (error?.code !== 11000) throw error;
      const updated = await Stock.findOneAndUpdate(
        filter,
        { $inc: { quantity: Math.max(0, change) } },
        { new: true }
      );
      await syncProductStockTotal(productId);
      return updated.quantity;
    }
    await syncProductStockTotal(productId);
    return Math.max(0, change);
  }

  if (change < 0 && !allowNegative) {
    const updated = await Stock.findOneAndUpdate(
      { ...filter, quantity: { $gte: Math.abs(change) } },
      { $inc: { quantity: change } },
      { new: true }
    );
    if (!updated) {
      // The guard rejected the write, so somebody else moved the stock first.
      const current = await getLocationStock(productId, branchId, size);
      throw new InsufficientStockError(productId, branchId, Math.abs(change), current, size);
    }
    await syncProductStockTotal(productId);
    return updated.quantity;
  }

  // Additive path. No validator here: mongoose runs `min` against the update
  // document rather than the post-$inc value, so it would check the wrong
  // number. The allowNegative branch is clamped explicitly instead.
  const updated = await Stock.findOneAndUpdate(
    filter,
    { $inc: { quantity: change } },
    { new: true }
  );

  if (updated.quantity < 0) {
    await Stock.updateOne({ _id: updated._id }, { $set: { quantity: 0 } });
    await syncProductStockTotal(productId);
    return 0;
  }

  await syncProductStockTotal(productId);
  return updated.quantity;
}

/**
 * Moves quantity of a product (one size) between two locations.
 *
 * NOT atomic. The single-node MongoMemoryServer used by the in-memory dev
 * fallback has no replica set, so `startTransaction()` throws and there is no
 * way to get a real multi-document guarantee without dropping that fallback.
 * Instead the second write is wrapped in compensation: if the destination
 * increment fails, the source is credited back.
 *
 * A process crash between the two writes still leaks stock. Closing that needs
 * a replica set (Atlas has one), at which point this can be replaced with a
 * real transaction.
 */
export async function transferStock({ productId, fromBranchId, toBranchId, quantity, size = '' }) {
  // No Math.abs: a negative quantity is a caller bug to surface, not a
  // direction to silently flip.
  const amount = Number(quantity);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('Transfer quantity must be a positive integer');
  }
  const normalizedSize = normalizeStockSize(size);

  await adjustLocationStock(productId, fromBranchId, -amount, { size: normalizedSize });

  try {
    await adjustLocationStock(productId, toBranchId, amount, { size: normalizedSize });
  } catch (error) {
    // Put the units back where they came from before surfacing the failure.
    await adjustLocationStock(productId, fromBranchId, amount, { size: normalizedSize });
    throw error;
  }
}

/**
 * Drops the pre-size unique index on { productId, branchId } if it still
 * exists. Mongoose creates declared indexes but never drops undeclared
 * ones, and the old index would forbid the second size row at a branch —
 * silently breaking every sized product. Failure is logged, not fatal:
 * the conversion below will fail loudly if the index really is in the way.
 */
async function dropLegacyStockIndex() {
  try {
    const indexes = await Stock.collection.indexes();
    for (const index of indexes) {
      const keys = Object.keys(index.key || {});
      if (index.unique && keys.length === 2 && keys[0] === 'productId' && keys[1] === 'branchId') {
        await Stock.collection.dropIndex(index.name);
        console.log(`Dropped legacy stock index ${index.name} (superseded by product/branch/size)`);
      }
    }
  } catch (error) {
    // NamespaceNotFound (fresh database, no collection yet) is fine.
    if (error?.code !== 26) {
      console.error(`❌ Could not check/drop legacy stock index: ${error.message}`);
    }
  }
}

/**
 * Boot-time stock migration + reconciliation. Runs on every boot and is
 * idempotent; each step only touches what is genuinely out of shape:
 *
 *  1. Drop the legacy { productId, branchId } unique index and stamp
 *     size: '' on rows written before per-size stock existed.
 *  2. Sized products (sizeStocks non-empty) that still hold only an
 *     unsized head-office row — the shape the old product form created —
 *     are converted to per-size HQ rows, but ONLY when the unsized HQ
 *     quantity exactly equals the sizeStocks sum and no other branch
 *     holds units. The conversion is movement-logged as correction lines
 *     (unsized out, each size in, net zero) so the ledger explains the
 *     reshuffle. Any mismatch is logged loudly and left untouched for a
 *     human to sort out — guessing a size split would corrupt stock.
 *  3. Unsized products with no HQ row are seeded as before: the legacy
 *     Product.stock figure is trusted as opening HQ stock only when the
 *     product has NO rows anywhere (otherwise rows are the truth and HQ
 *     starts at zero, avoiding double-counting).
 *  4. Every product with rows has its Product.stock / sizeStocks caches
 *     reconciled from the rows, repairing drift.
 *
 * Returns how many products gained seeded/converted HQ rows.
 */
export async function backfillHeadOfficeStock() {
  await dropLegacyStockIndex();
  await Stock.updateMany(
    { $or: [{ size: { $exists: false } }, { size: null }] },
    { $set: { size: '' } }
  );

  const headOffice = await ensureHeadOffice();
  const products = await Product.find(
    {},
    { _id: 1, name: 1, stock: 1, sizeStocks: 1, lowStockThreshold: 1 }
  ).lean();
  if (products.length === 0) return 0;

  const allRows = await Stock.find({}).lean();
  const rowsByProduct = new Map();
  for (const row of allRows) {
    const key = String(row.productId);
    if (!rowsByProduct.has(key)) rowsByProduct.set(key, []);
    rowsByProduct.get(key).push(row);
  }

  let seeded = 0;
  const legacyLogEntries = [];
  const legacyInsertedIds = [];

  for (const product of products) {
    const rows = rowsByProduct.get(String(product._id)) || [];
    const sizedRows = rows.filter((row) => normalizeStockSize(row.size) !== '');
    const unsizedRows = rows.filter((row) => normalizeStockSize(row.size) === '');

    if (productIsSized(product)) {
      if (sizedRows.length > 0) {
        // Already per-size. A leftover empty unsized row is dead weight;
        // an unsized row WITH units beside sized rows is a mismatch a
        // human must resolve — never silently merge the two shapes.
        const stray = unsizedRows.filter((row) => (row.quantity || 0) > 0);
        if (stray.length > 0) {
          console.error(
            `❌ Sized product "${product.name}" (${product._id}) holds unsized stock ` +
            `(${stray.map((row) => `${row.quantity} @ branch ${row.branchId}`).join(', ')}) ` +
            `alongside per-size rows. Left untouched — adjust it into sizes manually.`
          );
        } else if (unsizedRows.length > 0) {
          await Stock.deleteMany({ _id: { $in: unsizedRows.map((row) => row._id) } });
        }
        continue;
      }

      // Sized on paper, unsized rows only: the pre-size-aware shape.
      const sizeTotal = product.sizeStocks.reduce(
        (sum, entry) => sum + (Number(entry.quantity) || 0), 0
      );
      const hqUnsized = unsizedRows.find(
        (row) => String(row.branchId) === String(headOffice._id)
      );
      const branchUnits = unsizedRows
        .filter((row) => String(row.branchId) !== String(headOffice._id))
        .reduce((sum, row) => sum + (row.quantity || 0), 0);
      // No rows anywhere: the legacy total is the opening HQ figure, as
      // with unsized seeding below.
      const hqQuantity = hqUnsized
        ? (hqUnsized.quantity || 0)
        : rows.length === 0
          ? (product.stock || 0)
          : 0;

      if (branchUnits > 0 || hqQuantity !== sizeTotal) {
        console.error(
          `❌ Sized product "${product.name}" (${product._id}) cannot be migrated to ` +
          `per-size stock: head office holds ${hqQuantity} unsized, branches hold ` +
          `${branchUnits} unsized, size breakdown sums to ${sizeTotal}. Left untouched — ` +
          `adjust/transfer stock so head office unsized equals the size total, then restart.`
        );
        continue;
      }

      // Safe conversion: replace the unsized HQ row with per-size rows.
      const createdIds = [];
      try {
        for (const [index, entry] of product.sizeStocks.entries()) {
          const row = await Stock.create({
            productId: product._id,
            branchId: headOffice._id,
            size: normalizeStockSize(entry.size),
            quantity: Number(entry.quantity) || 0,
            // The old row's shelf target rides on the first size row so
            // the branch target total is preserved, not multiplied.
            minQuantity: index === 0
              ? (hqUnsized?.minQuantity ?? product.lowStockThreshold ?? 0)
              : 0,
          });
          createdIds.push(row._id);
        }
        if (hqUnsized) await Stock.deleteOne({ _id: hqUnsized._id });

        const entries = [];
        if (hqUnsized && hqQuantity > 0) {
          entries.push({
            productId: product._id,
            branchId: headOffice._id,
            size: '',
            type: 'correction',
            quantity: -hqQuantity,
            source: 'adjust',
            sourceId: product._id,
            ref: 'Size stock migration',
            note: 'Unsized head-office stock converted to per-size rows',
          });
        }
        for (const entry of product.sizeStocks) {
          const quantity = Number(entry.quantity) || 0;
          if (quantity === 0) continue;
          entries.push({
            productId: product._id,
            branchId: headOffice._id,
            size: normalizeStockSize(entry.size),
            // With an unsized row to convert from this is a reshuffle
            // (correction, net zero with the line above); seeded from
            // the legacy total it is opening stock arriving (receive).
            type: hqUnsized ? 'correction' : 'receive',
            quantity,
            source: 'adjust',
            sourceId: product._id,
            ref: 'Size stock migration',
            note: hqUnsized
              ? 'Unsized head-office stock converted to per-size rows'
              : 'Opening stock backfilled at head office (per size)',
          });
        }
        await recordMovements(entries);
      } catch (error) {
        // Roll this product back to its pre-conversion shape and fail
        // the boot loudly: half-migrated stock is worse than a retry.
        await Stock.deleteMany({ _id: { $in: createdIds } });
        if (hqUnsized) {
          await Stock.updateOne(
            { _id: hqUnsized._id },
            {
              $setOnInsert: {
                productId: product._id,
                branchId: headOffice._id,
                size: '',
                quantity: hqUnsized.quantity || 0,
                minQuantity: hqUnsized.minQuantity ?? 0,
              },
            },
            { upsert: true }
          );
        }
        throw new Error(
          `Size stock migration rolled back for product ${product._id}: ${error.message}`
        );
      }
      seeded += 1;
      continue;
    }

    // Unsized product. Sized rows without a size breakdown mean the rows
    // are ahead of the cache (reconciliation below rebuilds it); seeding
    // an unsized HQ row beside them would mix the two shapes.
    if (sizedRows.length > 0) continue;
    const hasHeadOfficeRow = unsizedRows.some(
      (row) => String(row.branchId) === String(headOffice._id)
    );
    if (hasHeadOfficeRow) continue;

    const quantity = rows.length === 0 ? (product.stock || 0) : 0;
    const row = await Stock.create({
      productId: product._id,
      branchId: headOffice._id,
      size: '',
      quantity,
      minQuantity: product.lowStockThreshold || 0,
    });
    legacyInsertedIds.push(row._id);
    seeded += 1;
    if (quantity > 0) {
      legacyLogEntries.push({
        productId: product._id,
        branchId: headOffice._id,
        size: '',
        type: 'receive',
        quantity,
        source: 'adjust',
        sourceId: product._id,
        ref: 'Head office backfill',
        note: 'Opening stock backfilled at head office',
      });
    }
  }

  // Backfilled units are a stock write like any other, so they enter the
  // Movement Log. If the log write fails, remove the rows just inserted and
  // fail the boot: unlogged stock that the next restart would treat as
  // pre-existing (and never log) is worse than a loud, retryable failure.
  if (legacyLogEntries.length > 0) {
    try {
      await recordMovements(legacyLogEntries);
    } catch (error) {
      await Stock.deleteMany({ _id: { $in: legacyInsertedIds } });
      throw new Error(
        `Head office stock backfill rolled back: movement log write failed (${error.message})`
      );
    }
  }

  // Reconcile the denormalised caches for every product from its rows.
  // One pass over the rows, then only write the products that drifted.
  const freshRows = await Stock.find({}).select('productId size quantity').lean();
  const freshByProduct = new Map();
  for (const row of freshRows) {
    const key = String(row.productId);
    if (!freshByProduct.has(key)) freshByProduct.set(key, []);
    freshByProduct.get(key).push(row);
  }

  const drifted = [];
  for (const product of products) {
    const rows = freshByProduct.get(String(product._id)) || [];
    if (rows.length === 0) continue; // mismatch left untouched above
    const total = rows.reduce((sum, row) => sum + (row.quantity || 0), 0);
    const hasSizedRows = rows.some((row) => normalizeStockSize(row.size) !== '');
    const sizeStocks = hasSizedRows
      ? sizeStocksCacheFromRows(rows, product.sizeStocks)
      : productIsSized(product)
        ? product.sizeStocks
        : [];
    const existingCache = (product.sizeStocks || []).map((entry) => ({
      size: normalizeStockSize(entry.size),
      quantity: Number(entry.quantity) || 0,
    }));
    if ((product.stock || 0) !== total || JSON.stringify(existingCache) !== JSON.stringify(sizeStocks)) {
      drifted.push({ product, total, sizeStocks });
    }
  }
  if (drifted.length > 0) {
    await Product.bulkWrite(
      drifted.map(({ product, total, sizeStocks }) => ({
        updateOne: {
          filter: { _id: product._id },
          update: { $set: { stock: total, sizeStocks } },
        },
      })),
      { ordered: false }
    );
    console.log(
      `Reconciled Product.stock/sizeStocks from per-branch rows for ${drifted.length} product(s)`
    );
  }

  return seeded;
}

/**
 * Gives every per-location row a minimum target when it has none.
 *
 * Rows created before this feature have no `minQuantity`, and without this the
 * Inventory screen would read 0 and flag every shelf Critical. Unsized rows
 * get their product's threshold — the same default a brand-new row now
 * inherits. Sized rows get 0: the threshold is a branch-level figure and
 * copying it per size would multiply the target. Idempotent, every boot.
 */
export async function backfillBranchTargets() {
  const rows = await Stock.find({ minQuantity: { $exists: false } }, { productId: 1, size: 1 }).lean();
  if (rows.length === 0) return 0;

  const products = await Product.find(
    { _id: { $in: [...new Set(rows.map((row) => row.productId))] } },
    { _id: 1, lowStockThreshold: 1, sizeStocks: 1 }
  ).lean();
  const byProduct = new Map(products.map((product) => [String(product._id), product]));

  const result = await Stock.bulkWrite(
    rows.map((row) => {
      const product = byProduct.get(String(row.productId));
      const sized = productIsSized(product) || normalizeStockSize(row.size) !== '';
      return {
        updateOne: {
          filter: { _id: row._id },
          update: { $set: { minQuantity: sized ? 0 : (product?.lowStockThreshold || 0) } },
        },
      };
    }),
    { ordered: false }
  );

  return result.modifiedCount ?? 0;
}

/**
 * Files every staff member who has no location at the head office.
 *
 * The upgrade path for installs that predate branch assignment: those staff
 * records have no `branchId`, and without this they would match no POS at all
 * once the cashier list is filtered by location. Idempotent — it only touches
 * records where the field is genuinely missing, so it is safe on every boot.
 */
export async function backfillStaffBranch() {
  const headOffice = await ensureHeadOffice();

  const result = await Staff.updateMany(
    { $or: [{ branchId: { $exists: false } }, { branchId: null }] },
    { $set: { branchId: headOffice._id } }
  );

  return result.modifiedCount ?? 0;
}
