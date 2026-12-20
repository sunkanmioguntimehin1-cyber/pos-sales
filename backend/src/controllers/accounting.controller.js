import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { Account } from '../models/account.model.js';
import { JournalEntry } from '../models/journalEntry.model.js';
import { Expense } from '../models/expense.model.js';
import { Branch } from '../models/branch.model.js';
import { resolveReportScope } from '../services/reportScope.service.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { logActivity } from '../services/activity.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import {
  round2,
  CODES,
  EXPENSE_ACCOUNTS,
  isExpenseAccountCode,
  isPaymentAccountCode,
  ensureChartOfAccounts,
  ensureBackfilled,
  backfillJournals,
  reverseJournalEntry,
  postExpenseJournal,
  reverseExpenseJournal,
  computeProfitLoss,
  computeTax,
  computeCashBank,
  computeInventoryValue,
  journalMatch,
} from '../services/accounting.service.js';

/**
 * Accounting — simple books inside pos-sales.
 *
 * Every money report reads the journal (posted automatically from sales
 * and expenses), so P&L / tax / cash & bank can never disagree with the
 * journal. Branch/staff scoping is the same rulebook as Reports
 * (reportScope.service.js): scope always wins over the query string.
 * Journal entries are immutable — corrections go through a reversing
 * entry, never an edit or delete.
 */

function scopeQuery(req) {
  return {
    branchId: typeof req.query.branchId === 'string' ? req.query.branchId : undefined,
    staffId: typeof req.query.staffId === 'string' ? req.query.staffId : undefined,
  };
}

function periodQuery(req) {
  return {
    startDate: typeof req.query.startDate === 'string' ? req.query.startDate : undefined,
    endDate: typeof req.query.endDate === 'string' ? req.query.endDate : undefined,
  };
}

/** Resolves the caller's scope and echoes it, exactly like getOrders. */
async function scoped(req, res) {
  const resolved = await resolveReportScope(req, scopeQuery(req));
  if (resolved.error) {
    res.status(resolved.status).json({ error: resolved.error });
    return null;
  }
  return resolved.scope;
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function sendCsv(res, filename, headers, rows) {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
}

async function sendXlsx(res, filename, sheets) {
  const workbook = new ExcelJS.Workbook();
  for (const { name, headers, rows } of sheets) {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow(headers);
    for (const row of rows) sheet.addRow(row);
    sheet.getRow(1).font = { bold: true };
    sheet.columns.forEach((column) => {
      column.width = 20;
    });
  }
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await workbook.xlsx.write(res);
  res.end();
}

function wantsXlsx(req) {
  return String(req.query.format || '').toLowerCase() === 'xlsx';
}

export async function getAccounts(req, res) {
  try {
    const accounts = await ensureChartOfAccounts();
    res.json({ accounts });
  } catch (error) {
    respondWithError(res, error, { context: 'Get chart of accounts error', message: 'Failed to get chart of accounts' });
  }
}

/** Rename an account only — codes, types and categories are structural. */
export async function updateAccount(req, res) {
  try {
    const { code } = req.params;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 120) {
      res.status(400).json({ error: 'Enter an account name (up to 120 characters)' });
      return;
    }
    const account = await Account.findOneAndUpdate(
      { code },
      { $set: { name } },
      { new: true }
    );
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    await logActivity({
      req,
      type: 'accounting.account_renamed',
      summary: `${req.user.name} renamed account ${code} to "${name}"`,
      entityType: 'account',
      entityId: account._id,
      entityRef: code,
    });
    res.json({ account });
  } catch (error) {
    respondWithError(res, error, { context: 'Rename account error', message: 'Failed to rename account' });
  }
}

/** Delete only an account with no journal entries — history must survive. */
export async function deleteAccount(req, res) {
  try {
    const { code } = req.params;
    const account = await Account.findOne({ code });
    if (!account) {
      res.status(404).json({ error: 'Account not found' });
      return;
    }
    if (account.isSystem) {
      res.status(400).json({ error: 'Base chart accounts cannot be deleted' });
      return;
    }
    const used = await JournalEntry.countDocuments({ 'lines.accountCode': code });
    if (used > 0) {
      res.status(409).json({
        error: `Account "${account.name}" has ${used} journal ${used === 1 ? 'entry' : 'entries'} and cannot be deleted`,
      });
      return;
    }
    await Account.deleteOne({ code });
    await logActivity({
      req,
      type: 'accounting.account_deleted',
      summary: `${req.user.name} deleted account ${code} ("${account.name}")`,
      entityType: 'account',
      entityId: account._id,
      entityRef: code,
    });
    res.json({ message: `Account "${account.name}" deleted` });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete account error', message: 'Failed to delete account' });
  }
}

export async function getJournal(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const { type } = req.query;
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const filter = journalMatch({ scope, startDate, endDate });
    if (type && type !== 'all') {
      if (!['sale', 'refund', 'cancel', 'expense', 'reversal'].includes(type)) {
        res.status(400).json({ error: 'type must be sale, refund, cancel, expense or reversal' });
        return;
      }
      filter.type = type;
    }
    const [entries, total] = await Promise.all([
      JournalEntry.find(filter)
        .populate('branchId', 'name')
        .populate('staffId', 'name')
        .sort({ date: -1, createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      JournalEntry.countDocuments(filter),
    ]);
    res.json({ entries, pagination: paginationMeta(pagination, total), scope });
  } catch (error) {
    respondWithError(res, error, { context: 'Get journal error', message: 'Failed to get journal' });
  }
}

export async function reverseJournal(req, res) {
  try {
    const result = await reverseJournalEntry(req.params.entryId, {
      actorId: req.user?.userId,
      memo: typeof req.body?.memo === 'string' ? req.body.memo.slice(0, 500) : undefined,
    });
    if (result.error) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    await logActivity({
      req,
      type: 'accounting.journal_reversed',
      summary: `${req.user.name} reversed journal entry ${result.entry.entryNumber}`,
      entityType: 'journalEntry',
      entityId: result.entry._id,
      entityRef: result.entry.entryNumber,
      metadata: { reverses: String(result.entry.reverses || '') },
    });
    res.json({ entry: result.entry });
  } catch (error) {
    respondWithError(res, error, { context: 'Reverse journal error', message: 'Failed to reverse journal entry' });
  }
}

export async function getProfitLoss(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const profitLoss = await computeProfitLoss({ scope, startDate, endDate });
    res.json({ profitLoss, scope, startDate: startDate || null, endDate: endDate || null });
  } catch (error) {
    respondWithError(res, error, { context: 'Get profit & loss error', message: 'Failed to get profit & loss' });
  }
}

export async function getTax(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const tax = await computeTax({ scope, startDate, endDate });
    res.json({ tax, scope, startDate: startDate || null, endDate: endDate || null });
  } catch (error) {
    respondWithError(res, error, { context: 'Get tax error', message: 'Failed to get tax owed' });
  }
}

export async function getCashBank(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const accounts = await computeCashBank({ scope, startDate, endDate });
    res.json({ accounts, scope, startDate: startDate || null, endDate: endDate || null });
  } catch (error) {
    respondWithError(res, error, { context: 'Get cash & bank error', message: 'Failed to get cash & bank summary' });
  }
}

export async function getInventoryValue(req, res) {
  try {
    const scope = await scoped(req, res);
    if (!scope) return;
    // Stock rows carry no seller, so a staff filter is meaningless here:
    // the branch dimension is the only one, and scope already forced it.
    const inventory = await computeInventoryValue({ scope: { branchId: scope.branchId } });
    res.json({
      inventory,
      scope,
      note: 'Inventory value is branch-level only — stock rows carry no seller, so it cannot be split by staff.',
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get inventory value error', message: 'Failed to get inventory value' });
  }
}

export async function runBackfill(req, res) {
  try {
    const result = await backfillJournals();
    await logActivity({
      req,
      type: 'accounting.backfill',
      summary: `${req.user.name} backfilled accounting journals (${result.salesPosted} sales, ${result.reversalsPosted} reversals, ${result.skipped} already posted)`,
      entityType: 'journalEntry',
      metadata: result,
    });
    res.json({ backfill: result });
  } catch (error) {
    respondWithError(res, error, { context: 'Backfill error', message: 'Failed to backfill journals' });
  }
}

function expenseFilter({ scope, startDate, endDate, category }) {
  const filter = {};
  if (scope?.branchId) filter.branchId = scope.branchId;
  if (scope?.staffId) filter.recordedBy = scope.staffId;
  if (category && category !== 'all') filter.category = category;
  if (startDate || endDate) {
    filter.date = {};
    if (startDate) filter.date.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) end.setDate(end.getDate() + 1);
      filter.date.$lt = end;
    }
  }
  return filter;
}

export async function listExpenses(req, res) {
  try {
    await ensureChartOfAccounts();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const filter = expenseFilter({
      scope,
      startDate,
      endDate,
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
    });
    const [expenses, total] = await Promise.all([
      Expense.find(filter)
        .populate('branchId', 'name')
        .populate('recordedBy', 'name')
        .sort({ date: -1, createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      Expense.countDocuments(filter),
    ]);
    const categories = EXPENSE_ACCOUNTS.map((a) => ({ code: a.code, name: a.name }));
    res.json({ expenses, pagination: paginationMeta(pagination, total), scope, categories });
  } catch (error) {
    respondWithError(res, error, { context: 'List expenses error', message: 'Failed to list expenses' });
  }
}

async function resolveExpenseBranch(req, branchId) {
  // expenses:manage holders without pos:any-branch record expenses only
  // for their own branch; any-branch callers may name a branch.
  const anyBranch = (req.user?.permissions || []).includes('pos:any-branch');
  if (anyBranch) {
    if (branchId) {
      const branch = await Branch.findById(branchId).select('_id').lean();
      if (!branch) return { status: 400, error: 'Branch not found' };
      return { branchId: String(branch._id) };
    }
    return { branchId: String(await getHeadOfficeId()) };
  }
  if (branchId && req.user?.branchId && String(branchId) !== req.user.branchId) {
    return { status: 403, error: 'You can only record expenses for your own branch' };
  }
  return { branchId: req.user?.branchId || String(await getHeadOfficeId()) };
}

function validateExpenseBody(body) {
  const date = body?.date ? new Date(body.date) : null;
  if (!date || Number.isNaN(date.getTime())) return { error: 'Enter a valid expense date' };
  if (!isExpenseAccountCode(body?.category)) {
    return { error: 'Choose an expense category from the chart of accounts' };
  }
  if (!isPaymentAccountCode(body?.paidFrom)) {
    return { error: 'Choose where the expense was paid from (Cash, a bank or a POS terminal)' };
  }
  const amount = Number(body?.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: 'Enter an amount greater than ₦0' };
  }
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  if (!description) return { error: 'Enter a description for the expense' };
  return {
    value: {
      date,
      category: body.category,
      paidFrom: body.paidFrom,
      amount: round2(amount),
      description: description.slice(0, 500),
      receiptNote: typeof body?.receiptNote === 'string' ? body.receiptNote.trim().slice(0, 500) : '',
    },
  };
}

export async function createExpense(req, res) {
  try {
    await ensureChartOfAccounts();
    const { error, value } = validateExpenseBody(req.body);
    if (error) {
      res.status(400).json({ error });
      return;
    }
    const resolved = await resolveExpenseBranch(req, req.body?.branchId);
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    // The paid-from account must exist (a bank/terminal removed from
    // Settings after its account was created still exists; an invented
    // code must not book money to nowhere).
    const paidFromAccount = await Account.findOne({ code: value.paidFrom }).lean();
    if (!paidFromAccount) {
      res.status(400).json({ error: 'That payment account does not exist in the chart of accounts' });
      return;
    }
    const expense = new Expense({
      ...value,
      branchId: resolved.branchId,
      recordedBy: req.user.userId,
      history: [{
        action: 'created',
        by: req.user.userId,
        byName: req.user.name,
        note: 'Expense recorded',
      }],
    });
    await expense.save();
    const journal = await postExpenseJournal(expense);
    expense.journalEntryId = journal._id;
    await expense.save();
    await logActivity({
      req,
      branchId: resolved.branchId,
      type: 'expense.created',
      summary: `${req.user.name} recorded a ${value.description} expense (${value.amount})`,
      entityType: 'expense',
      entityId: expense._id,
      metadata: { amount: value.amount, category: value.category, paidFrom: value.paidFrom },
    });
    res.status(201).json({ expense: expense.toObject() });
  } catch (error) {
    respondWithError(res, error, { context: 'Create expense error', message: 'Failed to record expense' });
  }
}

export async function updateExpense(req, res) {
  try {
    await ensureChartOfAccounts();
    const expense = await Expense.findById(req.params.expenseId);
    if (!expense) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    // Branch-scoped edit: without pos:any-branch you only touch your own
    // branch's expenses; a scoped staff member only their own records
    // (they hold no expenses:manage by default, so this is defence in depth).
    const anyBranch = (req.user?.permissions || []).includes('pos:any-branch');
    const ownBranch = req.user?.branchId || String(await getHeadOfficeId());
    if (!anyBranch && String(expense.branchId) !== ownBranch) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (!anyBranch && req.user.role !== 'branch' && String(expense.recordedBy) !== req.user.userId
      && !(req.user.permissions || []).includes('expenses:manage')) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    const { error, value } = validateExpenseBody({ ...expense.toObject(), ...req.body });
    if (error) {
      res.status(400).json({ error });
      return;
    }
    const moneyChanged =
      value.amount !== expense.amount ||
      value.category !== expense.category ||
      value.paidFrom !== expense.paidFrom ||
      value.date.getTime() !== new Date(expense.date).getTime();
    const changes = {};
    for (const key of ['date', 'category', 'paidFrom', 'amount', 'description', 'receiptNote']) {
      const before = key === 'date' ? new Date(expense[key]).toISOString().slice(0, 10) : expense[key];
      const after = key === 'date' ? value.date.toISOString().slice(0, 10) : value[key];
      if (String(before) !== String(after)) changes[key] = { from: before, to: after };
    }
    if (moneyChanged) {
      // The journal is never edited: reverse the old entry, post a new
      // one for the corrected figures, and point the expense at it.
      await reverseExpenseJournal(expense);
      Object.assign(expense, value);
      const journal = await postExpenseJournal(expense);
      expense.journalEntryId = journal._id;
    } else {
      Object.assign(expense, value);
    }
    expense.history.push({
      action: 'updated',
      by: req.user.userId,
      byName: req.user.name,
      note: moneyChanged
        ? 'Expense corrected — old journal entry reversed, new entry posted'
        : 'Expense details updated',
      changes,
    });
    await expense.save();
    await logActivity({
      req,
      branchId: expense.branchId,
      type: 'expense.updated',
      summary: `${req.user.name} updated expense "${expense.description}" (${expense.amount})`,
      entityType: 'expense',
      entityId: expense._id,
      metadata: { amount: expense.amount, changes },
    });
    res.json({ expense: expense.toObject() });
  } catch (error) {
    respondWithError(res, error, { context: 'Update expense error', message: 'Failed to update expense' });
  }
}

export async function deleteExpense(req, res) {
  try {
    const expense = await Expense.findById(req.params.expenseId);
    if (!expense) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    const anyBranch = (req.user?.permissions || []).includes('pos:any-branch');
    const ownBranch = req.user?.branchId || String(await getHeadOfficeId());
    if (!anyBranch && String(expense.branchId) !== ownBranch) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    const snapshot = expense.toObject();
    await reverseExpenseJournal(expense);
    await Expense.deleteOne({ _id: expense._id });
    await logActivity({
      req,
      branchId: snapshot.branchId,
      type: 'expense.deleted',
      summary: `${req.user.name} deleted expense "${snapshot.description}" (${snapshot.amount}) — journal entry reversed`,
      entityType: 'expense',
      entityId: snapshot._id,
      metadata: {
        amount: snapshot.amount,
        category: snapshot.category,
        paidFrom: snapshot.paidFrom,
        date: snapshot.date,
        description: snapshot.description,
      },
    });
    res.json({ message: 'Expense deleted — its journal entry was reversed' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete expense error', message: 'Failed to delete expense' });
  }
}

export async function exportProfitLoss(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const pl = await computeProfitLoss({ scope, startDate, endDate });
    const headers = ['Line', 'Amount (NGN)'];
    const rows = [
      ['Sales Income', pl.revenue],
      ['Cost of Goods Sold', -pl.cogs],
      ['Gross Profit', pl.grossProfit],
      ...pl.expenses.map((e) => [`Expense — ${e.name}`, -e.amount]),
      ['Total Expenses', -pl.totalExpenses],
      ['Net Profit', pl.netProfit],
      ['Tax Payable (in period)', pl.taxOwed],
      ['Completed sales', pl.saleCount],
    ];
    const stamp = new Date().toISOString().slice(0, 10);
    if (wantsXlsx(req)) {
      await sendXlsx(res, `profit-loss-${stamp}.xlsx`, [
        { name: 'Profit & Loss', headers, rows },
      ]);
      return;
    }
    sendCsv(res, `profit-loss-${stamp}.csv`, headers, rows);
  } catch (error) {
    respondWithError(res, error, { context: 'Export profit & loss error', message: 'Failed to export profit & loss' });
  }
}

export async function exportJournal(req, res) {
  try {
    await ensureChartOfAccounts();
    await ensureBackfilled();
    const scope = await scoped(req, res);
    if (!scope) return;
    const { startDate, endDate } = periodQuery(req);
    const filter = journalMatch({ scope, startDate, endDate });
    const entries = await JournalEntry.find(filter)
      .populate('branchId', 'name')
      .populate('staffId', 'name')
      .sort({ date: 1, createdAt: 1 })
      .lean();
    const headers = ['Entry', 'Date', 'Type', 'Order', 'Branch', 'Staff', 'Account', 'Debit (NGN)', 'Credit (NGN)', 'Memo'];
    const rows = [];
    for (const entry of entries) {
      for (const line of entry.lines) {
        rows.push([
          entry.entryNumber,
          new Date(entry.date).toISOString().slice(0, 10),
          entry.type,
          entry.orderNumber || '',
          entry.branchId?.name || '',
          entry.staffId?.name || '',
          `${line.accountCode} ${line.accountName}`,
          line.debit || 0,
          line.credit || 0,
          entry.memo || '',
        ]);
      }
    }
    const stamp = new Date().toISOString().slice(0, 10);
    if (wantsXlsx(req)) {
      await sendXlsx(res, `journal-${stamp}.xlsx`, [
        { name: 'Journal', headers, rows },
      ]);
      return;
    }
    sendCsv(res, `journal-${stamp}.csv`, headers, rows);
  } catch (error) {
    respondWithError(res, error, { context: 'Export journal error', message: 'Failed to export journal' });
  }
}
