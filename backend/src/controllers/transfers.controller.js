import mongoose from 'mongoose';
import { StockTransfer } from '../models/stockTransfer.model.js';
import { TransferRequest } from '../models/transferRequest.model.js';
import { StockLog } from '../models/stockLog.model.js';
import { Product } from '../models/product.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePositiveInteger } from '../utils/quantity.js';
import {
  transferStock, getLocationStock, InsufficientStockError,
} from '../services/stock.service.js';
import { recordMovementsReliably, transferRef } from '../services/stockLog.service.js';
import { logActivity } from '../services/activity.service.js';
import { notifyOne, notifyBranchAdmins } from '../services/notification.service.js';

const TRANSFER_STATUSES = ['pending', 'completed', 'cancelled', 'failed'];
const REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'];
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
 * Short one-line summary of transfer lines for notification text —
 * the first line in full, the rest counted, never one notification
 * per item: "2× Gold Ring (Size 7)" or "2× Gold Ring (Size 7) + 3 more lines".
 */
const transferLinesSummary = (items) => {
  const parts = (items || []).map((line) => {
    const name = line.productId?.name || 'stock';
    return `${line.quantity}× ${sizedLabel(name, line.size)}`;
  });
  if (parts.length === 0) return 'stock';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} + ${parts.length - 1} more line${parts.length - 1 === 1 ? '' : 's'}`;
};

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


/**
 * Branch scoping for transfers and transfer requests.
 *
 * A caller locked to one branch (branch login / cashier — no
 * `pos:any-branch`) only sees transfers and requests involving its own
 * branch, in either direction. `pos:any-branch` holders see everything.
 * An unassigned scoped caller falls back to head office, matching
 * createOrder. Out-of-scope detail reads answer 404, not 403.
 */
function isBranchScoped(req) {
  return !(req.user?.permissions || []).includes('pos:any-branch');
}

async function ownBranchId(req) {
  if (!isBranchScoped(req)) return null;
  if (req.user?.branchId) return String(req.user.branchId);
  const headOffice = await Branch.findOne({ type: 'head_office' }).select('_id').lean();
  return headOffice ? String(headOffice._id) : null;
}

const involvesBranch = (record, branchId) =>
  String(record.fromBranchId?._id ?? record.fromBranchId) === branchId ||
  String(record.toBranchId?._id ?? record.toBranchId) === branchId;

export async function getTransfers(req, res) {
  try {
    const { branchId, startDate, endDate, limit, status } = req.query;

    const filter = {};

    // Caller scope is a ceiling, not a default: a branch-scoped caller
    // gets transfers involving its branch whatever `branchId` asks for
    // (a different branch simply intersects to nothing).
    const scopeBranchId = await ownBranchId(req);
    if (scopeBranchId) {
      filter.$or = [{ fromBranchId: scopeBranchId }, { toBranchId: scopeBranchId }];
    }

    if (branchId && branchId !== 'all') {
      const canonicalBranchId = canonicalId(branchId);
      if (!canonicalBranchId) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      // A transfer touches a location in either direction.
      const touchesBranch = {
        $or: [{ fromBranchId: canonicalBranchId }, { toBranchId: canonicalBranchId }],
      };
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, touchesBranch];
        delete filter.$or;
      } else {
        filter.$or = touchesBranch.$or;
      }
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

    const scopeBranchId = await ownBranchId(req);
    if (!transfer || (scopeBranchId && !involvesBranch(transfer, scopeBranchId))) {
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

    // A branch-scoped `stock:transfer` holder (source-branch staff) may
    // only move stock out of its own branch; `pos:any-branch` holders
    // (manager/admin) may move between any two locations.
    const scopeBranchId = await ownBranchId(req);
    if (scopeBranchId && scopeBranchId !== fromBranchId) {
      res.status(403).json({ error: 'You can only transfer stock out of your own branch' });
      return;
    }

    const result = await executeTransfer({
      fromBranchId,
      toBranchId,
      lines,
      notes,
      staffId: req.user?.userId,
      cleanKey,
    });

    // Activity log (201 only: an idempotent replay moved nothing new).
    if (result.status === 201) {
      const transfer = result.body.transfer;
      await logActivity({
        req,
        branchId: fromBranchId,
        branchName: transfer.fromBranchId?.name,
        type: 'transfer.created',
        summary: `${req.user.name} transferred stock from ${transfer.fromBranchId?.name || 'a branch'} to ${transfer.toBranchId?.name || 'another branch'}`,
        entityType: 'stockTransfer',
        entityId: transfer._id,
        metadata: {
          toBranchId,
          toBranchName: transfer.toBranchId?.name,
          lineCount: lines.length,
          totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
        },
      });

      // Notify the admins / super admins of both branches — stock left
      // one shelf and landed on another, so both sides are told. One
      // notification per transfer, never per line. Best-effort and
      // after the transfer is saved; the actor never notifies themselves.
      await notifyBranchAdmins(
        [fromBranchId, toBranchId],
        {
          type: 'transfer.created',
          title: `Stock transferred: ${transfer.fromBranchId?.name || 'a branch'} → ${transfer.toBranchId?.name || 'another branch'}`,
          body: `${req.user.name} transferred ${transferLinesSummary(transfer.items)} from ${transfer.fromBranchId?.name || 'a branch'} to ${transfer.toBranchId?.name || 'another branch'}`,
          link: '/dashboard?section=transfers',
          entityType: 'stockTransfer',
          entityId: String(transfer._id),
        },
        { excludeStaffId: req.user?.userId }
      );
    }

    res.status(result.status).json(result.body);
  } catch (error) {
    respondWithError(res, error, { context: 'Create transfer error', message: 'Failed to create transfer' });
  }
}

/**
 * Executes a validated transfer: idempotency replay, branch/product/size
 * and source-stock validation, record-first creation, stock movement and
 * movement logging with rollback. Shared by direct creation
 * (`stock:transfer`) and transfer-request approval, so an approved
 * request moves stock under exactly the same guarantees — approval
 * passes a deterministic idempotency key derived from the request id,
 * which is what makes a resumed/retried approval move stock once.
 *
 * Returns `{ status, body }` for the caller to send.
 */
async function executeTransfer({ fromBranchId, toBranchId, lines, notes, staffId, cleanKey }) {
  // Idempotent replay: this exact submit was already recorded (double-tap,
  // network retry, response lost). Return the original transfer WITHOUT
  // moving stock again — even if it is still 'pending' from a crash,
  // because the stock may already have moved and moving it twice is the
  // failure this key exists to prevent.
  if (cleanKey) {
    const existing = await StockTransfer.findOne({ idempotencyKey: cleanKey });
    if (existing) {
      if (!sameTransferPayload(existing, { fromBranchId, toBranchId, lines })) {
        return { status: 409, body: {
          error: 'idempotencyKey was already used for a different transfer',
        } };
      }
      return { status: 200, body: { transfer: await populateTransfer(existing), idempotentReplay: true } };
    }
  }

  const [fromBranch, toBranch] = await Promise.all([
    Branch.findById(fromBranchId).select('name type status').lean(),
    Branch.findById(toBranchId).select('name type status').lean(),
  ]);

  if (!fromBranch) {
    return { status: 400, body: { error: `Source branch ${fromBranchId} not found` } };
  }
  if (!toBranch) {
    return { status: 400, body: { error: `Destination branch ${toBranchId} not found` } };
  }
  if (fromBranch.status === 'inactive' || toBranch.status === 'inactive') {
    return { status: 400, body: { error: 'Cannot transfer to or from an inactive branch' } };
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
      return { status: 400, body: { error: `Product ${line.productId} not found` } };
    }
    productNames.set(String(line.productId), product.name);

    // Sized product (sizeStocks non-empty): a size from its list is
    // required, and availability is that size's row at the source.
    // Unsized product: a size is a client bug — reject it rather than
    // moving units onto a phantom sized row at the destination.
    const sizes = (product.sizeStocks || []).map((entry) => String(entry.size));
    if (sizes.length > 0 && !sizes.includes(line.size)) {
      return { status: 400, body: {
        error: line.size
          ? `${product.name} has no size "${line.size}" — choose one of: ${sizes.join(', ')}`
          : `${product.name} is stocked by size — choose a size (${sizes.join(', ')})`,
      } };
    }
    if (sizes.length === 0 && line.size) {
      return { status: 400, body: {
        error: `${product.name} is not stocked by size — remove the size "${line.size}"`,
      } };
    }

    const available = await getLocationStock(line.productId, fromBranchId, line.size);
    if (available < line.quantity) {
      return { status: 400, body: {
        error: `Insufficient stock for ${sizedLabel(product.name, line.size)} at ${fromBranch.name}: ${available} available, ${line.quantity} requested`,
      } };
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
      staffId,
      notes,
      ...(cleanKey ? { idempotencyKey: cleanKey } : {}),
    });
  } catch (error) {
    if (error?.code === 11000 && cleanKey) {
      const winner = await StockTransfer.findOne({ idempotencyKey: cleanKey });
      if (winner) {
        if (!sameTransferPayload(winner, { fromBranchId, toBranchId, lines })) {
          return { status: 409, body: {
            error: 'idempotencyKey was already used for a different transfer',
          } };
        }
        return { status: 200, body: { transfer: await populateTransfer(winner), idempotentReplay: true } };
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
    return { status: 409, body: { error: message } };
  }

  transfer.status = 'completed';
  await transfer.save();

  return { status: 201, body: { transfer: await populateTransfer(transfer) } };
}

/* ------------------------------------------------------------------ */
/* Transfer requests: a branch asks another location to send it stock. */
/* ------------------------------------------------------------------ */

const REQUEST_POPULATE = [
  { path: 'fromBranchId', select: 'name type' },
  { path: 'toBranchId', select: 'name type' },
  { path: 'productId', select: 'name sku' },
  { path: 'requestedBy', select: 'name' },
  { path: 'decidedBy', select: 'name' },
];

async function populateRequest(request) {
  await request.populate(REQUEST_POPULATE);
  return request;
}

/**
 * Who may decide (approve/reject) a request: a `stock:transfer` holder
 * (enforced by the route) who can move stock out of the source branch —
 * a `pos:any-branch` manager/admin, or staff locked to the source branch
 * itself. The requester cannot approve their own request (the system
 * roles excepted: a super admin who asked on a branch's behalf is the
 * final authority either way). Returns an error string, or null.
 */
async function decisionDenied(req, request) {
  const scopeBranchId = await ownBranchId(req);
  if (scopeBranchId && scopeBranchId !== String(request.fromBranchId?._id ?? request.fromBranchId)) {
    return 'Only the source branch or a manager/admin can decide this request';
  }
  const isSystemRole = req.user?.role === 'super-admin' || req.user?.role === 'admin';
  if (!isSystemRole && String(request.requestedBy?._id ?? request.requestedBy ?? '') === String(req.user?.userId)) {
    return 'You cannot approve or reject your own transfer request';
  }
  return null;
}

/** Loads a request the caller may see, or null (out of scope reads as absent). */
async function findVisibleRequest(req, requestId) {
  const id = canonicalId(requestId);
  if (!id) return null;
  const request = await TransferRequest.findById(id);
  if (!request) return null;
  const scopeBranchId = await ownBranchId(req);
  if (scopeBranchId && !involvesBranch(request, scopeBranchId)) return null;
  return request;
}

export async function createTransferRequest(req, res) {
  try {
    const body = req.body ?? {};
    const fromBranchId = canonicalId(body.fromBranchId);
    const productId = canonicalId(body.productId);
    const quantity = parsePositiveInteger(body.quantity);
    const size = normalizeSizeInput(body.size);

    if (!fromBranchId) {
      res.status(400).json({ error: 'A source branch (fromBranchId) is required' });
      return;
    }
    if (!productId || quantity === null || size === null) {
      res.status(400).json({
        error: 'A request needs a productId, a positive integer quantity and, for sized products, a size',
      });
      return;
    }

    let note;
    if (body.note !== undefined && body.note !== null && body.note !== '') {
      if (typeof body.note !== 'string' || body.note.trim().length > MAX_NOTES_LENGTH) {
        res.status(400).json({ error: `Note must be text of at most ${MAX_NOTES_LENGTH} characters` });
        return;
      }
      note = body.note.trim() || undefined;
    }

    // Destination is the requester's own branch: a branch-scoped caller
    // cannot ask for stock to be sent somewhere else, whatever the body
    // says. A `pos:any-branch` caller may name the destination (asking on
    // a branch's behalf); without one it is their own branch / head office.
    let toBranchId = await ownBranchId(req);
    if (!toBranchId) {
      toBranchId = canonicalId(body.toBranchId) || req.user?.branchId || null;
      if (!toBranchId) {
        const headOffice = await Branch.findOne({ type: 'head_office' }).select('_id').lean();
        toBranchId = headOffice ? String(headOffice._id) : null;
      }
      if (!toBranchId) {
        res.status(400).json({ error: 'A destination branch (toBranchId) is required' });
        return;
      }
      toBranchId = String(toBranchId).toLowerCase();
    }

    if (fromBranchId === toBranchId) {
      res.status(400).json({ error: 'You cannot request a transfer from your own branch' });
      return;
    }

    const [fromBranch, toBranch, product] = await Promise.all([
      Branch.findById(fromBranchId).select('name status').lean(),
      Branch.findById(toBranchId).select('name status').lean(),
      Product.findById(productId).select('name sizeStocks').lean(),
    ]);
    if (!fromBranch) {
      res.status(400).json({ error: 'Source branch not found' });
      return;
    }
    if (!toBranch) {
      res.status(400).json({ error: 'Destination branch not found' });
      return;
    }
    if (fromBranch.status === 'inactive' || toBranch.status === 'inactive') {
      res.status(400).json({ error: 'Cannot request a transfer to or from an inactive branch' });
      return;
    }
    if (!product) {
      res.status(400).json({ error: 'Product not found' });
      return;
    }

    // Same size rules as a direct transfer: sized products need a size
    // from their list, unsized products must not carry one.
    const sizes = (product.sizeStocks || []).map((entry) => String(entry.size));
    if (sizes.length > 0 && !sizes.includes(size)) {
      res.status(400).json({
        error: size
          ? `${product.name} has no size "${size}" — choose one of: ${sizes.join(', ')}`
          : `${product.name} is stocked by size — choose a size (${sizes.join(', ')})`,
      });
      return;
    }
    if (sizes.length === 0 && size) {
      res.status(400).json({
        error: `${product.name} is not stocked by size — remove the size "${size}"`,
      });
      return;
    }

    // Insufficient source stock warns here but does not block: units may
    // arrive before anyone decides. Approval re-validates and blocks.
    const available = await getLocationStock(productId, fromBranchId, size);

    const request = await TransferRequest.create({
      fromBranchId,
      toBranchId,
      productId,
      productName: product.name,
      size,
      quantity,
      availableAtRequest: available,
      note,
      status: 'pending',
      requestedBy: req.user?.userId,
    });

    await logActivity({
      req,
      branchId: toBranchId,
      branchName: toBranch.name,
      type: 'transfer.requested',
      summary: `${req.user.name} requested ${quantity} x "${product.name}" from ${fromBranch.name} for ${toBranch.name}`,
      entityType: 'transferRequest',
      entityId: request._id,
      metadata: { fromBranchId, fromBranchName: fromBranch.name, productName: product.name, quantity, size: size || undefined },
    });

    // Notify the source branch's admins / super admins — they are the
    // ones who decide this request. Best-effort; the requester never
    // notifies themselves.
    await notifyBranchAdmins(
      fromBranchId,
      {
        type: 'transfer.requested',
        title: `Transfer requested: ${sizedLabel(product.name, size)} → ${toBranch.name}`,
        body: `${req.user.name} requested a transfer of ${quantity}× ${sizedLabel(product.name, size)} from ${fromBranch.name} to ${toBranch.name}`,
        link: '/dashboard?section=transfers',
        entityType: 'transferRequest',
        entityId: String(request._id),
      },
      { excludeStaffId: req.user?.userId }
    );

    res.status(201).json({
      request: await populateRequest(request),
      ...(available < quantity
        ? {
            warning:
              `Only ${available} unit${available === 1 ? '' : 's'} of ` +
              `${sizedLabel(product.name, size)} at ${fromBranch.name} right now — ` +
              `the request was still sent, but approval will need ${quantity} available.`,
          }
        : {}),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Create transfer request error', message: 'Failed to create transfer request' });
  }
}

export async function getTransferRequests(req, res) {
  try {
    const { branchId, status, limit } = req.query;
    const filter = {};

    // Same ceiling as the transfers list: branch-scoped callers only see
    // requests involving their branch (sent or received).
    const scopeBranchId = await ownBranchId(req);
    if (scopeBranchId) {
      filter.$or = [{ fromBranchId: scopeBranchId }, { toBranchId: scopeBranchId }];
    }
    if (branchId && branchId !== 'all') {
      const canonicalBranchId = canonicalId(branchId);
      if (!canonicalBranchId) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      const touchesBranch = {
        $or: [{ fromBranchId: canonicalBranchId }, { toBranchId: canonicalBranchId }],
      };
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, touchesBranch];
        delete filter.$or;
      } else {
        filter.$or = touchesBranch.$or;
      }
    }
    if (status && status !== 'all') {
      if (!REQUEST_STATUSES.includes(status)) {
        res.status(400).json({ error: `status must be one of ${REQUEST_STATUSES.join(', ')}` });
        return;
      }
      filter.status = status;
    }

    const parsedLimit = Math.floor(Number(limit));
    const pageSize = Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 500)
      : 100;

    const [requests, total] = await Promise.all([
      TransferRequest.find(filter)
        .populate(REQUEST_POPULATE)
        .sort({ createdAt: -1 })
        .limit(pageSize),
      TransferRequest.countDocuments(filter),
    ]);

    res.json({ requests, total });
  } catch (error) {
    respondWithError(res, error, { context: 'Get transfer requests error', message: 'Failed to get transfer requests' });
  }
}

export async function getTransferRequest(req, res) {
  try {
    const request = await findVisibleRequest(req, req.params.requestId);
    if (!request) {
      res.status(404).json({ error: 'Transfer request not found' });
      return;
    }
    res.json({ request: await populateRequest(request) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get transfer request error', message: 'Failed to get transfer request' });
  }
}

/**
 * Approving runs the real transfer. The request is claimed first
 * (pending -> approved, atomically, so two approvers cannot both move
 * stock), then executeTransfer runs under the deterministic idempotency
 * key `trq-<requestId>`. If execution fails — classically the source no
 * longer holds enough units — the claim is released back to pending and
 * the failure is reported, so the request can be approved later once
 * stock arrives. An approved request with no transferId (approval was
 * interrupted) can be approved again to resume; the idempotency key
 * guarantees the stock still moves exactly once.
 */
export async function approveTransferRequest(req, res) {
  try {
    const visible = await findVisibleRequest(req, req.params.requestId);
    if (!visible) {
      res.status(404).json({ error: 'Transfer request not found' });
      return;
    }
    const denied = await decisionDenied(req, visible);
    if (denied) {
      res.status(403).json({ error: denied });
      return;
    }
    if (visible.status === 'approved' && visible.transferId) {
      res.json({ request: await populateRequest(visible), alreadyApproved: true });
      return;
    }
    if (visible.status === 'rejected' || visible.status === 'cancelled') {
      res.status(409).json({ error: `This request was already ${visible.status}` });
      return;
    }

    // Claim it. A concurrent approver loses here and re-reads the
    // winner's state instead of executing a second transfer.
    let request = visible;
    if (visible.status === 'pending') {
      request = await TransferRequest.findOneAndUpdate(
        { _id: visible._id, status: 'pending' },
        { $set: { status: 'approved', decidedBy: req.user?.userId, decidedAt: new Date() } },
        { new: true }
      );
      if (!request) {
        const current = await TransferRequest.findById(visible._id);
        if (current?.status === 'approved' && current.transferId) {
          res.json({ request: await populateRequest(current), alreadyApproved: true });
          return;
        }
        res.status(409).json({ error: 'This request is already being decided — refresh and check its status' });
        return;
      }
    }

    const result = await executeTransfer({
      fromBranchId: String(request.fromBranchId).toLowerCase(),
      toBranchId: String(request.toBranchId).toLowerCase(),
      lines: [{
        productId: String(request.productId).toLowerCase(),
        size: request.size || '',
        quantity: request.quantity,
      }],
      notes: request.note ? `Transfer request: ${request.note}` : 'Transfer request approved',
      staffId: req.user?.userId,
      cleanKey: `trq-${String(request._id).toLowerCase()}`,
    });

    if (result.status >= 400) {
      // Nothing moved: release the claim so the request stays actionable
      // (e.g. once the source branch is restocked). Only release our own
      // claim — if a transfer somehow landed, transferId would be set.
      await TransferRequest.findOneAndUpdate(
        { _id: request._id, status: 'approved', transferId: { $exists: false } },
        { $set: { status: 'pending' }, $unset: { decidedBy: 1, decidedAt: 1 } }
      ).catch((error) => console.error(`❌ Failed to release transfer request ${request._id}:`, error.message));
      res.status(result.status).json(result.body);
      return;
    }

    request.transferId = result.body.transfer._id ?? result.body.transfer.id;
    request.status = 'approved';
    request.decidedBy = req.user?.userId;
    request.decidedAt = request.decidedAt || new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.fromBranchId,
      type: 'transfer.approved',
      summary: `${req.user.name} approved a transfer request for ${request.quantity} x "${request.productName || 'stock'}"`,
      entityType: 'transferRequest',
      entityId: request._id,
      metadata: {
        toBranchId: String(request.toBranchId),
        productName: request.productName,
        quantity: request.quantity,
        transferId: String(request.transferId),
      },
    });

    // The stock has moved: tell the requester, and the source branch's
    // other admins. Best-effort; the approver never notifies themselves.
    // `result.body.transfer` is populated, so branch names come from it.
    const moved = result.body.transfer;
    const movedFrom = moved.fromBranchId?.name || 'the source branch';
    const movedTo = moved.toBranchId?.name || 'the destination branch';
    const approvedSummary = `${request.quantity}× ${sizedLabel(request.productName || 'stock', request.size)} from ${movedFrom} to ${movedTo}`;
    if (request.requestedBy) {
      await notifyOne({
        recipientId: request.requestedBy,
        branchId: request.toBranchId,
        type: 'transfer.approved',
        title: 'Your transfer request was approved',
        body: `Your request for ${approvedSummary} was approved by ${req.user.name} — the stock has moved`,
        link: '/dashboard?section=transfers',
        entityType: 'transferRequest',
        entityId: String(request._id),
      });
    }
    await notifyBranchAdmins(
      request.fromBranchId,
      {
        type: 'transfer.approved',
        title: `Transfer approved: ${sizedLabel(request.productName || 'stock', request.size)} → ${movedTo}`,
        body: `${req.user.name} approved a transfer of ${approvedSummary}`,
        link: '/dashboard?section=transfers',
        entityType: 'transferRequest',
        entityId: String(request._id),
      },
      { excludeStaffId: req.user?.userId }
    );

    res.json({ request: await populateRequest(request), transfer: result.body.transfer });
  } catch (error) {
    respondWithError(res, error, { context: 'Approve transfer request error', message: 'Failed to approve transfer request' });
  }
}

export async function rejectTransferRequest(req, res) {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason || reason.length > MAX_NOTES_LENGTH) {
      res.status(400).json({ error: `A rejection reason of at most ${MAX_NOTES_LENGTH} characters is required` });
      return;
    }

    const visible = await findVisibleRequest(req, req.params.requestId);
    if (!visible) {
      res.status(404).json({ error: 'Transfer request not found' });
      return;
    }
    const denied = await decisionDenied(req, visible);
    if (denied) {
      res.status(403).json({ error: denied });
      return;
    }

    // Atomic on pending, like approval's claim: a request being approved
    // right now cannot also be rejected underneath the approver.
    const request = await TransferRequest.findOneAndUpdate(
      { _id: visible._id, status: 'pending' },
      {
        $set: {
          status: 'rejected',
          rejectionReason: reason,
          decidedBy: req.user?.userId,
          decidedAt: new Date(),
        },
      },
      { new: true }
    );
    if (!request) {
      res.status(409).json({ error: `This request is already ${visible.status}` });
      return;
    }

    await logActivity({
      req,
      branchId: request.fromBranchId,
      type: 'transfer.rejected',
      summary: `${req.user.name} rejected a transfer request for ${request.quantity} x "${request.productName || 'stock'}": ${reason}`,
      entityType: 'transferRequest',
      entityId: request._id,
      metadata: {
        toBranchId: String(request.toBranchId),
        productName: request.productName,
        quantity: request.quantity,
        reason,
      },
    });

    // Tell the requester, with the reason — same pattern as a rejected
    // leave request. Best-effort; the decider never notifies themselves.
    if (request.requestedBy && String(request.requestedBy) !== String(req.user?.userId)) {
      const [fromBranch, toBranch] = await Promise.all([
        Branch.findById(request.fromBranchId).select('name').lean(),
        Branch.findById(request.toBranchId).select('name').lean(),
      ]);
      await notifyOne({
        recipientId: request.requestedBy,
        branchId: request.toBranchId,
        type: 'transfer.rejected',
        title: 'Your transfer request was rejected',
        body: `Your request for ${request.quantity}× ${sizedLabel(request.productName || 'stock', request.size)} from ${fromBranch?.name || 'the source branch'} to ${toBranch?.name || 'your branch'} was rejected by ${req.user.name} — ${reason}`,
        link: '/dashboard?section=transfers',
        entityType: 'transferRequest',
        entityId: String(request._id),
      });
    }

    res.json({ request: await populateRequest(request) });
  } catch (error) {
    respondWithError(res, error, { context: 'Reject transfer request error', message: 'Failed to reject transfer request' });
  }
}

/** The requester withdraws a still-pending request. */
export async function cancelTransferRequest(req, res) {
  try {
    const visible = await findVisibleRequest(req, req.params.requestId);
    if (!visible) {
      res.status(404).json({ error: 'Transfer request not found' });
      return;
    }
    const isSystemRole = req.user?.role === 'super-admin' || req.user?.role === 'admin';
    if (!isSystemRole && String(visible.requestedBy ?? '') !== String(req.user?.userId)) {
      res.status(403).json({ error: 'Only the requester can cancel this request' });
      return;
    }

    const request = await TransferRequest.findOneAndUpdate(
      { _id: visible._id, status: 'pending' },
      { $set: { status: 'cancelled', decidedBy: req.user?.userId, decidedAt: new Date() } },
      { new: true }
    );
    if (!request) {
      res.status(409).json({ error: `This request is already ${visible.status}` });
      return;
    }

    res.json({ request: await populateRequest(request) });
  } catch (error) {
    respondWithError(res, error, { context: 'Cancel transfer request error', message: 'Failed to cancel transfer request' });
  }
}
