import { Router } from 'express';
import {
  getAccounts, updateAccount, deleteAccount,
  getJournal, reverseJournal,
  getProfitLoss, getTax, getCashBank, getInventoryValue,
  runBackfill,
  listExpenses, createExpense, updateExpense, deleteExpense,
  exportProfitLoss, exportJournal,
} from '../controllers/accounting.controller.js';
import { authMiddleware, requirePermission } from '../middleware/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

// Chart of accounts: seeded on first use (see accounting.service.js).
router.get('/accounts', requirePermission('accounting:view'), getAccounts);
router.patch('/accounts/:code', requirePermission('accounting:manage'), updateAccount);
router.delete('/accounts/:code', requirePermission('accounting:manage'), deleteAccount);

// Journal: immutable once posted — corrections are reversing entries.
router.get('/journal', requirePermission('accounting:view'), getJournal);
router.post('/journal/:entryId/reverse', requirePermission('accounting:manage'), reverseJournal);

// Reports: P&L, tax owed, cash & bank, inventory value — all scoped
// server-side by reportScope (branch login: own branch; scoped staff:
// own sales/expenses; super admin: all).
router.get('/profit-loss', requirePermission('accounting:view'), getProfitLoss);
router.get('/tax', requirePermission('accounting:view'), getTax);
router.get('/cash-bank', requirePermission('accounting:view'), getCashBank);
router.get('/inventory-value', requirePermission('accounting:view'), getInventoryValue);

// Backfill: posts journals for existing orders, oldest first. Idempotent.
router.post('/backfill', requirePermission('accounting:manage'), runBackfill);

// Expenses: record/edit/delete with a journal entry + activity audit.
router.get('/expenses', requirePermission('accounting:view'), listExpenses);
router.post('/expenses', requirePermission('expenses:manage'), createExpense);
router.patch('/expenses/:expenseId', requirePermission('expenses:manage'), updateExpense);
router.delete('/expenses/:expenseId', requirePermission('expenses:manage'), deleteExpense);

// Exports: same scoping as the on-screen reports.
router.get('/export/profit-loss', requirePermission('accounting:view'), exportProfitLoss);
router.get('/export/journal', requirePermission('accounting:view'), exportJournal);

export default router;
