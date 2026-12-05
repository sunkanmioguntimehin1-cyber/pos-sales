import { StockTransfer } from '../models/stockTransfer.model.js';
import { Product } from '../models/product.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePositiveInteger } from '../utils/quantity.js';
import {
  transferStock, getLocationStock, InsufficientStockError,
} from '../services/stock.service.js';
import { recordMovementsReliably, transferRef } from '../services/stockLog.service.js';

/**
 * Collapses duplicate lines for the same product into one.
 *
 * A request listing the same product twice would otherwise be validated line
 * by line — each passing on its own — and then the second line would fail
 * after the first had already moved stock. Summing first makes the
 * availability check and the movement agree.
 */
function normalizeItems(items) {
  const merged = new Map();

  for (const item of items) {
    const existing = merged.get(item.productId);
    if (existing) {
      existing.quantity += item.quantity;
    } else {
      merged.set(item.productId, { productId: item.productId, productName: item.productName, quantity: item.quantity });
    }
  }

  return [...merged.values()];
}

export async function getTransfers(req, res) {
  try {
    const { branchId, startDate, endDate, limit } = req.query;

    const filter = {};

    if (branchId && branchId !== 'all') {
      // A transfer touches a location in either direction.
      filter.$or = [{ fromBranchId: branchId }, { toBranchId: branchId }];
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
    }

    const transfers = await StockTransfer.find(filter)
      .populate('fromBranchId', 'name type')
      .populate('toBranchId', 'name type')
      .populate('staffId', 'name')
      .populate('items.productId', 'name sku')
      .sort({ createdAt: -1 })
      .limit(Math.min(Number(limit) || 100, 500));

    res.json({ transfers });
  } catch (error) {
    respondWithError(res, error, { context: 'Get transfers error', message: 'Failed to get transfers' });
  }
}

export async function getTransfer(req, res) {
  try {
    const { transferId } = req.params;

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
  if (String(transfer.fromBranchId?._id ?? transfer.fromBranchId) !== String(fromBranchId)) return false;
  if (String(transfer.toBranchId?._id ?? transfer.toBranchId) !== String(toBranchId)) return false;
  const stored = new Map(
    transfer.items.map((item) => [String(item.productId?._id ?? item.productId), item.quantity])
  );
  if (stored.size !== lines.length) return false;
  return lines.every((line) => stored.get(String(line.productId)) === line.quantity);
}

async function populateTransfer(transfer) {
  await transfer.populate([
    { path: 'fromBranchId', select: 'name type' },
    { path: 'toBranchId', select: 'name type' },
    { path: 'staffId', select: 'name' },
  ]);
  return transfer;
}

export async function createTransfer(req, res) {
  try {
    // NOTE: `staffId` in the body is deliberately ignored. Attribution comes
    // from the authenticated token; a body-supplied staffId let any caller
    // forge who "handled" a transfer. The same applies to the movement log.
    const { fromBranchId, toBranchId, items, notes } = req.body;
    const idempotencyKey = req.body.idempotencyKey || req.headers['idempotency-key'];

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
      if (!item?.productId || quantity === null) {
        res.status(400).json({
          error: 'Each item needs a productId and a positive integer quantity',
        });
        return;
      }
      coercedItems.push({ ...item, quantity });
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
    // location, not the business-wide total.
    const productNames = new Map();
    for (const line of lines) {
      const product = await Product.findById(line.productId).select('name').lean();
      if (!product) {
        res.status(400).json({ error: `Product ${line.productId} not found` });
        return;
      }
      productNames.set(String(line.productId), product.name);

      const available = await getLocationStock(line.productId, fromBranchId);
      if (available < line.quantity) {
        res.status(400).json({
          error: `Insufficient stock for ${product.name} at ${fromBranch.name}: ${available} available, ${line.quantity} requested`,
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
          productName: productNames.get(String(line.productId)) || line.productName || 'Unknown product',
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
          });
        } catch (rollbackError) {
          rollbackFailed = true;
          console.error(
            `❌ Failed to roll back transfer of ${line.quantity} x ${line.productId}: ${rollbackError.message}`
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

      const message = error instanceof InsufficientStockError
        ? error.message
        : 'Transfer failed and was rolled back';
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
