import api from './axios';

export interface Account {
  id: string;
  code: string;
  name: string;
  type: 'asset' | 'liability' | 'income' | 'expense' | 'equity';
  category: string;
  refId?: string;
  isSystem: boolean;
}

export interface JournalLine {
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
  method?: string;
  bankId?: string;
  terminalId?: string;
}

export interface JournalEntry {
  id: string;
  entryNumber: string;
  date: string;
  type: 'sale' | 'refund' | 'cancel' | 'expense' | 'reversal';
  sourceType: string;
  orderNumber?: string;
  memo?: string;
  branchId?: { id: string; name: string } | string;
  staffId?: { id: string; name: string } | string;
  lines: JournalLine[];
  isReversed: boolean;
  createdAt: string;
}

export interface ProfitLoss {
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: { code: string; name: string; amount: number }[];
  totalExpenses: number;
  netProfit: number;
  taxOwed: number;
  saleCount: number;
}

export interface TaxSummary {
  collected: number;
  refunded: number;
  owed: number;
  byBranch: { branchId: string | null; branchName: string; collected: number; refunded: number; owed: number }[];
}

export interface CashBankAccount {
  code: string;
  name: string;
  inAmount: number;
  outAmount: number;
  net: number;
  balance: number;
}

export interface InventoryValueRow {
  branchId: string | null;
  branchName: string;
  units: number;
  costValue: number;
  retailValue: number;
}

export interface Expense {
  id: string;
  date: string;
  branchId: { id: string; name: string } | string;
  category: string;
  amount: number;
  paidFrom: string;
  description: string;
  receiptNote?: string;
  recordedBy: { id: string; name: string } | string;
  journalEntryId?: string;
  createdAt: string;
}

export interface AccountingFilters {
  branchId?: string;
  staffId?: string;
  startDate?: string;
  endDate?: string;
}

function params(filters?: AccountingFilters) {
  const out: Record<string, string> = {};
  if (filters?.branchId) out.branchId = filters.branchId;
  if (filters?.staffId) out.staffId = filters.staffId;
  if (filters?.startDate) out.startDate = filters.startDate;
  if (filters?.endDate) out.endDate = filters.endDate;
  return out;
}

export const accountingApi = {
  getAccounts: async (): Promise<Account[]> => {
    const { data } = await api.get('/api/accounting/accounts');
    return data.accounts;
  },
  renameAccount: async (code: string, name: string): Promise<Account> => {
    const { data } = await api.patch(`/api/accounting/accounts/${encodeURIComponent(code)}`, { name });
    return data.account;
  },
  deleteAccount: async (code: string): Promise<void> => {
    await api.delete(`/api/accounting/accounts/${encodeURIComponent(code)}`);
  },
  getProfitLoss: async (filters?: AccountingFilters): Promise<{ profitLoss: ProfitLoss; scope: unknown }> => {
    const { data } = await api.get('/api/accounting/profit-loss', { params: params(filters) });
    return data;
  },
  getTax: async (filters?: AccountingFilters): Promise<{ tax: TaxSummary; scope: unknown }> => {
    const { data } = await api.get('/api/accounting/tax', { params: params(filters) });
    return data;
  },
  getCashBank: async (filters?: AccountingFilters): Promise<{ accounts: CashBankAccount[]; scope: unknown }> => {
    const { data } = await api.get('/api/accounting/cash-bank', { params: params(filters) });
    return data;
  },
  getInventoryValue: async (filters?: AccountingFilters): Promise<{ inventory: InventoryValueRow[]; note: string }> => {
    const { data } = await api.get('/api/accounting/inventory-value', { params: params(filters) });
    return data;
  },
  getJournal: async (filters?: AccountingFilters & { type?: string; page?: number; limit?: number }): Promise<{ entries: JournalEntry[]; pagination: unknown; scope: unknown }> => {
    const { data } = await api.get('/api/accounting/journal', { params: params(filters) });
    return data;
  },
  reverseJournal: async (entryId: string, memo?: string): Promise<JournalEntry> => {
    const { data } = await api.post(`/api/accounting/journal/${entryId}/reverse`, { memo });
    return data.entry;
  },
  runBackfill: async (): Promise<{ salesPosted: number; reversalsPosted: number; skipped: number; orders: number }> => {
    const { data } = await api.post('/api/accounting/backfill');
    return data.backfill;
  },
  listExpenses: async (filters?: AccountingFilters & { category?: string; page?: number; limit?: number }): Promise<{ expenses: Expense[]; pagination: unknown; categories: { code: string; name: string }[] }> => {
    const { data } = await api.get('/api/accounting/expenses', { params: params(filters) });
    return data;
  },
  createExpense: async (input: {
    date: string; branchId?: string; category: string; amount: number;
    paidFrom: string; description: string; receiptNote?: string;
  }): Promise<Expense> => {
    const { data } = await api.post('/api/accounting/expenses', input);
    return data.expense;
  },
  updateExpense: async (expenseId: string, input: {
    date: string; category: string; amount: number;
    paidFrom: string; description: string; receiptNote?: string;
  }): Promise<Expense> => {
    const { data } = await api.patch(`/api/accounting/expenses/${expenseId}`, input);
    return data.expense;
  },
  deleteExpense: async (expenseId: string): Promise<void> => {
    await api.delete(`/api/accounting/expenses/${expenseId}`);
  },
  /** Downloads a server-scoped export (same scoping as the on-screen report). */
  downloadExport: async (kind: 'profit-loss' | 'journal', format: 'csv' | 'xlsx', filters?: AccountingFilters): Promise<void> => {
    const response = await api.get(`/api/accounting/export/${kind}`, {
      params: { ...params(filters), format },
      responseType: 'blob',
    });
    const blob = new Blob([response.data]);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${kind}-${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },
};
