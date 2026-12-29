import crypto from 'crypto';
import mongoose from 'mongoose';
import { Order } from '../models/order.model.js';
import { DiscountRequest } from '../models/discountRequest.model.js';
import { Product } from '../models/product.model.js';
import { Customer } from '../models/customer.model.js';
import { Branch } from '../models/branch.model.js';
import { Staff } from '../models/staff.model.js';
import { Store } from '../models/store.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { parsePositiveInteger } from '../utils/quantity.js';
import {
  getHeadOfficeId, getLocationStock, adjustLocationStock, InsufficientStockError,
} from '../services/stock.service.js';
import { recordMovementsReliably } from '../services/stockLog.service.js';
import { presentPaymentMethods } from './store.controller.js';
import { isEmailConfigured, sendReceiptEmail } from '../utils/mailer.js';
import { logActivity } from '../services/activity.service.js';
import { notifyBranchAdmins, notifySaleCompleted } from '../services/notification.service.js';
import { checkClockGate } from '../services/clockGate.service.js';
import { resolveReportScope } from '../services/reportScope.service.js';
import { postSaleJournalForOrder, postReversalJournalForOrder } from '../services/accounting.service.js';

function generateOrderNumber() {
  const date = new Date();
  const dateStr = date.toISOString().slice(0, 10).replace(/-/g, '');
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `ORD-${dateStr}-${random}`;
}

/** Money is stored with at most 2 decimals to avoid float noise in the schema. */
const round2 = (value) => Math.round(value * 100) / 100;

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
        size: item.size || '',
        quantity: item.quantity,
        error: 'No location recorded for this line',
      });
      continue;
    }
    // One retry: a transient write failure should not strand units.
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await adjustLocationStock(item.productId, branchId, item.quantity, { size: item.size || '' });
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
        size: item.size || '',
        quantity: item.quantity,
        error: lastError.message,
      });
    }
  }
  return failures;
}

/**
 * Branch scoping for reading/managing sales (the Sales screen).
 *
 * `pos:any-branch` is the "see every branch" key: every admin/manager
 * default role holds it (super-admin/admin/administrator via
 * ALL_PERMISSIONS), so no role-name special case is needed. Without it —
 * cashier and branch logins — a user only ever sees orders whose header
 * `branchId` is the branch on their staff record, mirroring the selling
 * lock in createOrder (including its head-office fallback for staff not
 * yet assigned a branch). Orders with no branchId (pre-branch history)
 * are therefore only visible to any-branch users: fail closed.
 *
 * @returns {Promise<string|null>} the one branchId the caller is locked
 *   to, or null when they may see/filter every branch.
 */
async function resolveOrderScopeBranchId(req) {
  if ((req.user?.permissions || []).includes('pos:any-branch')) return null;
  if (req.user?.branchId) return String(req.user.branchId);
  return String(await getHeadOfficeId());
}

/** Header branch id whether or not `branchId` has been populated. */
function orderBranchIdOf(order) {
  const branch = order?.branchId;
  if (!branch) return null;
  return String(branch._id ?? branch);
}

/**
 * Single-order guard: a branch-scoped caller reaching for another
 * branch's order by id gets the same 404 as a nonexistent order, so the
 * response never confirms the other branch's sale exists.
 */
async function orderVisibleTo(req, order) {
  const scopeBranchId = await resolveOrderScopeBranchId(req);
  return scopeBranchId === null || orderBranchIdOf(order) === scopeBranchId;
}

/** Header seller id whether or not `staffId` has been populated. */
function orderStaffIdOf(order) {
  const staff = order?.staffId;
  if (!staff) return null;
  return String(staff._id ?? staff);
}

/**
 * Single-order detail access under the Reports rulebook
 * (reportScope.service.js): the resolved scope is checked against the
 * order header, so a scoped staff member can open only their own sales
 * — same-branch colleagues' orders are out of scope — a branch login
 * only its own branch's, and a `pos:any-branch` holder any order.
 *
 * Unlike the list/status guards above, a denied detail read answers 403
 * (not the list's 404): the Sales detail panel shows a clear "not
 * available for your branch/role" message for it, and the distinction
 * only arises for an id the caller typed or followed directly — the
 * scoped list never offers them the row in the first place.
 *
 * @returns {Promise<{ ok: true } | { ok: false, status: 403, error: string }>}
 */
async function orderDetailAccess(req, order) {
  const { scope, error, status } = await resolveReportScope(req, {});
  if (error) return { ok: false, status, error };
  if (scope.branchId && orderBranchIdOf(order) !== scope.branchId) {
    return {
      ok: false,
      status: 403,
      error: 'This sale belongs to another branch and is not available for your branch or role',
      code: 'order-out-of-scope',
    };
  }
  if (scope.staffId && orderStaffIdOf(order) !== scope.staffId) {
    return {
      ok: false,
      status: 403,
      error: 'This sale was recorded by another member of staff and is not available for your role',
      code: 'order-out-of-scope',
    };
  }
  return { ok: true };
}

const PAYMENT_METHODS = ['cash', 'transfer', 'pos'];

/**
 * Legacy (pre-Pass-A) orders have no payments[] legs, only the
 * paymentMethod display label ("Cash", "Transfer (GTBank)",
 * "POS (Terminal 1)", a bare "cash", …). These patterns read the method
 * back out of that label; a legacy split label matches its first method
 * only, which is the best the surviving data allows.
 */
const LEGACY_LABEL_PATTERNS = {
  cash: /cash/i,
  transfer: /transfer/i,
  pos: /\bpos\b/i,
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const emptySummary = () => ({
  revenue: 0,
  transactions: 0,
  averageBasket: 0,
  byPaymentMethod: [],
});

/**
 * Completed-sale totals for the Sales summary header, over the same
 * scope/branch/date/payment/search filter as the list (the status filter
 * is deliberately not applied: revenue always means completed sales).
 * The payment breakdown sums the recorded payments[] legs net of cash
 * change, falling back to the legacy label + order total when an order
 * has no legs, so the breakdown adds up to revenue.
 */
async function summariseOrders(filter) {
  const match = { ...filter, status: 'completed' };
  // Aggregation does not cast query strings the way find() does.
  for (const key of ['branchId', 'customerId', 'staffId']) {
    if (typeof match[key] === 'string' && mongoose.isValidObjectId(match[key])) {
      match[key] = new mongoose.Types.ObjectId(match[key]);
    }
  }
  const legacyMethod = {
    $switch: {
      branches: PAYMENT_METHODS.map((method) => ({
        case: {
          $regexMatch: {
            input: { $ifNull: ['$paymentMethod', ''] },
            regex: LEGACY_LABEL_PATTERNS[method],
          },
        },
        then: method,
      })),
      default: 'other',
    },
  };
  const [result] = await Order.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              revenue: { $sum: '$total' },
              transactions: { $sum: 1 },
            },
          },
        ],
        byMethod: [
          {
            $project: {
              legs: {
                $cond: [
                  { $gt: [{ $size: { $ifNull: ['$payments', []] } }, 0] },
                  {
                    $map: {
                      input: '$payments',
                      as: 'payment',
                      in: {
                        method: '$$payment.method',
                        // Cash handed back as change is not revenue.
                        amount: {
                          $subtract: [
                            '$$payment.amount',
                            { $ifNull: ['$$payment.changeDue', 0] },
                          ],
                        },
                      },
                    },
                  },
                  [{ method: legacyMethod, amount: '$total' }],
                ],
              },
            },
          },
          { $unwind: '$legs' },
          {
            $group: {
              _id: '$legs.method',
              amount: { $sum: '$legs.amount' },
              legs: { $sum: 1 },
            },
          },
          { $sort: { amount: -1 } },
        ],
      },
    },
  ]);

  const totals = result?.totals?.[0];
  const revenue = round2(totals?.revenue ?? 0);
  const transactions = totals?.transactions ?? 0;
  return {
    revenue,
    transactions,
    averageBasket: transactions > 0 ? round2(revenue / transactions) : 0,
    byPaymentMethod: (result?.byMethod ?? []).map((row) => ({
      method: row._id,
      amount: round2(row.amount),
      legs: row.legs,
    })),
  };
}

export async function getOrders(req, res) {
  try {
    const { status, branchId, customerId, staffId, startDate, endDate, paymentMethod, search } = req.query;
    const wantSummary = req.query.summary === '1' || req.query.summary === 'true';

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    if (paymentMethod && paymentMethod !== 'all' && !PAYMENT_METHODS.includes(paymentMethod)) {
      res.status(400).json({ error: `paymentMethod must be one of: ${PAYMENT_METHODS.join(', ')}` });
      return;
    }

    const scopeBranchId = await resolveOrderScopeBranchId(req);

    // A branch-scoped caller explicitly asking for another branch (e.g.
    // the Branch Details panel for a branch they do not belong to) gets an
    // empty list — never that branch's sales, and never their own sales
    // mislabelled as the other branch's.
    if (
      scopeBranchId &&
      branchId &&
      branchId !== 'all' &&
      String(branchId) !== scopeBranchId
    ) {
      res.json({
        orders: [],
        pagination: paginationMeta(pagination, 0),
        ...(wantSummary ? { summary: emptySummary() } : {}),
      });
      return;
    }

    const filter = {};

    if (status && status !== 'all') {
      filter.status = status;
    }

    // Branch scoping wins over the query: scoped callers are pinned to
    // their branch; any-branch callers may narrow to one location (the
    // "all" sentinel guard keeps a UI value from being cast to an
    // ObjectId and rejecting the request).
    if (scopeBranchId) {
      filter.branchId = scopeBranchId;
    } else if (branchId && branchId !== 'all') {
      filter.branchId = branchId;
    }

    // Powers the Purchase History panel on a customer record.
    if (customerId && customerId !== 'all') {
      filter.customerId = customerId;
    }

    // Staff dimension (Reports + Sales): the seller of record. Scope is
    // enforced by resolveReportScope — a scoped staff member is forced to
    // themselves whatever they ask for, a branch login to staff of its
    // branch, and an any-branch caller may name any seller (or all). The
    // same filter feeds the summary, so revenue/transactions match the
    // listed sales. Unknown staff ids 404; a branch+staff pair that
    // disagrees 400s (see reportScope.service.js for the rulebook).
    const reportScope = await resolveReportScope(req, { branchId, staffId });
    if (reportScope.error) {
      res.status(reportScope.status).json({ error: reportScope.error });
      return;
    }
    if (reportScope.scope.staffId) {
      filter.staffId = reportScope.scope.staffId;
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

    // Payment-method and search each need an $or; combine them under $and
    // so neither clobbers the other.
    const andConditions = [];
    if (paymentMethod && paymentMethod !== 'all') {
      andConditions.push({
        $or: [
          { 'payments.method': paymentMethod },
          // Legacy orders: no legs recorded, read the method off the label.
          {
            $and: [
              { $or: [{ payments: { $exists: false } }, { payments: { $size: 0 } }] },
              { paymentMethod: LEGACY_LABEL_PATTERNS[paymentMethod] },
            ],
          },
        ],
      });
    }
    const term = typeof search === 'string' ? search.trim().slice(0, 100) : '';
    if (term) {
      const pattern = new RegExp(escapeRegExp(term), 'i');
      const matchingCustomers = await Customer.find({ name: pattern })
        .select('_id')
        .limit(50)
        .lean();
      andConditions.push({
        $or: [
          { orderNumber: pattern },
          { 'items.productName': pattern },
          ...(matchingCustomers.length > 0
            ? [{ customerId: { $in: matchingCustomers.map((c) => c._id) } }]
            : []),
        ],
      });
    }
    if (andConditions.length > 0) {
      filter.$and = andConditions;
    }

    const [orders, total, summary] = await Promise.all([
      Order.find(filter)
        .populate('staffId', 'name')
        .populate('customerId', 'name')
        .populate('branchId', 'name')
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Order.countDocuments(filter),
      wantSummary ? summariseOrders(filter) : Promise.resolve(undefined),
    ]);

    res.json({
      orders,
      pagination: paginationMeta(pagination, total),
      // The scope actually applied (branch/staff, forced or chosen), so
      // the UI can label the report with what it really shows — a scoped
      // caller whose filter was overridden sees the enforced scope here,
      // not the filter they asked for.
      scope: reportScope.scope,
      ...(wantSummary ? { summary } : {}),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get orders error', message: 'Failed to get orders' });
  }
}

/**
 * Pass A — sale money integrity.
 *
 * The till sends only intent: productId + quantity per line, customer,
 * branch, staff attribution, the approved discount request (if any),
 * whether tax is on, structured payment lines, and an idempotency key. Every money
 * figure (unit prices, subtotal, tax, discount, total, customer spend) is
 * recomputed here from real product prices and store Settings, in kobo.
 * Client-sent unitPrice/subtotal/tax/total/discount amounts are ignored.
 *
 * Tax semantics (Settings → Tax Settings: rate + "Selling prices include
 * tax", i.e. `settings.tax.includedInPrice`):
 *  - Included in price: the customer pays the selling price; tax is NEVER
 *    added on top and can never be waived at the till. The tax portion
 *    inside the taxable lines, taxable × rate/(100+rate) in kobo, is
 *    extracted and recorded on the order (with rate + included flag
 *    snapshotted) so the receipt can show the ex-tax subtotal and the
 *    "Tax (rate% included)" amount. The POS tax toggle is disabled in
 *    this mode and `taxEnabled` intent is ignored either way.
 *  - Not included: the POS tax toggle starts OFF, so the default sale has
 *    no tax (recorded/shown as ₦0). Switching it on (`taxEnabled: true`)
 *    adds tax on top of the taxable lines at the store rate. That is a
 *    deviation from the shop's configured default, so it needs the
 *    `pos:discount` permission, judged against the server tax amount.
 *  - Discount interaction (both modes): a discount is a percentage of
 *    the tax-inclusive gross (selling subtotal when tax is included,
 *    subtotal + added tax when it is not) and does not change the
 *    recorded tax amount. Receipt identity, included mode:
 *    (subtotal − tax) + tax − discount = total; excluded mode:
 *    subtotal + tax − discount = total. The till mirrors this in kobo.
 *  - Discounts are by approved request only (see
 *    discountRequests.controller.js): a sale discounts only when the
 *    payload names an approved, unexpired, unused discount request for
 *    this branch, and the rate applied is the REQUEST's rate — never the
 *    store rate, never a client figure. A discount intent without a
 *    request id is a 400; the request is spent (marked used) on the
 *    order once the order is saved. The store discount rate in Settings
 *    is only the suggested rate prefilled on a request.
 */

const toKobo = (naira) => Math.round(Number(naira) * 100);
const fromKobo = (kobo) => kobo / 100;
const formatNaira = (naira) =>
  `₦${Number(naira).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function paymentLabel(payments, changeDue) {
  const part = (p) => {
    if (p.method === 'cash') return `Cash ${formatNaira(p.amount)}`;
    if (p.method === 'transfer') return `Transfer (${p.bankName}) ${formatNaira(p.amount)}`;
    return `POS (${p.terminalName}) ${formatNaira(p.amount)}`;
  };
  if (payments.length === 1) {
    const p = payments[0];
    if (p.method === 'cash') return changeDue > 0 ? `Cash · Change ${formatNaira(changeDue)}` : 'Cash';
    if (p.method === 'transfer') return `Transfer (${p.bankName})`;
    return `POS (${p.terminalName})`;
  }
  return `Split: ${payments.map(part).join(' + ')}${changeDue > 0 ? ` · Change ${formatNaira(changeDue)}` : ''}`;
}

/**
 * Canonical fingerprint of one checkout payload, for idempotency-key reuse
 * detection. Money intent only — client money fields are excluded because
 * the server ignores them, so a retry that merely re-rounds them is still
 * the same sale.
 */
function checkoutFingerprint({ lines, payments, customerId, branchId, staffId, applyDiscount, discountRequestId, taxEnabled }) {
  const canonical = JSON.stringify({
    items: [...lines]
      .map((l) => [String(l.productId), l.size || '', l.quantity])
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
    payments: payments.map((p) => [
      p.method, toKobo(p.amount), p.bankId || '', p.terminalId || '', p.reference || '',
    ]),
    customerId: customerId ? String(customerId) : '',
    branchId: branchId ? String(branchId) : '',
    staffId: staffId ? String(staffId) : '',
    applyDiscount: Boolean(applyDiscount),
    // The approval being spent is part of the sale's identity: a retry
    // with the same request replays the original order, a retry naming a
    // different request is a 409 (same key, different payload).
    discountRequestId: discountRequestId ? String(discountRequestId) : '',
    taxEnabled: Boolean(taxEnabled),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

async function populateOrder(order) {
  await order.populate([
    { path: 'staffId', select: 'name' },
    { path: 'customerId', select: 'name email' },
    { path: 'branchId', select: 'name' },
  ]);
  return order;
}

export async function createOrder(req, res) {
  // Compensation state, tracked outside the try so any failure after the
  // first write can undo exactly what was done — see the catch block.
  const deducted = [];
  let customerCredited = false;
  let orderSaved = false;
  let serverTotal = 0;
  let idempotencyConflict = false;
  let cleanKey;
  let fingerprint;

  try {
    const body = req.body ?? {};
    const { items, customerId, branchId, staffId, notes } = body;

    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Order must have at least one item' });
      return;
    }

    // Every sale needs a customer: the till requires one before checkout
    // (and the staff picker cannot complete a sale without one), so a
    // walk-in sale with no customer is rejected here too — an old or
    // third-party client that omits customerId gets a clear 400 instead
    // of an unattributed order. The existence check below still applies.
    if (!customerId) {
      res.status(400).json({
        error: 'Select or add a customer before completing a sale — every sale needs a customer',
      });
      return;
    }

    // Lines: productId + positive-integer quantity + optional size.
    // Duplicate lines merge by product AND size (two sizes of one product
    // are distinct stock rows) so stock, pricing and the stored order agree.
    const quantityByProductSize = new Map();
    for (const item of items) {
      const quantity = parsePositiveInteger(item?.quantity);
      const size = normalizeSizeInput(item?.size);
      if (!item?.productId || quantity === null || size === null) {
        res.status(400).json({
          error: 'Each item needs a productId, a positive integer quantity and, for sized products, a size',
        });
        return;
      }
      const id = String(item.productId);
      const key = `${id}|${size}`;
      const existing = quantityByProductSize.get(key);
      if (existing) existing.quantity += quantity;
      else quantityByProductSize.set(key, { productId: id, size, quantity });
    }
    const requestedLines = [...quantityByProductSize.values()];

    // Discount/tax intent. Explicit booleans are the contract; legacy
    // discount/discountRate fields are read as intent only (their amounts
    // are never trusted) so an old till still gets gated correctly. Tax is
    // OFF unless explicitly switched on: `taxEnabled: true` only has an
    // effect when selling prices exclude tax (see header). A legacy
    // client-sent `tax` amount is money, not intent, and is ignored.
    //
    // Discounts are by approved request only: any discount intent without
    // a `discountRequestId` is rejected here, before any pricing — the
    // request itself is validated below (approved, this branch, unexpired,
    // unused) and its rate is what gets applied.
    const discountRequestId =
      typeof body.discountRequestId === 'string' && body.discountRequestId.trim()
        ? body.discountRequestId.trim()
        : undefined;
    const applyDiscount =
      body.applyDiscount === true ||
      Number(body.discount) > 0 ||
      Number(body.discountRate) > 0 ||
      Boolean(discountRequestId);
    if (applyDiscount && !discountRequestId) {
      res.status(400).json({
        error:
          'Discount needs an approved request — ask a super admin or admin to approve it first, then complete the sale with that approval',
      });
      return;
    }
    const taxEnabledIntent = body.taxEnabled === true;

    // Payment lines shape (amounts validated against the server total below).
    if (!Array.isArray(body.payments) || body.payments.length === 0) {
      res.status(400).json({
        error: 'payments is required: send one line per payment method with method and amount',
      });
      return;
    }
    const rawPayments = [];
    for (const [index, payment] of body.payments.entries()) {
      const method = payment?.method;
      const amount = Number(payment?.amount);
      if (!['cash', 'transfer', 'pos'].includes(method) || !Number.isFinite(amount) || toKobo(amount) <= 0) {
        res.status(400).json({
          error: `Payment line ${index + 1}: method must be cash, transfer or pos with an amount greater than ₦0`,
        });
        return;
      }
      const reference =
        typeof payment.reference === 'string' ? payment.reference.trim().slice(0, 100) : undefined;
      rawPayments.push({
        method,
        amount: fromKobo(toKobo(amount)),
        bankId: typeof payment.bankId === 'string' ? payment.bankId.trim() : undefined,
        terminalId: typeof payment.terminalId === 'string' ? payment.terminalId.trim() : undefined,
        ...(reference ? { reference } : {}),
      });
    }

    // Idempotency key (same contract as transfers).
    const idempotencyKey = body.idempotencyKey || req.headers['idempotency-key'];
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
    cleanKey = idempotencyKey?.trim() || undefined;

    const callerPermissions = req.user.permissions || [];
    // A branch login is a shared till account, never the seller of record:
    // a sale under it must name a staff member of that branch (selected by
    // passcode in the picker). Other sessions may omit staffId and are
    // attributed to themselves, subject to the branch check below.
    if (req.user.role === 'branch' && !staffId) {
      res.status(403).json({
        error: 'Select a staff member of this branch to complete the sale — the branch login cannot sell by itself',
      });
      return;
    }
    const attributedStaffId = staffId || req.user.userId;

    const sourceBranchId = branchId || (await getHeadOfficeId());
    const sourceBranch = await Branch.findById(sourceBranchId).select('name type').lean();
    if (!sourceBranch) {
      res.status(400).json({ error: `Branch ${sourceBranchId} not found` });
      return;
    }

    // Location lock (unchanged): without pos:any-branch, sell only from the
    // branch on the caller's staff record; PIN attribution cannot widen it.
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

    // Store settings drive tax and which payment methods exist (the
    // store discount rate plays no part in a sale any more — the rate
    // comes from the approved discount request, validated below).
    // Loaded before the idempotency fingerprint so the fingerprint carries
    // the *effective* tax intent: in included-in-price mode the toggle is
    // meaningless, so a retry with it flipped is still the same sale.
    const store = await Store.findOne().select('name settings').lean();
    const taxSettings = store?.settings?.tax ?? {};
    const taxRate = Number.isFinite(Number(taxSettings.rate)) ? Number(taxSettings.rate) : 8.25;
    const taxIncluded = taxSettings.includedInPrice === true;
    const payConfig = presentPaymentMethods(store?.settings?.paymentMethods);

    fingerprint = checkoutFingerprint({
      lines: requestedLines,
      payments: rawPayments,
      customerId,
      branchId: sourceBranchId,
      staffId: attributedStaffId,
      applyDiscount,
      discountRequestId,
      taxEnabled: !taxIncluded && taxEnabledIntent,
    });

    // Idempotent replay: return the original order without touching stock
    // or customer totals again. Same key + different payload is a 409.
    if (cleanKey) {
      const existing = await Order.findOne({ idempotencyKey: cleanKey });
      if (existing) {
        if (existing.idempotencyFingerprint && existing.idempotencyFingerprint !== fingerprint) {
          res.status(409).json({ error: 'idempotencyKey was already used for a different order' });
          return;
        }
        res.status(200).json({ order: await populateOrder(existing), idempotentReplay: true });
        return;
      }
    }

    // Discount request validation — after the idempotent-replay return
    // above, so retrying an already-recorded sale returns the original
    // order even though its request is now spent. A sale discounts only
    // on an approved request for THIS branch that has not expired (1
    // hour from approval) and has not been used on another order; the
    // request's rate is the rate applied, and the request is spent on
    // the order once the order is saved (see the write pass).
    let approvedDiscountRequest = null;
    let effectiveDiscountRate = 0;
    if (applyDiscount) {
      if (!mongoose.isValidObjectId(discountRequestId)) {
        res.status(400).json({ error: 'discountRequestId is not a valid discount request' });
        return;
      }
      approvedDiscountRequest = await DiscountRequest.findById(discountRequestId);
      if (!approvedDiscountRequest) {
        res.status(400).json({ error: 'Discount request not found — request a new discount' });
        return;
      }
      if (String(approvedDiscountRequest.branchId) !== String(sourceBranchId)) {
        res.status(400).json({
          error: 'This discount was approved for another branch — request a new discount at this branch',
        });
        return;
      }
      if (approvedDiscountRequest.status === 'pending') {
        res.status(400).json({
          error: 'Discount is still waiting for approval — ask a super admin or admin to approve it first',
        });
        return;
      }
      if (approvedDiscountRequest.status === 'rejected') {
        res.status(400).json({
          error: `Discount was rejected${approvedDiscountRequest.decisionNote ? ` — ${approvedDiscountRequest.decisionNote}` : ''}. Request a new discount if one is still needed`,
        });
        return;
      }
      if (approvedDiscountRequest.status === 'cancelled') {
        res.status(400).json({ error: 'Discount request was cancelled — request a new discount' });
        return;
      }
      if (approvedDiscountRequest.status === 'used') {
        res.status(400).json({ error: 'This discount approval was already used on another sale — request a new discount' });
        return;
      }
      if (
        approvedDiscountRequest.expiresAt &&
        new Date(approvedDiscountRequest.expiresAt).getTime() <= Date.now()
      ) {
        res.status(400).json({ error: 'Discount approval expired — request a new discount' });
        return;
      }
      effectiveDiscountRate = approvedDiscountRequest.requestedRate;
    }

    // Attribution: only staff assigned to the selling branch can sell
    // there. The attributed person must be active, must not be a branch
    // login, and must work at this branch (legacy null branch = head
    // office). This runs after the idempotent-replay return above so a
    // retry of an already-recorded sale still returns the original order
    // even if the staff member has since moved branch.
    if (!mongoose.isValidObjectId(attributedStaffId)) {
      res.status(400).json({ error: 'staffId is not a valid staff member' });
      return;
    }
    const attributedStaff = await Staff.findById(attributedStaffId)
      .select('name role status branchId')
      .lean();
    if (!attributedStaff || attributedStaff.status !== 'active') {
      res.status(400).json({ error: 'The selected staff member is not active' });
      return;
    }
    if (attributedStaff.role === 'branch') {
      res.status(403).json({
        error: 'The branch login cannot be the seller — select a staff member of this branch',
      });
      return;
    }
    const attributedBranchId = attributedStaff.branchId
      ? String(attributedStaff.branchId)
      : String(await getHeadOfficeId());
    if (attributedBranchId !== String(sourceBranchId)) {
      res.status(403).json({
        error: `${attributedStaff.name} does not work at ${sourceBranch.name} — only staff assigned to this branch can sell here`,
      });
      return;
    }

    // Clock gate: the attributed seller must be clocked in AT THIS BRANCH
    // today (open record, opened today, ≤16h — see clockGate.service.js).
    // Everyone, no exceptions: a super admin/manager attributed to
    // themselves clocks themselves in first; a branch-login till picks a
    // clocked-in staff member (the picker offers Clock In with their
    // passcode when they are not). Clocking in at another branch, or a
    // stale open record from yesterday/>16h, does not count.
    //
    // Placement matters: this is AFTER the idempotent-replay return above,
    // so retrying an already-recorded sale returns the original order even
    // if the seller has since clocked out. It is checked again just before
    // the write pass, so clocking out mid-checkout cannot slip a sale
    // through on a stale check.
    const ensureSellerClockedIn = async () => {
      const gate = await checkClockGate({
        staffId: attributedStaffId,
        staffName: attributedStaff.name,
        branchId: sourceBranchId,
        branchName: sourceBranch.name,
        action: 'completing this sale',
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error, code: gate.code, clock: gate.clock });
        return false;
      }
      return true;
    };
    if (!(await ensureSellerClockedIn())) return;

    // VALIDATION + PRICING PASS — no writes. Products are loaded server-side;
    // unknown/inactive products are rejected, prices come from the database.
    const lines = [];
    let subtotalKobo = 0;
    let taxableKobo = 0;
    for (const requested of requestedLines) {
      const product = await Product.findById(requested.productId).select('name price taxable isActive sizeStocks sex').lean();
      if (!product) {
        res.status(400).json({ error: `Product ${requested.productId} not found` });
        return;
      }
      if (product.isActive === false) {
        res.status(400).json({ error: `${product.name} is inactive and cannot be sold` });
        return;
      }
      // Sized product (sizeStocks non-empty): a size from its list is
      // required and stock lives on that size's row. Unsized product: a
      // size is a client bug — reject rather than booking phantom stock.
      const sizes = (product.sizeStocks || []).map((entry) => String(entry.size));
      if (sizes.length > 0 && !sizes.includes(requested.size)) {
        res.status(400).json({
          error: requested.size
            ? `${product.name} has no size "${requested.size}" — choose one of: ${sizes.join(', ')}`
            : `${product.name} is sold by size — choose a size (${sizes.join(', ')})`,
        });
        return;
      }
      if (sizes.length === 0 && requested.size) {
        res.status(400).json({
          error: `${product.name} is not sold by size — remove the size "${requested.size}"`,
        });
        return;
      }
      const available = await getLocationStock(product._id, sourceBranchId, requested.size);
      if (available < requested.quantity) {
        res.status(400).json({
          error: `Insufficient stock for ${sizedLabel(product.name, requested.size)} at ${sourceBranch.name}: ${available} available, ${requested.quantity} requested`,
        });
        return;
      }
      const unitPriceKobo = toKobo(product.price);
      const lineKobo = unitPriceKobo * requested.quantity;
      subtotalKobo += lineKobo;
      if (product.taxable !== false) taxableKobo += lineKobo;
      lines.push({
        productId: product._id,
        productName: product.name,
        size: requested.size,
        sex: product.sex || '',
        quantity: requested.quantity,
        unitPrice: fromKobo(unitPriceKobo),
        totalPrice: fromKobo(lineKobo),
        locationId: sourceBranchId,
      });
    }

    if (customerId) {
      const customer = await Customer.findById(customerId).select('_id').lean();
      if (!customer) {
        res.status(400).json({ error: 'Customer not found' });
        return;
      }
    }

    // Server money, in kobo (see the tax semantics in the header comment).
    // Included-in-price always extracts and records the tax portion of the
    // taxable lines and never changes what the customer pays, whatever
    // `taxEnabled` says; excluded prices add tax on top only when the till
    // explicitly switched it on. Discount is the APPROVED REQUEST's rate
    // on the tax-inclusive gross and leaves the recorded tax untouched.
    const taxKobo =
      taxRate > 0 && taxableKobo > 0
        ? taxIncluded
          ? Math.round(taxableKobo * (taxRate / (100 + taxRate)))
          : taxEnabledIntent
            ? Math.round(taxableKobo * (taxRate / 100))
            : 0
        : 0;
    const grossKobo = taxIncluded ? subtotalKobo : subtotalKobo + taxKobo;
    const discountKobo = applyDiscount ? Math.round(grossKobo * (effectiveDiscountRate / 100)) : 0;
    const totalKobo = grossKobo - discountKobo;
    serverTotal = fromKobo(totalKobo);

    // Manager gate, judged against server amounts: switching tax on when
    // selling prices exclude it (deviating from the shop's configured
    // no-tax default) needs pos:discount on the signed-in user (PIN
    // attribution cannot confer it). Discounts are NOT gated here any
    // more — they are gated by the approved request validated above, and
    // no permission can switch one on without it. In included-in-price
    // mode there is no tax deviation to gate: the tax portion is always
    // recorded and the total never moves.
    const taxSwitchedOn = !taxIncluded && taxEnabledIntent && taxKobo > 0;
    if (taxSwitchedOn && !callerPermissions.includes('pos:discount')) {
      res.status(403).json({
        error: 'Insufficient permissions — adding tax at the POS requires pos:discount',
      });
      return;
    }

    // PAYMENTS PASS — validated against the server total, in kobo, in order
    // against the shrinking remaining balance (duplicate lines to the same
    // bank/terminal are summed). Transfer/POS never overpay and must name a
    // currently-enabled configured bank/terminal; names are snapshotted from
    // Settings, never from the client. Only a final cash line may overpay,
    // the excess being change due.
    const payments = [];
    let paidKobo = 0;
    let changeKobo = 0;
    for (const [index, raw] of rawPayments.entries()) {
      const amountKobo = toKobo(raw.amount);
      const remainingBeforeKobo = totalKobo - paidKobo;
      const label = `Payment line ${index + 1} (${raw.method})`;
      const payment = { method: raw.method, amount: raw.amount, changeDue: 0 };
      if (raw.reference) payment.reference = raw.reference;

      if (raw.method === 'cash' && !payConfig.cash) {
        res.status(400).json({ error: `${label}: cash payments are turned off in Settings → Payment Methods` });
        return;
      }
      if (raw.method === 'transfer') {
        if (!payConfig.transfer.enabled) {
          res.status(400).json({ error: `${label}: bank transfer is turned off in Settings → Payment Methods` });
          return;
        }
        const bank = payConfig.transfer.banks.find((b) => b.id === raw.bankId && b.enabled);
        if (!bank) {
          res.status(400).json({ error: `${label}: choose a configured, enabled bank account for the transfer` });
          return;
        }
        payment.bankId = bank.id;
        payment.bankName = bank.bankName;
      }
      if (raw.method === 'pos') {
        if (!payConfig.pos.enabled) {
          res.status(400).json({ error: `${label}: POS machine payment is turned off in Settings → Payment Methods` });
          return;
        }
        const terminal = payConfig.pos.terminals.find((t) => t.id === raw.terminalId && t.enabled);
        if (!terminal) {
          res.status(400).json({ error: `${label}: choose a configured, enabled POS terminal` });
          return;
        }
        payment.terminalId = terminal.id;
        payment.terminalName = terminal.name;
      }

      if (remainingBeforeKobo <= 0) {
        res.status(400).json({ error: `${label}: the sale is already fully paid — remove this line` });
        return;
      }
      if (amountKobo > remainingBeforeKobo) {
        if (raw.method !== 'cash') {
          res.status(400).json({
            error: `${label}: ${formatNaira(raw.amount)} is more than the ${formatNaira(fromKobo(remainingBeforeKobo))} still remaining. Transfer/POS lines can never exceed the remaining balance.`,
          });
          return;
        }
        if (index !== rawPayments.length - 1) {
          res.status(400).json({
            error: `${label}: cash can only overpay (for change) as the final payment line`,
          });
          return;
        }
        changeKobo = amountKobo - remainingBeforeKobo;
        payment.changeDue = fromKobo(changeKobo);
      }
      paidKobo += amountKobo;
      payments.push(payment);
    }
    if (paidKobo - changeKobo !== totalKobo) {
      const remainingKobo = totalKobo - (paidKobo - changeKobo);
      res.status(400).json({
        error: `Payments do not cover the sale total: ${formatNaira(fromKobo(Math.abs(remainingKobo)))} ${remainingKobo > 0 ? 'still remaining' : 'overpaid'}`,
      });
      return;
    }

    // Clock gate, re-checked at the last moment before any write: if the
    // seller clocked out while this checkout was being priced/paid, the
    // sale stops here with nothing deducted.
    if (!(await ensureSellerClockedIn())) return;

    // WRITE PASS — conditional atomic decrements + compensating rollback
    // (no Mongoose transaction: standalone in-memory Mongo has no replica
    // set; see previous behaviour, unchanged).
    for (const line of lines) {
      await adjustLocationStock(line.productId, sourceBranchId, -line.quantity, { size: line.size });
      deducted.push(line);
    }

    if (customerId) {
      const credited = await Customer.updateOne(
        { _id: customerId },
        {
          $inc: { visitCount: 1, totalSpent: serverTotal },
          $set: { lastVisit: new Date() },
        }
      );
      customerCredited = credited.matchedCount > 0;
      // A legacy customer with no home branch attaches to the branch that
      // first serves them; an existing home branch is never overwritten.
      if (customerCredited) {
        await Customer.updateOne(
          { _id: customerId, $or: [{ branchId: null }, { branchId: { $exists: false } }] },
          { $set: { branchId: sourceBranchId } }
        );
      }
    }

    const order = new Order({
      orderNumber: generateOrderNumber(),
      items: lines,
      subtotal: fromKobo(subtotalKobo),
      tax: fromKobo(taxKobo),
      // Snapshot for reprints: the rate/mode that produced `tax`, so a
      // later Settings change cannot rewrite this receipt.
      taxRate,
      taxIncluded,
      discount: fromKobo(discountKobo),
      discountRate: applyDiscount ? effectiveDiscountRate : 0,
      // The approval this sale spent (null when no discount).
      discountRequestId: approvedDiscountRequest ? approvedDiscountRequest._id : undefined,
      total: serverTotal,
      paymentMethod: paymentLabel(payments, fromKobo(changeKobo)),
      payments,
      changeDue: fromKobo(changeKobo),
      ...(cleanKey ? { idempotencyKey: cleanKey, idempotencyFingerprint: fingerprint } : {}),
      customerId,
      staffId: attributedStaffId,
      branchId: sourceBranchId,
      notes: typeof notes === 'string' ? notes.slice(0, 1000) : undefined,
    });

    // orderNumber collisions retry with a fresh number. An idempotency-key
    // collision means a concurrent submit of the same checkout won the race:
    // compensate this attempt's writes (catch block), then return the winner.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await order.save();
        orderSaved = true;
        break;
      } catch (error) {
        if (error?.code === 11000 && error?.keyPattern?.idempotencyKey && cleanKey) {
          idempotencyConflict = true;
          throw error;
        }
        if (error?.code === 11000 && attempt < 4) {
          order.orderNumber = generateOrderNumber();
          continue;
        }
        throw error;
      }
    }

    // Spend the discount approval on this order, now that the order is
    // saved: the same approval can never discount a second sale. This
    // runs after the save so a failed save never burns an approval, and
    // a concurrent duplicate submit replays the original order (above)
    // instead of reaching here at all.
    if (approvedDiscountRequest) {
      await DiscountRequest.updateOne(
        { _id: approvedDiscountRequest._id, status: 'approved' },
        { $set: { status: 'used', usedByOrderId: order._id } }
      );
    }

    // Movement log: if it fails after a verified retry the sale still stands
    // (now safely retryable by the client under its idempotency key, which
    // returns this order instead of duplicating it).
    const warnings = [];
    try {
      await recordMovementsReliably(
        lines.map((line) => ({
          productId: line.productId,
          branchId: sourceBranchId,
          size: line.size,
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

    // Accounting: post the sale journal (Debit Cash/Bank/POS, Credit Sales
    // Income + Tax Payable, Debit COGS / Credit Inventory). Best-effort
    // like the movement log — a journal failure must never lose a sale;
    // the backfill endpoint re-posts any sale journal that is missing.
    try {
      await postSaleJournalForOrder(order);
    } catch (error) {
      console.error(
        `❌ Accounting journal failed for order ${order.orderNumber} (${order._id}):`,
        error.message
      );
      warnings.push(
        'Sale saved, but the accounting journal could not be posted. ' +
        'Run the Accounting backfill to post it.'
      );
    }

    // Activity log: the seller of record, order ref and total. An
    // idempotent replay returns earlier and never reaches here, so a
    // retried sale is not logged twice.
    await logActivity({
      req,
      actorId: attributedStaffId,
      actorName: attributedStaff?.name,
      actorRole: attributedStaff?.role,
      branchId: sourceBranchId,
      type: 'sale.completed',
      summary: `${attributedStaff?.name || req.user.name} completed sale ${order.orderNumber} (${order.total})`,
      entityType: 'order',
      entityId: order._id,
      entityRef: order.orderNumber,
      metadata: {
        total: order.total,
        itemCount: order.items?.length,
        paymentMethod: order.paymentMethod,
        ...(String(attributedStaffId) !== String(req.user.userId)
          ? { viaName: req.user.name, viaRole: req.user.role }
          : {}),
      },
    });

    // Notify the branch admins / super admins about the sale.
    // Best-effort (notifySaleCompleted never throws) and after the
    // order is saved, so a notification failure can never lose a sale
    // and the till never waits on it. The seller never notifies
    // themselves. Each admin gets the sale the way they asked for it
    // (see notificationPreference.model.js): immediate mode gets one
    // message per sale, digest mode gets the hourly summary instead,
    // and a large sale always comes straight away. `paymentLabel` is
    // the same server label the receipt uses; the total is the
    // server-computed total, not a client figure.
    await notifySaleCompleted({
      branchId: sourceBranchId,
      branchName: sourceBranch.name,
      order,
      sellerId: attributedStaffId,
      sellerName: attributedStaff?.name || req.user.name,
      paymentLabel: order.paymentMethod || 'sale',
    });

    res.status(201).json({ order: await populateOrder(order), ...(warnings.length > 0 ? { warnings } : {}) });
  } catch (error) {
    // Compensation: undo every write that landed before the failure, using
    // the server total for the customer reversal.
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
            { $inc: { visitCount: -1, totalSpent: -serverTotal } }
          );
        } catch (compensationError) {
          console.error(
            '❌ Order creation failed AND customer compensation failed:',
            compensationError.message
          );
        }
      }
    }

    if (idempotencyConflict && cleanKey) {
      const winner = await Order.findOne({ idempotencyKey: cleanKey });
      if (winner) {
        if (winner.idempotencyFingerprint && winner.idempotencyFingerprint !== fingerprint) {
          res.status(409).json({ error: 'idempotencyKey was already used for a different order' });
          return;
        }
        res.status(200).json({ order: await populateOrder(winner), idempotentReplay: true });
        return;
      }
    }

    if (error instanceof InsufficientStockError) {
      res.status(409).json({ error: error.message });
      return;
    }
    respondWithError(res, error, { context: 'Create order error', message: 'Failed to create order' });
  }
}

/**
 * Email a receipt for an existing order (manual send from the till/orders).
 * Never affects the sale: any failure here is reported to the caller and the
 * order stands exactly as it was. Recipient is an explicitly provided valid
 * email, otherwise the customer's email on file.
 */
export async function emailOrderReceipt(req, res) {
  try {
    const { orderId } = req.params;
    const provided = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (provided && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(provided)) {
      res.status(400).json({ error: 'Enter a valid email address for the receipt' });
      return;
    }

    const order = await Order.findById(orderId)
      .populate('staffId', 'name')
      .populate('customerId', 'name email')
      .populate('branchId', 'name');
    if (!order || !(await orderVisibleTo(req, order))) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const recipient = provided || order.customerId?.email || '';
    if (!recipient) {
      res.status(400).json({
        error: 'This customer has no email address on file — add one or enter an email to send the receipt to',
      });
      return;
    }

    if (!isEmailConfigured()) {
      res.status(503).json({
        error: 'Email is not set up on the server yet (RESEND_API_KEY is not configured) — print the receipt instead',
      });
      return;
    }

    const store = await Store.findOne().select('name settings.tax').lean();
    try {
      await sendReceiptEmail({
        to: recipient,
        storeName: store?.name || 'My Store',
        order,
        // The order's own tax snapshot wins; current Settings are only a
        // fallback for orders placed before the snapshot existed.
        taxRate: order.taxRate ?? store?.settings?.tax?.rate,
        taxIncluded: order.taxIncluded ?? (store?.settings?.tax?.includedInPrice === true),
        // Display-only: the emailed receipt follows the same setting as
        // the printed one. Older stores without the field keep showing tax.
        showTax: store?.settings?.tax?.showOnReceiptAndCheckout ?? true,
      });
    } catch (mailError) {
      console.error(`Receipt email failed for order ${order.orderNumber}:`, mailError.message);
      res.status(502).json({
        error: 'The receipt email could not be sent. The sale is unaffected — print the receipt instead.',
      });
      return;
    }

    order.receiptEmailedAt = new Date();
    order.receiptEmailRecipient = recipient;
    await order.save();

    res.json({
      message: `Receipt emailed to ${recipient}`,
      recipient,
      emailedAt: order.receiptEmailedAt,
      order,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Email receipt error', message: 'Failed to email receipt' });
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

    // Detail is scoped by the Reports rulebook (branch + staff), not just
    // the branch: a scoped staff member opening a colleague's sale gets a
    // 403 the detail panel can explain, instead of a blank panel.
    const access = await orderDetailAccess(req, order);
    if (!access.ok) {
      res.status(access.status).json({ error: access.error, code: access.code });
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
    // Refund/cancel is branch-scoped too: without pos:any-branch a caller
    // cannot reverse another branch's sale by id (same 404 as getOrder).
    if (!existing || !(await orderVisibleTo(req, existing))) {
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

    // Clock gate for reversals — the same rule as selling, applied to the
    // actor. A refund (and a cancellation, which reverses stock/customer
    // credit in exactly the same way) may only be processed by someone
    // clocked in at the order's branch today; the original seller being
    // clocked in does not count, and neither does clocking in elsewhere or
    // a stale open record. Completing a pending order is not gated: it
    // moves no money or stock back.
    //
    // There is no passcode attribution on this endpoint — the actor is the
    // signed-in user — so a branch login (which never clocks in, and holds
    // no orders:manage by default) cannot refund/cancel: a clocked-in
    // manager/admin must sign in and do it. Legacy orders with no branch
    // recorded accept a valid clock-in at any branch.
    //
    // Checked after the transition validation above, so re-applying
    // refunded/cancelled still 409s as already-done even after clock-out.
    if (RESTOCKING_STATUSES.has(status)) {
      const action = status === 'refunded' ? 'processing this refund' : 'cancelling this sale';
      if (req.user?.role === 'branch') {
        res.status(403).json({
          error:
            `The branch login cannot ${status === 'refunded' ? 'process refunds' : 'cancel sales'} — ` +
            `a staff member clocked in at this branch must sign in and do it`,
          code: 'branch-login-cannot-refund',
        });
        return;
      }
      const gate = await checkClockGate({
        staffId: req.user?.userId,
        staffName: req.user?.name,
        branchId: orderBranchIdOf(existing) || undefined,
        action,
      });
      if (!gate.ok) {
        res.status(gate.status).json({ error: gate.error, code: gate.code, clock: gate.clock });
        return;
      }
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
        failures.map((failure) => `${failure.productId}|${failure.branchId}|${failure.size || ''}`)
      );

      // Log only what actually came back. A movement row for units that
      // never returned would make the ledger lie in the opposite direction.
      const restoredLines = order.items.filter((item) => {
        const branchId = item.locationId || fallbackBranch;
        return branchId && !failedKeys.has(`${item.productId}|${branchId}|${item.size || ''}`);
      });
      try {
        await recordMovementsReliably(
          restoredLines.map((item) => ({
            productId: item.productId,
            branchId: item.locationId || fallbackBranch,
            size: item.size || '',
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

    // Accounting: a refund/cancel reverses the sale journal (every line
    // swaps debit/credit, so P&L, tax owed and cash unwind exactly); a
    // pending order completing posts its sale journal for the first time.
    // Best-effort like the movement log — the status change stands and
    // the backfill re-posts any missing journal.
    const accountingWarnings = [];
    try {
      if (RESTOCKING_STATUSES.has(status)) {
        await postReversalJournalForOrder(order, { type: status, actorId: req.user?.userId });
      } else if (status === 'completed' && previousStatus === 'pending') {
        await postSaleJournalForOrder(order);
      }
    } catch (error) {
      console.error(
        `❌ Accounting journal failed for order ${order.orderNumber} (${order._id}):`,
        error.message
      );
      accountingWarnings.push(
        'Order status saved, but the accounting journal could not be posted. ' +
        'Run the Accounting backfill to post it.'
      );
    }

    await logActivity({
      req,
      branchId: order.branchId?._id || order.branchId,
      branchName: order.branchId?.name,
      type:
        status === 'refunded'
          ? 'order.refunded'
          : status === 'cancelled'
            ? 'order.cancelled'
            : 'order.status_changed',
      summary: `${req.user.name} marked order ${order.orderNumber} ${status} (${order.total})`,
      entityType: 'order',
      entityId: order._id,
      entityRef: order.orderNumber,
      metadata: { total: order.total, previousStatus, status },
    });

    // A refund / cancellation is a reversal worth telling the branch
    // admins about — its own notification, not a "sale" one. Best-effort
    // and after the status change stands. The actor never notifies
    // themselves.
    if (RESTOCKING_STATUSES.has(status)) {
      const branchName = order.branchId?.name || 'the branch';
      await notifyBranchAdmins(
        order.branchId?._id || order.branchId,
        {
          type: status === 'refunded' ? 'order.refunded' : 'order.cancelled',
          title:
            status === 'refunded'
              ? `Refund of ${formatNaira(order.total)} (${order.orderNumber})`
              : `Sale cancelled — ${formatNaira(order.total)} (${order.orderNumber})`,
          body:
            status === 'refunded'
              ? `${req.user.name} refunded ${formatNaira(order.total)} at ${branchName} (order ${order.orderNumber}, originally sold by ${order.staffId?.name || 'a staff member'})`
              : `${req.user.name} cancelled sale ${order.orderNumber} at ${branchName} (${formatNaira(order.total)})`,
          link: '/dashboard?section=orders',
          entityType: 'order',
          entityId: String(order._id),
        },
        { excludeStaffId: req.user?.userId }
      );
    }

    res.json({ order, ...(accountingWarnings.length > 0 ? { warnings: accountingWarnings } : {}) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update order status error', message: 'Failed to update order status' });
  }
}
