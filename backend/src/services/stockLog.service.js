import mongoose from 'mongoose';
import { StockLog } from '../models/stockLog.model.js';
import { StockTransfer } from '../models/stockTransfer.model.js';
import { Product } from '../models/product.model.js';
import { Staff } from '../models/staff.model.js';

function toObjectId(value) {
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value));
}

/**
 * Writes movement entries with their human-readable names resolved in one
 * pass, so callers only ever think in ids.
 *
 * Each entry describes ONE location's ledger: a transfer contributes two
 * entries (out at the source, in at the destination), a sale one, and so on.
 * `quantity` is signed — positive units entered `branchId`, negative left it.
 *
 * @param {Array<{
 *   productId: string, branchId: string, type: 'sale'|'receive'|'damage'|'correction'|'transfer',
 *   quantity: number, source: 'transfer'|'order'|'adjust'|'create', sourceId: string,
 *   size?: string, fromBranchId?: string, toBranchId?: string, ref?: string, note?: string, staffId?: string
 * }>} entries
 * `size` names which size moved (''/omitted = unsized). It is part of a
 * movement's identity: one order selling size 7 and size 8 is two ledger
 * rows, never one summed row that loses which shelf each unit left.
 */
/**
 * Collapses entries that describe the same movement (same source document,
 * product, location and type) into one summed entry. An order listing a
 * product twice is one shelf movement of the total, and one ledger row keeps
 * the Movement Log — and the retry check in recordMovementsReliably, which
 * counts rows per source document — unambiguous.
 */
function aggregateEntries(entries) {
  const byKey = new Map();
  for (const entry of entries) {
    const key = [
      entry.source, entry.sourceId, entry.productId, entry.branchId, entry.type,
      String(entry.size ?? '').trim(),
    ].join('|');
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity += entry.quantity;
    } else {
      byKey.set(key, { ...entry });
    }
  }
  return [...byKey.values()].filter((entry) => entry.quantity !== 0);
}

export async function recordMovements(entries) {
  const scoped = aggregateEntries(
    entries.filter((entry) => entry?.productId && entry?.branchId && entry.quantity !== 0)
  );
  if (scoped.length === 0) return 0;

  const [products, staffByRole] = await Promise.all([
    Product.find(
      { _id: { $in: [...new Set(scoped.map((entry) => entry.productId))] } },
      { _id: 1, name: 1 }
    ).lean(),
    // staffId is almost always the authenticated user (req.user.userId). Bulk
    // reading the names once beats N findById calls, and the callers do not
    // need to care how it is resolved.
    Staff.find(
      { _id: { $in: [...new Set(scoped.map((entry) => entry.staffId).filter(Boolean))] } },
      { _id: 1, name: 1 }
    ).lean(),
  ]);

  const productNames = new Map(products.map((product) => [String(product._id), product.name]));
  const staffNames = new Map(staffByRole.map((staff) => [String(staff._id), staff.name]));

  const result = await StockLog.insertMany(
    scoped.map((entry) => ({
      productId: toObjectId(entry.productId),
      productName: productNames.get(String(entry.productId)) || 'Unknown product',
      size: String(entry.size ?? '').trim(),
      type: entry.type,
      quantity: Math.round(Number(entry.quantity) || 0),
      branchId: toObjectId(entry.branchId),
      ...(entry.fromBranchId ? { fromBranchId: toObjectId(entry.fromBranchId) } : {}),
      ...(entry.toBranchId ? { toBranchId: toObjectId(entry.toBranchId) } : {}),
      source: entry.source,
      sourceId: toObjectId(entry.sourceId),
      ref: entry.ref,
      staffId: entry.staffId ? toObjectId(entry.staffId) : undefined,
      staffName: entry.staffId ? staffNames.get(String(entry.staffId)) : undefined,
      note: entry.note,
    }))
  );

  return result.length;
}

/**
 * recordMovements with one verified retry, for paths where the stock has
 * already moved and the ledger row is the only evidence of why.
 *
 * A failed insert is ambiguous: the write may have landed before the error
 * surfaced, so blindly retrying could double-log the movement. Instead, on
 * failure this counts the rows already stored for the source document:
 * all present means the first attempt landed; none present means a retry is
 * safe; some present is a partial write that must be reconciled by hand, so
 * it throws rather than guessing. Callers decide how to surface a throw —
 * the sale itself is never silently un-logged.
 *
 * All entries must share one source/sourceId/type, and that triple must
 * identify a single originating movement (one order's sale rows, the same
 * order's restock rows, one transfer) — the row count is only meaningful
 * then. Do not use this for `adjust`/`create` entries, whose sourceId is a
 * product that accumulates entries over its lifetime.
 */
export async function recordMovementsReliably(entries) {
  const scoped = aggregateEntries(
    entries.filter((entry) => entry?.productId && entry?.branchId && entry.quantity !== 0)
  );
  if (scoped.length === 0) return 0;

  try {
    return await recordMovements(scoped);
  } catch (firstError) {
    const { source, sourceId, type } = scoped[0];
    const alreadyLogged = await StockLog.countDocuments({
      source,
      sourceId: toObjectId(sourceId),
      type,
    });

    if (alreadyLogged >= scoped.length) return alreadyLogged;
    if (alreadyLogged > 0) {
      throw new Error(
        `Stock movement log partially written for ${source} ${sourceId}: ` +
        `${alreadyLogged} of ${scoped.length} entries stored (${firstError.message})`
      );
    }
    // Nothing landed, so one retry cannot duplicate anything.
    return recordMovements(scoped);
  }
}

function movementsFilter({ productId, branchId, type, size, startDate, endDate } = {}) {
  const filter = {};

  if (productId) filter.productId = toObjectId(productId);
  if (branchId) filter.branchId = toObjectId(branchId);
  if (type && type !== 'all') filter.type = type;
  // Optional size filter. '' means unsized movements — which includes
  // entries written before the size field existed, hence the $or.
  if (size !== undefined && size !== null) {
    const wanted = String(size).trim();
    if (wanted === '') {
      filter.$or = [{ size: '' }, { size: { $exists: false } }, { size: null }];
    } else {
      filter.size = wanted;
    }
  }

  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }

  return filter;
}

/** The Movement Log: newest first, limited like the other list endpoints. */
export async function getMovements({ productId, branchId, type, size, startDate, endDate, limit } = {}) {
  return StockLog.find(movementsFilter({ productId, branchId, type, size, startDate, endDate }))
    .populate('branchId', 'name type')
    .populate('fromBranchId', 'name type')
    .populate('toBranchId', 'name type')
    .populate('staffId', 'name')
    .sort({ createdAt: -1 })
    .limit(Math.min(Number(limit) || 200, 500));
}

/**
 * Seeds the Movement Log from every transfer recorded before the log existed.
 *
 * Transfers are immutable and already in the backend, so backfilling them is
 * a matter of replaying the documents — the stock itself is what it is, this
 * only fills in "what happened when". It is idempotent and safe on every boot:
 * a transfer whose originating log entry already exists is skipped, so a crash
 * mid-backfill cannot double-log the transfers processed before it.
 */
export async function backfillTransferLogs() {
  // Only completed (or legacy status-less) transfers actually moved stock;
  // pending/failed/cancelled must never gain phantom log rows.
  const transfers = await StockTransfer.find({
    $or: [{ status: 'completed' }, { status: { $exists: false } }],
  }).select('_id fromBranchId toBranchId items staffId notes').lean();
  if (transfers.length === 0) return 0;

  const logged = await StockLog.find(
    { source: 'transfer', sourceId: { $in: transfers.map((transfer) => transfer._id) } },
    { _id: 0, sourceId: 1 }
  ).lean();
  const loggedIds = new Set(logged.map((entry) => String(entry.sourceId)));

  const entries = [];
  for (const transfer of transfers) {
    if (loggedIds.has(String(transfer._id))) continue;
    for (const item of transfer.items) {
      entries.push({
        productId: item.productId,
        size: String(item.size ?? '').trim(),
        branchId: transfer.fromBranchId,
        type: 'transfer',
        quantity: -item.quantity,
        source: 'transfer',
        sourceId: transfer._id,
        fromBranchId: transfer.fromBranchId,
        toBranchId: transfer.toBranchId,
        ref: transferRef(transfer._id),
        staffId: transfer.staffId,
        note: transfer.notes,
      });
      entries.push({
        productId: item.productId,
        size: String(item.size ?? '').trim(),
        branchId: transfer.toBranchId,
        type: 'transfer',
        quantity: item.quantity,
        source: 'transfer',
        sourceId: transfer._id,
        fromBranchId: transfer.fromBranchId,
        toBranchId: transfer.toBranchId,
        ref: transferRef(transfer._id),
        staffId: transfer.staffId,
        note: transfer.notes,
      });
    }
  }

  // The transfer records guarantee productName: backfilled entries resolve it
  // through the shared lookup, so nothing has to change per-caller.
  return recordMovements(entries);
}

/** A short, copyable handle for a transfer, shared by its log entries. */
export function transferRef(transferId) {
  return `TRF-${String(transferId).slice(0, 8).toUpperCase()}`;
}