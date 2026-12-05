import { Order } from '../models/order.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { Branch } from '../models/branch.model.js';
import { Store } from '../models/store.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { parsePositiveInteger } from '../utils/quantity.js';
import {
  getHeadOfficeId, getLocationStock, adjustLocationStock, InsufficientStockError,
} from '../services/stock.service.js';
import { recordMovementsReliably } from '../services/stockLog.service.js';

function generateOrderNumber() {
  const date = new Date();
  const dateStr = date.toISOString().slice(0, 10).replace(/-/g, '');
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `ORD-${dateStr}-${random}`;
}

/** Money is stored with at most 2 decimals to avoid float noise in the schema. */
const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Credits units back to the location they were taken from.
 *
 * Prefers each line's own `locationId`, falling back to the order header for
 * orders placed before stock was tracked per location. Every line is
 * attempted — one bad line must not prevent the rest of the order's stock
 * from coming back — but failures are *collected and returned*, never
 * swallowed: the caller decides whether that means a 500 or a loud log, and
 * the Movement Log only records what actually returned.
 *
 * @returns {Promise<Array<{productId, branchId, quantity, error}>>} failures
 */
async function restoreItemsToLocation(items, fallbackBranchId) {
  const failures = [];
  for (const item of items) {
    const branchId = item.locationId || fallbackBranchId;
    if (!branchId) {
      failures.push({
        productId: String(item.productId),
        branchId: null,
        quantity: item.quantity,
        error: 'No location recorded for this line',
      });
      continue;
    }
    // One retry: a transient write failure should not strand units.
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await adjustLocationStock(item.productId, branchId, item.quantity);
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastError) {
      console.error(
        `❌ Failed to restore ${item.quantity} x ${item.productId} to ${branchId}:`,
        lastError.message
      );
      failures.push({
        productId: String(item.productId),
        branchId: String(branchId),
        quantity: item.quantity,
        error: lastError.message,
      });
    }
  }
  return failures;
}

export async function getOrders(req, res) {
  try {
    const { status, branchId, customerId, startDate, endDate } = req.query;

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const filter = {};

    if (status && status !== 'all') {
      filter.status = status;
    }

    // Narrow the history to one location for the Branch Details panel. The same
    // "all" sentinel guard as the transfers list keeps a UI sentinel from being
    // cast to an ObjectId and rejecting the request.
    if (branchId && branchId !== 'all') {
      filter.branchId = branchId;
    }

    // Powers the Purchase History panel on a customer record.
    if (customerId && customerId !== 'all') {
      filter.customerId = customerId;
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        filter.createdAt.$gte = new Date(startDate);
      }
      if (endDate) {
        filter.createdAt.$lte = new Date(endDate);
      }
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate('staffId', 'name')
        .populate('customerId', 'name')
        .populate('branchId', 'name')
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Order.countDocuments(filter),
    ]);

    res.json({ orders, pagination: paginationMeta(pagination, total) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get orders error', message: 'Failed to get orders' });
  }
}

/**
 * Whether this sale gives money back in a way that needs `pos:discount`:
 * a discount amount/rate above zero, or tax waived/reduced below what the
 * store settings produce for the taxable lines.
 *
 * Tax-off is not a flag in the payload — the till sends `tax: 0` — so the
 * expected tax is recomputed from the store rate (fallback 8.25%) and the
 * taxable lines, mirroring the till's own arithmetic (tax-inclusive prices
 * extract the tax portion; otherwise it is charged on top). A tolerance of
 * two kobo absorbs rounding. Lines for non-taxable products contribute no
 * expected tax, so an all-non-taxable sale at tax 0 needs no permission.
 *
 * Limit, honestly: unit prices are still client-supplied (server-side
 * pricing is separate work), so this detects a waived/reduced tax *relative
 * to the prices sent*, not a sale rung up at invented prices.
 */
function needsDiscountPermission({ discount, discountRate, tax, taxableSubtotal, storeTax }) {
  if (Number(discount) > 0 || Number(discountRate) > 0) return true;

  const rate = storeTax?.rate ?? 8.25;
  if (!(rate > 0) || !(taxableSubtotal > 0)) return false;

  const expectedTax = storeTax?.includedInPrice
    ? taxableSubtotal * (rate / (100 + rate))
    : taxableSubtotal * (rate / 100);
  const chargedTax = Number.isFinite(Number(tax)) ? Number(tax) : 0;

  return chargedTax < round2(expectedTax) - 0.02;
}

export async function createOrder(req, res) {
  // Compensation state, tracked outside the try so any failure after the
  // first write can undo exactly what was done — see the catch block.
  const deducted = [];
  let customerCredited = false;
  let orderSaved = false;

  try {
    const { items, subtotal, tax, total, paymentMethod, customerId, branchId, staffId, notes, discount, discountRate } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Order must have at least one item' });
      return;
    }

    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    // Quantities are whole units above zero. Coerced before any arithmetic
    // so a numeric string can never concatenate or slip a fraction through.
    const lines = [];
    for (const item of items) {
      const quantity = parsePositiveInteger(item?.quantity);
      if (!item?.productId || !item?.productName || quantity === null || item.unitPrice === undefined) {
        res.status(400).json({
          error: 'Each item needs productId, productName, a positive integer quantity and unitPrice',
        });
        return;
      }
      lines.push({ ...item, quantity });
    }

    // Discount gate, checked before any write. The permission must be held
    // by the signed-in user: PIN attribution (`staffId`) is client-supplied
    // with no server-side proof the PIN was entered, so it cannot confer a
    // manager's discount authority on a cashier's session.
    const callerPermissions = req.user.permissions || [];
    const discountRequested = Number(discount) > 0 || Number(discountRate) > 0;
    if (discountRequested && !callerPermissions.includes('pos:discount')) {
      res.status(403).json({
        error: 'Insufficient permissions — applying a discount requires pos:discount',
      });
      return;
    }

    // The POS lets a cashier hand the terminal to a colleague; attribute the
    // sale to whoever they verified, falling back to the logged-in user.
    const attributedStaffId = staffId || req.user.userId;

    // Stock is drawn from the location the terminal is set to, not from
    // whichever branch happens to be flagged default. Falling back to head
    // office keeps orders working if the POS has not chosen a location yet.
    const sourceBranchId = branchId || (await getHeadOfficeId());
    const sourceBranch = await Branch.findById(sourceBranchId).select('name type').lean();
    if (!sourceBranch) {
      res.status(400).json({ error: `Branch ${sourceBranchId} not found` });
      return;
    }

    // Location lock: without `pos:any-branch` a seller may only sell from
    // the branch on their staff record. `req.user.branchId` is read fresh
    // from the database by authMiddleware, so reassigning someone takes
    // effect on their next sale. Staff with no assigned branch (a record
    // the boot backfill has not filed yet) are treated as head-office
    // staff — the same place the backfill would put them — never as
    // "works everywhere". PIN attribution (`staffId`) cannot widen this:
    // it is client-supplied with no server-side proof, exactly like the
    // discount gate above. Managers/admins hold `pos:any-branch` and can
    // cover any till, head office included.
    if (!callerPermissions.includes('pos:any-branch')) {
      const assignedBranchId = req.user.branchId || String(await getHeadOfficeId());
      if (String(sourceBranchId) !== assignedBranchId) {
        res.status(403).json({
          error:
            `You are assigned to a different branch and cannot sell from ${sourceBranch.name}. ` +
            'Ask a manager to reassign you or grant the pos:any-branch permission.',
        });
        return;
      }
    }

    // VALIDATION PASS — no writes, so a rejected order never leaves partially
    // deducted stock behind. Availability is read per location rather than off
    // Product.stock, which is the business-wide total. Duplicate lines for one
    // product are summed first, so two lines that each fit alone but not
    // together are rejected here instead of failing mid-write.
    const wantedByProduct = new Map();
    for (const line of lines) {
      wantedByProduct.set(
        String(line.productId),
        (wantedByProduct.get(String(line.productId)) ?? 0) + line.quantity
      );
    }

    let taxableSubtotal = 0;
    for (const [productId, wanted] of wantedByProduct) {
      const product = await Product.findById(productId);
      if (!product) {
        res.status(400).json({ error: `Product ${productId} not found` });
        return;
      }

      const available = await getLocationStock(product._id, sourceBranchId);
      if (available < wanted) {
        res.status(400).json({
          error: `Insufficient stock for ${product.name} at ${sourceBranch.name}: ${available} available, ${wanted} requested`,
        });
        return;
      }

      if (product.taxable !== false) {
        for (const line of lines.filter((l) => String(l.productId) === productId)) {
          taxableSubtotal += (Number(line.unitPrice) || 0) * line.quantity;
        }
      }
    }

    // Tax gate, still before any write: waiving or reducing tax below the
    // store-settings figure is the same manager-level decision as a discount.
    const store = await Store.findOne().select('settings.tax').lean();
    if (
      needsDiscountPermission({
        discount,
        discountRate,
        tax,
        taxableSubtotal,
        storeTax: store?.settings?.tax,
      }) &&
      !callerPermissions.includes('pos:discount')
    ) {
      res.status(403).json({
        error: 'Insufficient permissions — waiving or reducing tax requires pos:discount',
      });
      return;
    }

    // WRITE PASS — only after every line has been validated.
    //
    // No Mongoose transaction: the standalone in-memory MongoDB used for
    // local development has no replica set, so startTransaction() would
    // break that flow. Instead each decrement is a conditional atomic update
    // (it cannot oversell), and ANY failure after the first decrement —
    // customer update, order save, anything — runs compensating updates in
    // the catch block that credit the stock back and reverse the customer
    // totals. A process crash mid-write can still leak; closing that needs
    // a replica set, at which point this can become a real transaction.
    for (const line of lines) {
      await adjustLocationStock(line.productId, sourceBranchId, -line.quantity);
      deducted.push({ ...line, locationId: sourceBranchId });
    }

    if (customerId) {
      const credited = await Customer.updateOne(
        { _id: customerId },
        {
          $inc: { visitCount: 1, totalSpent: total },
          $set: { lastVisit: new Date() },
        }
      );
      customerCredited = credited.matchedCount > 0;
    }

    // Client-supplied, so clamp rather than trust: a negative discount would
    // inflate revenue, and a rate outside 0–100 would make no sense in reports.
    const safeDiscount = Number.isFinite(discount) && discount > 0 ? round2(discount) : 0;
    const safeDiscountRate = Number.isFinite(discountRate) && discountRate > 0
      ? Math.min(discountRate, 100)
      : 0;

    const order = new Order({
      orderNumber: generateOrderNumber(),
      items: lines.map((line) => ({ ...line, locationId: sourceBranchId })),
      subtotal,
      tax,
      discount: safeDiscount,
      discountRate: safeDiscountRate,
      total,
      paymentMethod,
      customerId,
      staffId: attributedStaffId,
      branchId: sourceBranchId,
      notes,
    });

    // orderNumber is unique; on the rare collision regenerate and retry rather
    // than failing the customer's sale.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await order.save();
        orderSaved = true;
        break;
      } catch (error) {
        if (error?.code === 11000 && attempt < 4) {
          order.orderNumber = generateOrderNumber();
          continue;
        }
        throw error;
      }
    }

    // The stock was already deducted above (write pass) — this records it, so
    // the Movement Log answers "where did those units go?" with a sale row.
    // If logging fails after a verified retry, the sale still stands: failing
    // the request now would invite a retry and a duplicate sale (there is no
    // idempotency key yet). The failure is logged loudly and surfaced in the
    // response as a warning instead of disappearing.
    const warnings = [];
    try {
      await recordMovementsReliably(
        lines.map((line) => ({
          productId: line.productId,
          branchId: sourceBranchId,
          type: 'sale',
          quantity: -line.quantity,
          source: 'order',
          sourceId: order._id,
          ref: order.orderNumber,
          staffId: attributedStaffId,
        }))
      );
    } catch (error) {
      console.error(
        `❌ Stock movement log failed for order ${order.orderNumber} (${order._id}):`,
        error.message
      );
      warnings.push(
        'Sale saved, but the stock movement log could not be written. ' +
        'Reconcile the Movement Log for this order manually.'
      );
    }

    await order.populate([
      { path: 'staffId', select: 'name' },
      { path: 'customerId', select: 'name' },
      { path: 'branchId', select: 'name' },
    ]);

    res.status(201).json({ order, ...(warnings.length > 0 ? { warnings } : {}) });
  } catch (error) {
    // Compensation: undo every write that landed before the failure. Stock
    // goes back line by line to the location it was deducted from; the
    // customer's visit/spend credit is reversed (`lastVisit` cannot be
    // un-set to its previous value, so it is left — it records that the
    // customer was here, which remains true).
    if (!orderSaved && (deducted.length > 0 || customerCredited)) {
      const restoreFailures = await restoreItemsToLocation(deducted, undefined);
      if (restoreFailures.length > 0) {
        console.error(
          '❌ Order creation failed AND stock compensation was incomplete:',
          JSON.stringify(restoreFailures)
        );
      }

      if (customerCredited && req.body?.customerId) {
        try {
          await Customer.updateOne(
            { _id: req.body.customerId },
            { $inc: { visitCount: -1, totalSpent: -(Number(req.body.total) || 0) } }
          );
        } catch (compensationError) {
          console.error(
            '❌ Order creation failed AND customer compensation failed:',
            compensationError.message
          );
        }
      }
    }

    if (error instanceof InsufficientStockError) {
      // Another sale took the last units between the check and this write.
      res.status(409).json({ error: error.message });
      return;
    }
    respondWithError(res, error, { context: 'Create order error', message: 'Failed to create order' });
  }
}

export async function getOrder(req, res) {
  try {
    const { orderId } = req.params;

    const order = await Order.findById({ _id: orderId })
      .populate('staffId', 'name')
      .populate('customerId', 'name email')
      .populate('branchId', 'name');

    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    res.json({ order });
  } catch (error) {
    respondWithError(res, error, { context: 'Get order error', message: 'Failed to get order' });
  }
}

/**
 * The order status machine.
 *
 * Stock is deducted and the customer credited at creation, whatever the
 * status, so `pending` means "recorded but not yet completed" — the goods
 * have already left the shelf. That is why pending can be cancelled (stock
 * and customer credit are reversed) but not refunded: a refund returns money
 * for a completed sale, and an uncompleted one should simply be cancelled.
 * `cancelled` and `refunded` are terminal. Re-applying the current status
 * is a 409, not a silent no-op, so a double refund/cancel is rejected
 * outright instead of looking like it worked twice.
 */
const ALLOWED_TRANSITIONS = {
  pending: ['completed', 'cancelled'],
  completed: ['refunded', 'cancelled'],
  cancelled: [],
  refunded: [],
};

/** Statuses that mean the goods go back on the shelf. */
const RESTOCKING_STATUSES = new Set(['cancelled', 'refunded']);

export async function updateOrderStatus(req, res) {
  try {
    const { orderId } = req.params;
    const { status } = req.body;

    if (!['pending', 'completed', 'cancelled', 'refunded'].includes(status)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }

    const existing = await Order.findById(orderId);
    if (!existing) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const previousStatus = existing.status;
    if (previousStatus === status) {
      res.status(409).json({ error: `Order is already ${status}` });
      return;
    }
    if (!ALLOWED_TRANSITIONS[previousStatus].includes(status)) {
      res.status(409).json({
        error: previousStatus === 'pending' && status === 'refunded'
          ? 'A pending order cannot be refunded — cancel it instead'
          : `Cannot move an order from ${previousStatus} to ${status}`,
      });
      return;
    }

    // Claim the transition atomically: the filter pins the status we just
    // validated, so of two concurrent cancel/refund calls exactly one wins
    // and only the winner restocks. The loser gets a 409 and must re-read.
    const order = await Order.findOneAndUpdate(
      { _id: orderId, status: previousStatus },
      { $set: { status } },
      { new: true }
    ).populate('staffId', 'name')
     .populate('customerId', 'name')
     .populate('branchId', 'name type');

    if (!order) {
      res.status(409).json({
        error: 'Order status changed concurrently — reload the order and retry',
      });
      return;
    }

    if (RESTOCKING_STATUSES.has(status)) {
      const fallbackBranch = order.branchId?._id || order.branchId;
      const failures = await restoreItemsToLocation(order.items, fallbackBranch);
      const failedKeys = new Set(
        failures.map((failure) => `${failure.productId}|${failure.branchId}`)
      );

      // Log only what actually came back. A movement row for units that
      // never returned would make the ledger lie in the opposite direction.
      const restoredLines = order.items.filter((item) => {
        const branchId = item.locationId || fallbackBranch;
        return branchId && !failedKeys.has(`${item.productId}|${branchId}`);
      });
      try {
        await recordMovementsReliably(
          restoredLines.map((item) => ({
            productId: item.productId,
            branchId: item.locationId || fallbackBranch,
            type: 'receive',
            quantity: item.quantity,
            source: 'order',
            sourceId: order._id,
            ref: order.orderNumber,
            note: `Restocked from ${previousStatus} order`,
            staffId: req.user?.userId,
          }))
        );
      } catch (error) {
        console.error(
          `❌ Stock movement log failed restocking order ${order.orderNumber} (${order._id}):`,
          error.message
        );
        failures.push({
          productId: null,
          branchId: null,
          quantity: null,
          error: `Movement log could not be written: ${error.message}`,
        });
      }

      // A refunded/cancelled sale is not revenue and not a visit. Left
      // uncorrected the customer keeps their inflated spend total, and their
      // tier goes with it.
      if (order.customerId) {
        const customerRef = order.customerId._id || order.customerId;
        try {
          await Customer.updateOne(
            { _id: customerRef },
            { $inc: { visitCount: -1, totalSpent: -order.total } }
          );
        } catch (error) {
          console.error(
            `❌ Customer reversal failed for order ${order.orderNumber}:`,
            error.message
          );
          failures.push({
            productId: null,
            branchId: null,
            quantity: null,
            error: `Customer totals could not be reversed: ${error.message}`,
          });
        }
      }

      if (failures.length > 0) {
        // The status change stands (reversing it would invite a retry that
        // restocks the successful lines twice), but the caller is told
        // plainly that reconciliation is needed and exactly what failed.
        res.status(500).json({
          error:
            `Order marked ${status}, but stock/customer reversal was incomplete. ` +
            'Reconcile the failed lines manually — do not retry the status change.',
          order,
          failures,
        });
        return;
      }
    }

    res.json({ order });
  } catch (error) {
    respondWithError(res, error, { context: 'Update order status error', message: 'Failed to update order status' });
  }
}
