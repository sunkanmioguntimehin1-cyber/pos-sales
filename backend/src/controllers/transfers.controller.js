import mongoose from 'mongoose';
import { StockTransfer } from '../models/stockTransfer.model.js';
import { StockLog } from '../models/stockLog.model.js';
import { Product } from '../models/product.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePositiveInteger } from '../utils/quantity.js';
import {
  transferStock, getLocationStock, InsufficientStockError,
} from '../services/stock.service.js';
import { recordMovementsReliably, transferRef } from '../services/stockLog.service.js';

const TRANSFER_STATUSES = ['pending', 'completed', 'cancelled', 'failed'];
const MAX_TRANSFER_LINES = 100;
const MAX_NOTES_LENGTH = 500;

/**
 * Canonical form of a client-supplied id, or null when it is not one.
 *
 * ObjectId hex is case-insensitive, so "ABC…" and "abc…" name the same
 * branch/product. Comparing the raw strings let a same-branch transfer
 * through under two casings (stock decremented then re-incremented on the
 * same shelf, logged as a movement that never happened) and let duplicate
 * product lines dodge the merge in normalizeItems. Every id is therefore
 * validated and lowercased before it is compared, stored or queried, and a
 * malformed id is a clean 400 here instead of a Mongoose CastError later.
 */
function canonicalId(value) {
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) return null;
  return value.toLowerCase();
}

/** Normalises a payload size: '' = unsized; null = malformed type/value. */
function normalizeSizeInput(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const size = String(value).trim();
  return size.length <= 50 ? size : null;
}

/** Display label, e.g. "Ring (Size 7)"; unsized lines stay plain. */
const sizedLabel = (name, size) => (size ? `${name} (Size ${size})` : name);

/**
 * Collapses duplicate lines for the same product+size into one.
 *
 * A request listing the same product twice would otherwise be validated line
 * by line — each passing on its own — and then the second line would fail
 * after the first had already moved stock. Summing first makes the
 * availability check and the movement agree.
 */
function normalizeItems(items) {
  const merged = new Map();

  for (const item of items) {
    // Two sizes of one product are distinct stock rows: merging across
    // sizes would check/move the wrong shelf quantity.
    const key = `${item.productId}|${item.size}`;
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      merged.set(key, { productId: item.productId, size: item.size, quantity: item.quantity });
    }
  }

  return [...merged.values()];
}

export async function getTransfers(req, res) {
  try {
    const { branchId, startDate, endDate, limit, status } = req.query;

    const filter = {};

    if (branchId && branchId !== 'all') {
      const canonicalBranchId = canonicalId(branchId);
      if (!canonicalBranchId) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      // A transfer touches a location in either direction.
      filter.$or = [{ fromBranchId: canonicalBranchId }, { toBranchId: canonicalBranchId }];
    }

    if (status && status !== 'all') {
      if (!TRANSFER_STATUSES.includes(status)) {
        res.status(400).json({ error: `status must be one of ${TRANSFER_STATUSES.join(', ')}` });
        return;
      }
      filter.status = status;
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        const start = new Date(startDate);
        if (Number.isNaN(start.getTime())) {
          res.status(400).json({ error: 'startDate must be a valid date' });
          return;
        }
        filter.createdAt.$gte = start;
      }
      if (endDate) {
        const end = new Date(endDate);
        if (Number.isNaN(end.getTime())) {
          res.status(400).json({ error: 'endDate must be a valid date' });
          return;
        }
        filter.createdAt.$lte = end;
      }
    }

    // Bounded page, newest first. A non-numeric, fractional or negative
    // limit used to flow straight into Mongoose; clamp to a sane page size
    // instead, and report the full match count so the UI can say when it is
    // only showing the latest transfers rather than silently truncating.
    const parsedLimit = Math.floor(Number(limit));
    const pageSize = Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 500)
      : 100;

    const [transfers, total] = await Promise.all([
      StockTransfer.find(filter)
        .populate('fromBranchId', 'name type')
        .populate('toBranchId', 'name type')
        .populate('staffId', 'name')
        .populate('items.productId', 'name sku')
        .sort({ createdAt: -1 })
        .limit(pageSize),
      StockTransfer.countDocuments(filter),
    ]);

    res.json({ transfers, total });
  } catch (error) {
    respondWithError(res, error, { context: 'Get transfers error', message: 'Failed to get transfers' });
  }
}

export async function getTransfer(req, res) {
  try {
    const transferId = canonicalId(req.params.transferId);
    if (!transferId) {
      res.status(400).json({ error: 'Invalid transfer id' });
      return;
    }

    const transfer = await StockTransfer.findById(transferId)
      .populate('fromBranchId', 'name type')
      .populate('toBranchId', 'name type')
      .populate('staffId', 'name')
      .populate('items.productId', 'name sku');

    if (!transfer) {
      res.status(404).json({ error: 'Transfer not found' });
      return;
    }

    res.json({ transfer });
  } catch (error) {
    respondWithError(res, error, { context: 'Get transfer error', message: 'Failed to get transfer' });
  }
}

/**
 * Whether a stored transfer is the same request as the one being retried
 * under its idempotency key. Same key + different payload is a client bug
 * (or a forged replay) and must not silently return the wrong transfer.
 */
function sameTransferPayload(transfer, { fromBranchId, toBranchId, lines }) {
  const storedId = (value) => String(value?._id ?? value).toLowerCase();
  if (storedId(transfer.fromBranchId) !== fromBranchId) return false;
  if (storedId(transfer.toBranchId) !== toBranchId) return false;
  const stored = new Map(
    transfer.items.map((item) => [`${storedId(item.productId)}|${item.size || ''}`, item.quantity])
  );
  if (stored.size !== lines.length) return false;
  return lines.every((line) => stored.get(`${line.productId}|${line.size}`) === line.quantity);
}

async function populateTransfer(transfer) {
  // Same shape as the list/detail reads — items.productId populated — so a
  // client never has to handle two forms of the same record.
  await transfer.populate([
    { path: 'fromBranchId', select: 'name type' },
    { path: 'toBranchId', select: 'name type' },
    { path: 'staffId', select: 'name' },
    { path: 'items.productId', select: 'name sku' },
  ]);
  return transfer;
}

export async function createTransfer(req, res) {
  try {
    // NOTE: `staffId` in the body is deliberately ignored. Attribution comes
    // from the authenticated token; a body-supplied staffId let any caller
    // forge who "handled" a transfer. The same applies to the movement log.
    const body = req.body ?? {};
    const { items } = body;
    const idempotencyKey = body.idempotencyKey || req.headers['idempotency-key'];
    // Canonicalised before any comparison or query (see canonicalId): the
    // same-branch check and the idempotency payload match must not be
    // defeatable by id casing, and a malformed id is a 400, not a 500.
    const fromBranchId = canonicalId(body.fromBranchId);
    const toBranchId = canonicalId(body.toBranchId);

    if (!fromBranchId || !toBranchId) {
      res.status(400).json({ error: 'Both a source and a destination branch are required' });
      return;
    }

    if (fromBranchId === toBranchId) {
      res.status(400).json({ error: 'Source and destination must be different' });
      return;
    }

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'A transfer needs at least one item' });
      return;
    }

    if (items.length > MAX_TRANSFER_LINES) {
      res.status(400).json({ error: `A transfer can move at most ${MAX_TRANSFER_LINES} product lines` });
      return;
    }

    // Notes are copied onto the transfer and every movement-log row, so
    // they must be a bounded string — an object/array here used to reach
    // Mongoose casting, and an unbounded note bloats the whole ledger.
    let notes;
    if (body.notes !== undefined && body.notes !== null && body.notes !== '') {
      if (typeof body.notes !== 'string' || body.notes.trim().length > MAX_NOTES_LENGTH) {
        res.status(400).json({ error: `Notes must be text of at most ${MAX_NOTES_LENGTH} characters` });
        return;
      }
      notes = body.notes.trim() || undefined;
    }

    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' ||
        idempotencyKey.trim().length < 8 ||
        idempotencyKey.trim().length > 128 ||
        !/^[A-Za-z0-9._-]+$/.test(idempotencyKey.trim()))
    ) {
      res.status(400).json({ error: 'idempotencyKey must be 8-128 characters (letters, digits, dot, underscore, hyphen)' });
      return;
    }
    const cleanKey = idempotencyKey?.trim() || undefined;

    // Quantities are coerced to whole units here, before normalizeItems sums
    // duplicate lines — otherwise string quantities would concatenate
    // ("2" + "3" = "23") instead of adding. Fractions are rejected.
    const coercedItems = [];
    for (const item of items) {
      const quantity = parsePositiveInteger(item?.quantity);
      const productId = canonicalId(item?.productId);
      const size = normalizeSizeInput(item?.size);
      if (!productId || quantity === null || size === null) {
        res.status(400).json({
          error: 'Each item needs a productId, a positive integer quantity and, for sized products, a size',
        });
        return;
      }
      coercedItems.push({ productId, size, quantity });
    }
    const lines = normalizeItems(coercedItems);

    // Idempotent replay: this exact submit was already recorded (double-tap,
    // network retry, response lost). Return the original transfer WITHOUT
    // moving stock again — even if it is still 'pending' from a crash,
    // because the stock may already have moved and moving it twice is the
    // failure this key exists to prevent.
    if (cleanKey) {
      const existing = await StockTransfer.findOne({ idempotencyKey: cleanKey });
      if (existing) {
        if (!sameTransferPayload(existing, { fromBranchId, toBranchId, lines })) {
          res.status(409).json({
            error: 'idempotencyKey was already used for a different transfer',
          });
          return;
        }
        res.status(200).json({ transfer: await populateTransfer(existing), idempotentReplay: true });
        return;
      }
    }

    const [fromBranch, toBranch] = await Promise.all([
      Branch.findById(fromBranchId).select('name type status').lean(),
      Branch.findById(toBranchId).select('name type status').lean(),
    ]);

    if (!fromBranch) {
      res.status(400).json({ error: `Source branch ${fromBranchId} not found` });
      return;
    }
    if (!toBranch) {
      res.status(400).json({ error: `Destination branch ${toBranchId} not found` });
      return;
    }
    if (fromBranch.status === 'inactive' || toBranch.status === 'inactive') {
      res.status(400).json({ error: 'Cannot transfer to or from an inactive branch' });
      return;
    }

    // VALIDATION PASS — no movements, so a rejected transfer leaves both
    // locations untouched. Availability is checked against the source
    // location, not the business-wide total. An inactive (discontinued)
    // product may still be transferred: deactivating stops it being sold,
    // it must not strand its remaining units on a branch shelf with no way
    // to send them back to head office.
    const productNames = new Map();
    for (const line of lines) {
      const product = await Product.findById(line.productId).select('name sizeStocks').lean();
      if (!product) {
        res.status(400).json({ error: `Product ${line.productId} not found` });
        return;
      }
      productNames.set(String(line.productId), product.name);

      // Sized product (sizeStocks non-empty): a size from its list is
      // required, and availability is that size's row at the source.
      // Unsized product: a size is a client bug — reject it rather than
      // moving units onto a phantom sized row at the destination.
      const sizes = (product.sizeStocks || []).map((entry) => String(entry.size));
      if (sizes.length > 0 && !sizes.includes(line.size)) {
        res.status(400).json({
          error: line.size
            ? `${product.name} has no size "${line.size}" — choose one of: ${sizes.join(', ')}`
            : `${product.name} is stocked by size — choose a size (${sizes.join(', ')})`,
        });
        return;
      }
      if (sizes.length === 0 && line.size) {
        res.status(400).json({
          error: `${product.name} is not stocked by size — remove the size "${line.size}"`,
        });
        return;
      }

      const available = await getLocationStock(line.productId, fromBranchId, line.size);
      if (available < line.quantity) {
        res.status(400).json({
          error: `Insufficient stock for ${sizedLabel(product.name, line.size)} at ${fromBranch.name}: ${available} available, ${line.quantity} requested`,
        });
        return;
      }
    }

    // RECORD FIRST — the transfer exists (as 'pending', never claiming
    // success) before any stock moves. A crash after this point leaves a
    // visible pending record to reconcile, and a retry with the same
    // idempotency key returns it instead of moving stock a second time.
    // The unique sparse index on idempotencyKey is the real guard: two
    // concurrent submits with one key race here, and the loser gets the
    // winner's transfer back.
    let transfer;
    try {
      transfer = await StockTransfer.create({
        fromBranchId,
        toBranchId,
        items: lines.map((line) => ({
          productId: line.productId,
          // Server-resolved name snapshot — a client-supplied productName
          // is never trusted for the historical record.
          productName: productNames.get(line.productId) || 'Unknown product',
          size: line.size,
          quantity: line.quantity,
        })),
        status: 'pending',
        staffId: req.user?.userId,
        notes,
        ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
      });
    } catch (error) {
      if (error?.code === 11000 && cleanKey) {
        const winner = await StockTransfer.findOne({ idempotencyKey: cleanKey });
        if (winner) {
          if (!sameTransferPayload(winner, { fromBranchId, toBranchId, lines })) {
            res.status(409).json({
              error: 'idempotencyKey was already used for a different transfer',
            });
            return;
          }
          res.status(200).json({ transfer: await populateTransfer(winner), idempotentReplay: true });
          return;
        }
      }
      throw error;
    }

    // MOVE + LOG PASS — each line is independently compensated, and if any
    // line (or the movement log) fails, the ones already moved are reversed
    // and the pending record is removed, so a failed transfer leaves stock
    // untouched, no orphan record claiming success, and the same
    // idempotency key free for a genuine retry. This is not a database
    // transaction (see transferStock for why), so a crash mid-transfer can
    // still leave stock split across two places — but the pending record
    // above is the evidence needed to reconcile it.
    const moved = [];
    try {
      for (const line of lines) {
        await transferStock({
          productId: line.productId,
          fromBranchId,
          toBranchId,
          quantity: line.quantity,
          size: line.size,
        });
        moved.push(line);
      }

      // A transfer touches two shelves, so the log gets one row per direction —
      // both share the transfer ref so the UI can pair "HQ → Accra Mall" queries.
      const ref = transferRef(transfer._id);
      await recordMovementsReliably(
        lines.flatMap((line) => [
          {
            productId: line.productId,
            branchId: fromBranchId,
            size: line.size,
            type: 'transfer',
            quantity: -line.quantity,
            source: 'transfer',
            sourceId: transfer._id,
            fromBranchId,
            toBranchId,
            ref,
            note: notes,
            staffId: transfer.staffId,
          },
          {
            productId: line.productId,
            branchId: toBranchId,
            size: line.size,
            type: 'transfer',
            quantity: line.quantity,
            source: 'transfer',
            sourceId: transfer._id,
            fromBranchId,
            toBranchId,
            ref,
            note: notes,
            staffId: transfer.staffId,
          },
        ])
      );
    } catch (error) {
      let rollbackFailed = false;
      for (const line of moved) {
        try {
          await transferStock({
            productId: line.productId,
            fromBranchId: toBranchId,
            toBranchId: fromBranchId,
            quantity: line.quantity,
            size: line.size,
          });
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error(
            `❌ Failed to roll back transfer of ${line.quantity} x ${line.productId}: ${rollbackError.message}`
          );
        }
      }

      if (!rollbackFailed) {
        // Stock is back where it started, so the ledger must agree: a
        // movement-log write that partially landed before throwing would
        // otherwise keep rows claiming units moved, pointing at a transfer
        // record that is about to be deleted. Remove this transfer's log
        // rows first; if that cleanup itself fails, fall through to the
        // 'failed' record below rather than deleting the evidence.
        try {
          await StockLog.deleteMany({ source: 'transfer', sourceId: transfer._id });
        } catch (cleanupError) {
          rollbackFailed = true;
          console.error(
            `❌ Failed to remove movement log rows for rolled-back transfer ${transfer._id}: ${cleanupError.message}`
          );
        }
      }

      if (rollbackFailed) {
        // Stock may be split with no clean way back: keep the record,
        // marked 'failed', as the reconciliation evidence instead of
        // deleting the only trace.
        await StockTransfer.findByIdAndUpdate(transfer._id, { status: 'failed' }).catch(
          (updateError) => console.error(
            `❌ Failed to mark transfer ${transfer._id} as failed: ${updateError.message}`
          )
        );
      } else {
        await StockTransfer.findByIdAndDelete(transfer._id).catch((deleteError) => {
          console.error(`❌ Failed to remove failed transfer ${transfer._id}:`, deleteError.message);
        });
      }

      // Name the product/branch on a stock race (the validation pass passed,
      // then another sale/transfer took the units first) instead of the
      // service's generic "at this location", and never claim a rollback
      // that did not happen.
      let message;
      if (rollbackFailed) {
        message =
          'Transfer failed and could not be fully rolled back. ' +
          'It is recorded as failed in the Transfers list — check stock at both locations before retrying.';
      } else if (error instanceof InsufficientStockError) {
        const productName = productNames.get(String(error.productId).toLowerCase());
        message =
          `Insufficient stock${productName ? ` for ${sizedLabel(productName, error.size || '')}` : ''} at ${fromBranch.name}: ` +
          `${error.available} available, ${error.requested} requested`;
      } else {
        message = 'Transfer failed and was rolled back — no stock was moved';
      }
      res.status(409).json({ error: message });
      return;
    }

    transfer.status = 'completed';
    await transfer.save();

    res.status(201).json({ transfer: await populateTransfer(transfer) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create transfer error', message: 'Failed to create transfer' });
  }
}
