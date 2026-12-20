import mongoose from 'mongoose';
import { Account } from '../models/account.model.js';
import { JournalEntry } from '../models/journalEntry.model.js';
import { Expense } from '../models/expense.model.js';
import { Order } from '../models/order.model.js';
import { Product } from '../models/product.model.js';
import { Stock } from '../models/stock.model.js';
import { Store } from '../models/store.model.js';
import { presentPaymentMethods } from '../controllers/store.controller.js';

/** Money is stored with at most 2 decimals to avoid float noise. */
export const round2 = (value) => Math.round(Number(value) * 100) / 100;

export const CODES = {
  CASH: '1000',
  BANK_UNALLOCATED: '1019',
  POS_UNALLOCATED: '1029',
  INVENTORY: '1100',
  TAX_PAYABLE: '2000',
  EQUITY: '3000',
  SALES_INCOME: '4000',
  COGS: '5000',
};

/** Expense accounts: code -> default name. */
export const EXPENSE_ACCOUNTS = [
  { code: '6000', name: 'Rent' },
  { code: '6010', name: 'Salaries' },
  { code: '6020', name: 'Transport' },
  { code: '6030', name: 'Packaging' },
  { code: '6040', name: 'Utilities' },
  { code: '6090', name: 'Other Expenses' },
];

const BASE_ACCOUNTS = [
  { code: CODES.CASH, name: 'Cash', type: 'asset', category: 'payment', isSystem: true },
  { code: CODES.BANK_UNALLOCATED, name: 'Bank — Unallocated', type: 'asset', category: 'payment', isSystem: true },
  { code: CODES.POS_UNALLOCATED, name: 'POS Terminal — Unallocated', type: 'asset', category: 'payment', isSystem: true },
  { code: CODES.INVENTORY, name: 'Inventory', type: 'asset', category: 'inventory', isSystem: true },
  { code: CODES.TAX_PAYABLE, name: 'Tax Payable', type: 'liability', category: 'tax', isSystem: true },
  { code: CODES.EQUITY, name: "Owner's Equity / Opening Balance", type: 'equity', category: 'equity', isSystem: true },
  { code: CODES.SALES_INCOME, name: 'Sales Income', type: 'income', category: 'income', isSystem: true },
  { code: CODES.COGS, name: 'Cost of Goods Sold', type: 'expense', category: 'cogs', isSystem: true },
  ...EXPENSE_ACCOUNTS.map((a) => ({ ...a, type: 'expense', category: 'expense', isSystem: true })),
];

export const bankAccountCode = (bankId) => `1010:${bankId}`;
export const posAccountCode = (terminalId) => `1020:${terminalId}`;
export const isExpenseAccountCode = (code) =>
  EXPENSE_ACCOUNTS.some((a) => a.code === code);
export const isPaymentAccountCode = (code) =>
  code === CODES.CASH ||
  code === CODES.BANK_UNALLOCATED ||
  code === CODES.POS_UNALLOCATED ||
  code.startsWith('1010:') ||
  code.startsWith('1020:');

/**
 * Seeds the chart of accounts on first use. Idempotent: base accounts are
 * upserted by code with `$setOnInsert` (a renamed account keeps its name),
 * and one Bank account per enabled configured bank / one POS account per
 * enabled configured terminal is created the same way. Re-running after a
 * bank/terminal is added in Settings picks the new account up.
 */
export async function ensureChartOfAccounts() {
  for (const account of BASE_ACCOUNTS) {
    await Account.updateOne(
      { code: account.code },
      { $setOnInsert: account },
      { upsert: true }
    );
  }
  const store = await Store.findOne().select('settings.paymentMethods').lean();
  const payConfig = presentPaymentMethods(store?.settings?.paymentMethods);
  for (const bank of payConfig.transfer.banks) {
    if (!bank.enabled) continue;
    await Account.updateOne(
      { code: bankAccountCode(bank.id) },
      {
        $setOnInsert: {
          code: bankAccountCode(bank.id),
          name: bank.bankName,
          type: 'asset',
          category: 'payment',
          refId: bank.id,
          isSystem: false,
        },
      },
      { upsert: true }
    );
  }
  for (const terminal of payConfig.pos.terminals) {
    if (!terminal.enabled) continue;
    await Account.updateOne(
      { code: posAccountCode(terminal.id) },
      {
        $setOnInsert: {
          code: posAccountCode(terminal.id),
          name: terminal.name,
          type: 'asset',
          category: 'payment',
          refId: terminal.id,
          isSystem: false,
        },
      },
      { upsert: true }
    );
  }
  return Account.find().sort({ code: 1 }).lean();
}

function generateEntryNumber() {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `JE-${dateStr}-${random}`;
}

/** Payment-account code for one recorded payment leg. */
function paymentAccountFor(leg) {
  if (leg.method === 'cash') return { code: CODES.CASH, method: 'cash' };
  if (leg.method === 'transfer') {
    return {
      code: leg.bankId ? bankAccountCode(leg.bankId) : CODES.BANK_UNALLOCATED,
      method: 'transfer',
      bankId: leg.bankId,
    };
  }
  return {
    code: leg.terminalId ? posAccountCode(leg.terminalId) : CODES.POS_UNALLOCATED,
    method: 'pos',
    terminalId: leg.terminalId,
  };
}

/**
 * Legacy (pre-Pass-A) orders have no payments[] legs, only the
 * paymentMethod display label. Read the method back out of the label;
 * without a bank/terminal id the leg books to the Unallocated account
 * for that method so the journal stays balanced and honest about what
 * is unknown, instead of inventing a bank.
 */
function legacyLegs(order) {
  const label = order.paymentMethod || '';
  if (/transfer/i.test(label)) return [{ method: 'transfer', amount: order.total }];
  if (/\bpos\b/i.test(label)) return [{ method: 'pos', amount: order.total }];
  return [{ method: 'cash', amount: order.total }];
}

async function accountNameMap(codes) {
  const accounts = await Account.find({ code: { $in: [...new Set(codes)] } })
    .select('code name')
    .lean();
  return new Map(accounts.map((a) => [a.code, a.name]));
}

/** COGS at sale time: product costPrice snapshot per line. */
async function costLinesFor(items) {
  const ids = [...new Set(items.map((i) => String(i.productId)))];
  const products = await Product.find({ _id: { $in: ids } })
    .select('_id costPrice')
    .lean();
  const costById = new Map(products.map((p) => [String(p._id), Number(p.costPrice) || 0]));
  return items.map((item) => {
    const unitCost = costById.get(String(item.productId)) ?? 0;
    return {
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitCost: round2(unitCost),
      totalCost: round2(unitCost * item.quantity),
    };
  });
}

function totalCostOf(costLines) {
  return round2(costLines.reduce((sum, line) => sum + (line.totalCost || 0), 0));
}

/**
 * The sale journal, from an order as stored (sale/tax logic itself is
 * untouched — this only reads the server-computed figures):
 *
 *   Debit  Cash / Bank:<bank> / POS:<terminal>  (each payment leg, net of
 *          cash change handed back)
 *   Debit  Cost of Goods Sold                   (Σ qty × costPrice)
 *   Credit Sales Income                         (total − tax: the ex-tax
 *          revenue, net of discount, in both tax modes — the receipt
 *          identity total = revenue + tax holds either way)
 *   Credit Tax Payable                          (order.tax, extracted when
 *          prices include tax, added on top otherwise)
 *   Credit Inventory                            (same as COGS)
 *
 * Balanced by construction: debits = total + COGS, credits =
 * (total − tax) + tax + COGS. Zero-amount lines are omitted; a sale with
 * no cost prices books no COGS/Inventory lines at all.
 */
export function buildSaleLines({ order, legs, costLines, names }) {
  const lines = [];
  for (const leg of legs) {
    const net = round2(leg.amount - (leg.changeDue || 0));
    if (net <= 0) continue;
    const account = paymentAccountFor(leg);
    lines.push({
      accountCode: account.code,
      accountName: names.get(account.code) || account.code,
      debit: net,
      credit: 0,
      method: account.method,
      ...(account.bankId ? { bankId: account.bankId } : {}),
      ...(account.terminalId ? { terminalId: account.terminalId } : {}),
    });
  }
  const cogs = totalCostOf(costLines);
  if (cogs > 0) {
    lines.push({
      accountCode: CODES.COGS,
      accountName: names.get(CODES.COGS) || 'Cost of Goods Sold',
      debit: cogs,
      credit: 0,
    });
  }
  const revenue = round2(order.total - (order.tax || 0));
  if (revenue !== 0) {
    lines.push({
      accountCode: CODES.SALES_INCOME,
      accountName: names.get(CODES.SALES_INCOME) || 'Sales Income',
      debit: 0,
      credit: revenue,
    });
  }
  const tax = round2(order.tax || 0);
  if (tax !== 0) {
    lines.push({
      accountCode: CODES.TAX_PAYABLE,
      accountName: names.get(CODES.TAX_PAYABLE) || 'Tax Payable',
      debit: 0,
      credit: tax,
    });
  }
  if (cogs > 0) {
    lines.push({
      accountCode: CODES.INVENTORY,
      accountName: names.get(CODES.INVENTORY) || 'Inventory',
      debit: 0,
      credit: cogs,
    });
  }
  return lines;
}

/**
 * Posts the sale journal for a completed order. Idempotent: an existing
 * sale journal for the order is returned untouched, so retries and the
 * backfill can never double-book a sale. Returns null for orders that
 * are not completed sales (pending/cancelled/refunded book nothing here;
 * refunds/cancels go through postReversalJournalForOrder).
 */
export async function postSaleJournalForOrder(order) {
  if (!order || order.status !== 'completed') return null;
  await ensureChartOfAccounts();
  const existing = await JournalEntry.findOne({
    sourceType: 'order',
    sourceId: order._id,
    type: 'sale',
  }).lean();
  if (existing) return existing;

  const legs = order.payments?.length > 0 ? order.payments : legacyLegs(order);
  const costLines = await costLinesFor(order.items || []);
  const codes = [
    ...legs.map((leg) => paymentAccountFor(leg).code),
    CODES.COGS, CODES.SALES_INCOME, CODES.TAX_PAYABLE, CODES.INVENTORY,
  ];
  const names = await accountNameMap(codes);
  const lines = buildSaleLines({ order, legs, costLines, names });

  const entry = new JournalEntry({
    entryNumber: generateEntryNumber(),
    date: order.createdAt || new Date(),
    type: 'sale',
    sourceType: 'order',
    sourceId: order._id,
    orderNumber: order.orderNumber,
    memo: `Sale ${order.orderNumber}`,
    branchId: order.branchId,
    staffId: order.staffId,
    recordedBy: order.staffId,
    lines,
    costLines,
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await entry.save();
      return entry.toObject();
    } catch (error) {
      if (error?.code === 11000) {
        // A concurrent post won the race (or the entry number collided):
        // the sale journal now exists — return it, never a duplicate.
        const winner = await JournalEntry.findOne({
          sourceType: 'order',
          sourceId: order._id,
          type: 'sale',
        }).lean();
        if (winner) return winner;
        entry.entryNumber = generateEntryNumber();
        continue;
      }
      throw error;
    }
  }
  return entry.toObject();
}

/**
 * Reverses a sale: every line swaps debit/credit, so the P&L, tax owed
 * and cash/bank summaries all unwind exactly. The original sale journal
 * keeps its lines (immutable) and is only flagged reversed. COGS uses the
 * sale journal's own cost snapshot, so a refund restores inventory at
 * the cost booked at sale time even if costPrice has since changed.
 * Idempotent per order + reversal type.
 */
export async function postReversalJournalForOrder(order, { type, actorId } = {}) {
  const reversalType = type === 'cancel' ? 'cancel' : 'refund';
  if (!order || !['refunded', 'cancelled'].includes(order.status)) return null;
  await ensureChartOfAccounts();
  const existing = await JournalEntry.findOne({
    sourceType: 'order',
    sourceId: order._id,
    type: reversalType,
  }).lean();
  if (existing) return existing;

  const original = await JournalEntry.findOne({
    sourceType: 'order',
    sourceId: order._id,
    type: 'sale',
  }).lean();

  let lines;
  let costLines = [];
  if (original) {
    lines = original.lines.map((line) => ({
      accountCode: line.accountCode,
      accountName: line.accountName,
      debit: line.credit,
      credit: line.debit,
      ...(line.method ? { method: line.method } : {}),
      ...(line.bankId ? { bankId: line.bankId } : {}),
      ...(line.terminalId ? { terminalId: line.terminalId } : {}),
    }));
    costLines = original.costLines || [];
  } else {
    // No sale journal (e.g. the order predates accounting and the
    // backfill has not run): build the reversal from the order itself,
    // using today's cost prices — the backfill normally prevents this.
    const legs = order.payments?.length > 0 ? order.payments : legacyLegs(order);
    costLines = await costLinesFor(order.items || []);
    const codes = [
      ...legs.map((leg) => paymentAccountFor(leg).code),
      CODES.COGS, CODES.SALES_INCOME, CODES.TAX_PAYABLE, CODES.INVENTORY,
    ];
    const names = await accountNameMap(codes);
    const saleLines = buildSaleLines({ order, legs, costLines, names });
    lines = saleLines.map((line) => ({
      ...line,
      debit: line.credit,
      credit: line.debit,
    }));
  }

  const entry = new JournalEntry({
    entryNumber: generateEntryNumber(),
    date: order.updatedAt || new Date(),
    type: reversalType,
    sourceType: 'order',
    sourceId: order._id,
    orderNumber: order.orderNumber,
    memo: `${reversalType === 'refund' ? 'Refund' : 'Cancellation'} of sale ${order.orderNumber}`,
    branchId: order.branchId,
    staffId: order.staffId,
    recordedBy: actorId ? new mongoose.Types.ObjectId(actorId) : order.staffId,
    lines,
    costLines,
    reverses: original?._id,
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await entry.save();
      break;
    } catch (error) {
      if (error?.code === 11000) {
        const winner = await JournalEntry.findOne({
          sourceType: 'order',
          sourceId: order._id,
          type: reversalType,
        }).lean();
        if (winner) return winner;
        entry.entryNumber = generateEntryNumber();
        continue;
      }
      throw error;
    }
  }
  if (original) {
    await JournalEntry.updateOne(
      { _id: original._id },
      { $set: { isReversed: true, reversedBy: entry._id } }
    );
  }
  return entry.toObject();
}

/**
 * Reverses any posted entry (manual correction). The reversal mirrors the
 * original's lines; the original is flagged, its lines untouched.
 * Returns null when the entry is already reversed.
 */
export async function reverseJournalEntry(entryId, { actorId, memo } = {}) {
  const original = await JournalEntry.findById(entryId).lean();
  if (!original) return { status: 404, error: 'Journal entry not found' };
  if (original.isReversed) return { status: 409, error: 'Journal entry is already reversed' };
  const existing = await JournalEntry.findOne({
    sourceType: 'journal',
    sourceId: original._id,
    type: 'reversal',
  }).lean();
  if (existing) return { status: 409, error: 'A reversal already exists for this entry' };

  const entry = new JournalEntry({
    entryNumber: generateEntryNumber(),
    date: new Date(),
    type: 'reversal',
    sourceType: 'journal',
    sourceId: original._id,
    orderNumber: original.orderNumber,
    memo: memo || `Reversal of ${original.entryNumber}`,
    branchId: original.branchId,
    staffId: original.staffId,
    recordedBy: actorId ? new mongoose.Types.ObjectId(actorId) : original.recordedBy,
    lines: original.lines.map((line) => ({
      accountCode: line.accountCode,
      accountName: line.accountName,
      debit: line.credit,
      credit: line.debit,
      ...(line.method ? { method: line.method } : {}),
      ...(line.bankId ? { bankId: line.bankId } : {}),
      ...(line.terminalId ? { terminalId: line.terminalId } : {}),
    })),
    costLines: original.costLines || [],
    reverses: original._id,
  });
  await entry.save();
  await JournalEntry.updateOne(
    { _id: original._id },
    { $set: { isReversed: true, reversedBy: entry._id } }
  );
  return { entry: entry.toObject() };
}

/**
 * Backfill: posts journals for every existing order, oldest first.
 * Completed orders get a sale journal; refunded/cancelled orders get
 * the sale journal plus its reversal, so history nets to zero exactly
 * as if accounting had been on from day one. Idempotent — every post
 * is a find-first, and the unique (sourceType, sourceId, type) index
 * is the backstop — so re-running (or the lazy first-read backfill) is
 * a no-op for orders already posted. COGS for old orders uses the
 * product's *current* costPrice: the cost at sale time was never
 * recorded on the order, so this is the honest approximation available.
 */
export async function backfillJournals() {
  await ensureChartOfAccounts();
  const orders = await Order.find({ status: { $in: ['completed', 'refunded', 'cancelled'] } })
    .sort({ createdAt: 1 })
    .lean();
  let salesPosted = 0;
  let reversalsPosted = 0;
  let skipped = 0;
  for (const order of orders) {
    // A refunded/cancelled order's sale journal must exist before its
    // reversal can mirror it, so post the sale first even though the
    // order is no longer completed.
    const sale = await JournalEntry.findOne({
      sourceType: 'order',
      sourceId: order._id,
      type: 'sale',
    }).lean();
    if (!sale) {
      const posted = await postSaleJournalForOrder({ ...order, status: 'completed' });
      if (posted) salesPosted += 1;
      else skipped += 1;
    } else {
      skipped += 1;
    }
    if (order.status === 'refunded' || order.status === 'cancelled') {
      const revType = order.status === 'refunded' ? 'refund' : 'cancel';
      const hadReversal = await JournalEntry.findOne({
        sourceType: 'order',
        sourceId: order._id,
        type: revType,
      }).lean();
      const reversal = await postReversalJournalForOrder(order, {});
      if (reversal && !hadReversal) reversalsPosted += 1;
    }
  }
  return { salesPosted, reversalsPosted, skipped, orders: orders.length };
}

/** Lazy first-use backfill: runs once any journal exists check fails. */
let backfillInFlight = null;
export async function ensureBackfilled() {
  const count = await JournalEntry.countDocuments();
  if (count > 0) return { alreadyBackfilled: true };
  if (!backfillInFlight) {
    backfillInFlight = backfillJournals().finally(() => {
      backfillInFlight = null;
    });
  }
  return backfillInFlight;
}

/** Shared date + scope match for journal-based reports. */
export function journalMatch({ scope, startDate, endDate }) {
  const match = {};
  if (scope?.branchId) match.branchId = new mongoose.Types.ObjectId(scope.branchId);
  if (scope?.staffId) match.staffId = new mongoose.Types.ObjectId(scope.staffId);
  if (startDate || endDate) {
    match.date = {};
    if (startDate) match.date.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      // A bare date means the whole day, not midnight.
      if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) end.setDate(end.getDate() + 1);
      match.date.$lt = end;
    }
  }
  return match;
}

/**
 * Profit & loss, derived purely from the journal (expenses post journal
 * entries too, so there is one source of truth): revenue is net Sales
 * Income credits, COGS net debits, expenses net debits per expense
 * account. A staff filter applies to the journal's staffId — sales by
 * that seller, expenses recorded by that staff member.
 */
export async function computeProfitLoss({ scope, startDate, endDate }) {
  const match = journalMatch({ scope, startDate, endDate });
  const rows = await JournalEntry.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.accountCode',
        name: { $first: '$lines.accountName' },
        debits: { $sum: '$lines.debit' },
        credits: { $sum: '$lines.credit' },
      },
    },
  ]);
  const byCode = new Map((rows || []).map((r) => [r._id, r]));
  const net = (code, direction) => {
    const row = byCode.get(code);
    if (!row) return 0;
    return round2(direction === 'credit' ? row.credits - row.debits : row.debits - row.credits);
  };
  const revenue = net(CODES.SALES_INCOME, 'credit');
  const cogs = net(CODES.COGS, 'debit');
  const grossProfit = round2(revenue - cogs);
  const expenses = EXPENSE_ACCOUNTS.map((account) => ({
    code: account.code,
    name: byCode.get(account.code)?.name || account.name,
    amount: net(account.code, 'debit'),
  })).filter((e) => e.amount !== 0);
  const totalExpenses = round2(expenses.reduce((sum, e) => sum + e.amount, 0));
  const netProfit = round2(grossProfit - totalExpenses);
  const taxOwed = net(CODES.TAX_PAYABLE, 'credit');
  const saleCount = await JournalEntry.countDocuments({ ...match, type: 'sale' });
  return {
    revenue, cogs, grossProfit, expenses, totalExpenses, netProfit, taxOwed, saleCount,
  };
}

/** Tax owed = tax collected on sales minus tax on refunds/cancels, in scope/period. */
export async function computeTax({ scope, startDate, endDate }) {
  const match = journalMatch({ scope, startDate, endDate });
  const [rows] = await JournalEntry.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    { $match: { 'lines.accountCode': CODES.TAX_PAYABLE } },
    {
      $group: {
        _id: null,
        collected: { $sum: '$lines.credit' },
        refunded: { $sum: '$lines.debit' },
      },
    },
  ]);
  const collected = round2(rows?.collected ?? 0);
  const refunded = round2(rows?.refunded ?? 0);
  // Per-branch split for any-branch callers (scope.branchId unset).
  let byBranch = [];
  if (!scope?.branchId) {
    const branchRows = await JournalEntry.aggregate([
      { $match: match },
      { $unwind: '$lines' },
      { $match: { 'lines.accountCode': CODES.TAX_PAYABLE } },
      {
        $group: {
          _id: '$branchId',
          collected: { $sum: '$lines.credit' },
          refunded: { $sum: '$lines.debit' },
        },
      },
      { $lookup: { from: 'branches', localField: '_id', foreignField: '_id', as: 'branch' } },
      { $unwind: { path: '$branch', preserveNullAndEmptyArrays: true } },
    ]);
    byBranch = branchRows.map((row) => ({
      branchId: row._id ? String(row._id) : null,
      branchName: row.branch?.name || 'No branch',
      collected: round2(row.collected),
      refunded: round2(row.refunded),
      owed: round2(row.collected - row.refunded),
    }));
  }
  return { collected, refunded, owed: round2(collected - refunded), byBranch };
}

/**
 * Cash & bank: per payment account, money in (debits) and out (credits)
 * in the period, plus the all-time balance (cumulative net debits) so
 * the screen can show what should physically be in the drawer / bank
 * account, not just this period's movement.
 */
export async function computeCashBank({ scope, startDate, endDate }) {
  const match = journalMatch({ scope, startDate, endDate });
  const periodRows = await JournalEntry.aggregate([
    { $match: match },
    { $unwind: '$lines' },
    {
      $group: {
        _id: { code: '$lines.accountCode', name: '$lines.accountName' },
        inAmount: { $sum: '$lines.debit' },
        outAmount: { $sum: '$lines.credit' },
      },
    },
  ]);
  const allTimeMatch = {};
  if (scope?.branchId) allTimeMatch.branchId = new mongoose.Types.ObjectId(scope.branchId);
  if (scope?.staffId) allTimeMatch.staffId = new mongoose.Types.ObjectId(scope.staffId);
  const allTimeRows = await JournalEntry.aggregate([
    { $match: allTimeMatch },
    { $unwind: '$lines' },
    {
      $group: {
        _id: '$lines.accountCode',
        balance: { $sum: { $subtract: ['$lines.debit', '$lines.credit'] } },
      },
    },
  ]);
  const allTime = new Map(allTimeRows.map((r) => [r._id, round2(r.balance)]));
  const accounts = await Account.find({ category: 'payment' }).sort({ code: 1 }).lean();
  const period = new Map(periodRows.map((r) => [r._id.code, r]));
  return accounts.map((account) => {
    const row = period.get(account.code);
    return {
      code: account.code,
      name: account.name,
      inAmount: round2(row?.inAmount ?? 0),
      outAmount: round2(row?.outAmount ?? 0),
      net: round2((row?.inAmount ?? 0) - (row?.outAmount ?? 0)),
      balance: allTime.get(account.code) ?? 0,
    };
  }).filter((a) => a.inAmount !== 0 || a.outAmount !== 0 || a.balance !== 0);
}

/**
 * Inventory value at cost (and at retail) from Stock rows × product
 * costPrice / price. Stock rows carry no seller, so there is no staff
 * split here — the UI says so rather than inventing one.
 */
export async function computeInventoryValue({ scope }) {
  const match = {};
  if (scope?.branchId) match.branchId = new mongoose.Types.ObjectId(scope.branchId);
  const rows = await Stock.aggregate([
    { $match: match },
    { $lookup: { from: 'products', localField: 'productId', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    {
      $group: {
        _id: '$branchId',
        units: { $sum: '$quantity' },
        costValue: { $sum: { $multiply: ['$quantity', { $ifNull: ['$product.costPrice', 0] }] } },
        retailValue: { $sum: { $multiply: ['$quantity', { $ifNull: ['$product.price', 0] }] } },
      },
    },
    { $lookup: { from: 'branches', localField: '_id', foreignField: '_id', as: 'branch' } },
    { $unwind: { path: '$branch', preserveNullAndEmptyArrays: true } },
  ]);
  return rows.map((row) => ({
    branchId: row._id ? String(row._id) : null,
    branchName: row.branch?.name || 'No branch',
    units: row.units,
    costValue: round2(row.costValue),
    retailValue: round2(row.retailValue),
  }));
}

/** Posts the expense journal: Debit expense account / Credit paid-from account. */
export async function postExpenseJournal(expense) {
  await ensureChartOfAccounts();
  const names = await accountNameMap([expense.category, expense.paidFrom]);
  const entry = new JournalEntry({
    entryNumber: generateEntryNumber(),
    date: expense.date,
    type: 'expense',
    sourceType: 'expense',
    sourceId: expense._id,
    memo: expense.description,
    branchId: expense.branchId,
    staffId: expense.recordedBy,
    recordedBy: expense.recordedBy,
    lines: [
      {
        accountCode: expense.category,
        accountName: names.get(expense.category) || expense.category,
        debit: round2(expense.amount),
        credit: 0,
      },
      {
        accountCode: expense.paidFrom,
        accountName: names.get(expense.paidFrom) || expense.paidFrom,
        debit: 0,
        credit: round2(expense.amount),
      },
    ],
  });
  await entry.save();
  return entry.toObject();
}

/** Reverses an expense's journal entry (edit/delete path). Returns the reversal or null. */
export async function reverseExpenseJournal(expense) {
  if (!expense?.journalEntryId) return null;
  const result = await reverseJournalEntry(expense.journalEntryId, {
    actorId: expense.recordedBy ? String(expense.recordedBy) : undefined,
    memo: `Reversal of expense "${expense.description}"`,
  });
  if (result.error) {
    // Already reversed (e.g. a double-submit): the reversal exists, so
    // the expense's money is already unwound — not an error here.
    if (result.status === 409) {
      return JournalEntry.findOne({
        sourceType: 'journal',
        sourceId: expense.journalEntryId,
        type: 'reversal',
      }).lean();
    }
    throw new Error(result.error);
  }
  return result.entry;
}
