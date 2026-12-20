"use client";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/lib/auth/can";
import { useStaff } from "@/lib/hooks";
import { branchesApi } from "@/lib/api/branches";
import {
  accountingApi,
  type Account,
  type Expense,
  type JournalEntry,
} from "@/lib/api/accounting";
import { SectionBar, formLabelCls } from "@/components/shared/SectionBar";
import { formatMoney } from "@/lib/utils/currency";

const SELECT_CLS =
  "h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none disabled:opacity-50";
const INPUT_CLS =
  "h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[13px] outline-none focus:border-[var(--primary)] transition-all w-full";
const BTN_CLS =
  "h-9 px-3 rounded-lg text-[13px] font-semibold bg-[var(--primary)] text-white hover:opacity-90 disabled:opacity-50 transition-colors";
const BTN_GHOST_CLS =
  "h-9 px-3 rounded-lg text-[13px] font-semibold border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface)] transition-colors";

function monthStart(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
}
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
function refName(ref: { name?: string } | string | undefined): string {
  if (!ref) return "—";
  return typeof ref === "string" ? ref : ref.name || "—";
}

type Tab = "pl" | "tax" | "cash" | "journal" | "expenses" | "accounts";

const TABS: { id: Tab; label: string }[] = [
  { id: "pl", label: "Profit & Loss" },
  { id: "tax", label: "Tax Owed" },
  { id: "cash", label: "Cash & Bank" },
  { id: "journal", label: "Journal" },
  { id: "expenses", label: "Expenses" },
  { id: "accounts", label: "Chart of Accounts" },
];

/**
 * Accounting — the shop's books, inside pos-sales.
 *
 * Scoping is enforced server-side (reportScope.service.js) and mirrors
 * Reports: super admin / any-branch managers see every branch, a branch
 * login sees only its branch, and scoped staff see only their own sales
 * (their P&L is their own sales; they record no expenses). The UI only
 * offers the filters the server will honour. Inventory value is
 * branch-level only — stock rows carry no seller, so it cannot be split
 * by staff. Journal entries are immutable: corrections are reversing
 * entries, never edits. There is no cash-drawer / day-close here yet:
 * the till records no drawer sessions, so nothing honest could be
 * reported — that is a next step, not a faked number.
 */
export function AccountingScreen() {
  const { has, user } = useCan();
  const queryClient = useQueryClient();
  const canSeeAllBranches = has("pos:any-branch");
  const canManageExpenses = has("expenses:manage");
  const canManageAccounting = has("accounting:manage");
  const isBranchLogin = user?.role === "branch";
  const isScopedStaff = !canSeeAllBranches && !isBranchLogin;
  const ownBranchId = user?.branchId ?? null;

  const [tab, setTab] = useState<Tab>("pl");
  const [branchF, setBranchF] = useState<string>("all");
  const [staffF, setStaffF] = useState<string>("all");
  const [startDate, setStartDate] = useState<string>(monthStart());
  const [endDate, setEndDate] = useState<string>(today());
  const [backfillMsg, setBackfillMsg] = useState<string | null>(null);

  const effectiveBranchId = canSeeAllBranches
    ? branchF === "all" ? undefined : branchF
    : ownBranchId ?? undefined;
  const effectiveStaffId = isScopedStaff
    ? "me"
    : staffF === "all" ? undefined : staffF;
  const filters = useMemo(
    () => ({
      branchId: effectiveBranchId,
      staffId: effectiveStaffId,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
    }),
    [effectiveBranchId, effectiveStaffId, startDate, endDate]
  );

  const { data: branches = [] } = useQuery({
    queryKey: ["branches"],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60 * 1000,
    enabled: has("branches:view"),
  });
  const { data: pickerStaff = [] } = useStaff({
    branchId: effectiveBranchId,
    limit: 1000,
    enabled: !isScopedStaff,
  });

  const plQuery = useQuery({
    queryKey: ["accounting", "profit-loss", filters],
    queryFn: () => accountingApi.getProfitLoss(filters),
    enabled: tab === "pl",
  });
  const taxQuery = useQuery({
    queryKey: ["accounting", "tax", filters],
    queryFn: () => accountingApi.getTax(filters),
    enabled: tab === "tax",
  });
  const cashQuery = useQuery({
    queryKey: ["accounting", "cash-bank", filters],
    queryFn: () => accountingApi.getCashBank(filters),
    enabled: tab === "cash",
  });
  const journalQuery = useQuery({
    queryKey: ["accounting", "journal", filters],
    queryFn: () => accountingApi.getJournal({ ...filters, limit: 100 }),
    enabled: tab === "journal",
  });
  const expensesQuery = useQuery({
    queryKey: ["accounting", "expenses", filters],
    queryFn: () => accountingApi.listExpenses({ ...filters, limit: 100 }),
    enabled: tab === "expenses",
  });
  const accountsQuery = useQuery({
    queryKey: ["accounting", "accounts"],
    queryFn: () => accountingApi.getAccounts(),
    enabled: tab === "accounts" || tab === "expenses",
  });

  const backfill = useMutation({
    mutationFn: () => accountingApi.runBackfill(),
    onSuccess: (result) => {
      setBackfillMsg(
        `Backfilled ${result.salesPosted} sale journals and ${result.reversalsPosted} reversals ` +
        `(${result.skipped} already posted, ${result.orders} orders checked).`
      );
      queryClient.invalidateQueries({ queryKey: ["accounting"] });
    },
    onError: (error: Error) => setBackfillMsg(error.message),
  });
  const reverseEntry = useMutation({
    mutationFn: (entryId: string) => accountingApi.reverseJournal(entryId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["accounting"] }),
  });
  const deleteExpense = useMutation({
    mutationFn: (expenseId: string) => accountingApi.deleteExpense(expenseId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["accounting"] }),
  });
  const deleteAccount = useMutation({
    mutationFn: (code: string) => accountingApi.deleteAccount(code),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["accounting"] }),
  });

  const scopeLabel = isScopedStaff
    ? "My sales"
    : isBranchLogin
      ? `Branch: ${branches.find((b) => b.id === ownBranchId)?.name || "this branch"}`
      : canSeeAllBranches && branchF !== "all"
        ? `Branch: ${branches.find((b) => b.id === branchF)?.name || branchF}`
        : "All branches";

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Accounting" />
      <p className="text-[13px] text-muted -mt-2">
        The shop&apos;s books: sales post to the journal automatically, expenses post when recorded.
        Showing <strong className="text-[var(--text)]">{scopeLabel}</strong>
        {startDate || endDate ? ` · ${startDate || "…"} to ${endDate || "…"}` : " · all time"}
        {isScopedStaff ? " · staff filter is your own sales only" : ""}.
      </p>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-2">
        {canSeeAllBranches && (
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Branch</span>
            <select className={SELECT_CLS} value={branchF} onChange={(e) => setBranchF(e.target.value)}>
              <option value="all">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        {!isScopedStaff && (
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Staff</span>
            <select className={SELECT_CLS} value={staffF} onChange={(e) => setStaffF(e.target.value)}>
              <option value="all">{isBranchLogin ? "All staff of this branch" : "All staff"}</option>
              {pickerStaff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className={formLabelCls}>From</span>
          <input type="date" className={INPUT_CLS} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1">
          <span className={formLabelCls}>To</span>
          <input type="date" className={INPUT_CLS} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </label>
        <button className={BTN_GHOST_CLS} onClick={() => { setStartDate(""); setEndDate(""); }}>
          All time
        </button>
        {canManageAccounting && (
          <button className={BTN_GHOST_CLS} disabled={backfill.isPending} onClick={() => backfill.mutate()}>
            {backfill.isPending ? "Backfilling…" : "Backfill journals"}
          </button>
        )}
      </div>
      {backfillMsg && <p className="text-[13px] text-muted">{backfillMsg}</p>}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`h-9 px-3 rounded-lg text-[13px] font-semibold transition-colors ${
              tab === t.id
                ? "bg-[var(--primary)] text-white"
                : "border border-[var(--border-strong)] bg-[var(--surface-2)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "pl" && (
        <ProfitLossPanel
          data={plQuery.data?.profitLoss}
          loading={plQuery.isLoading}
          onExportCsv={() => accountingApi.downloadExport("profit-loss", "csv", filters)}
          onExportXlsx={() => accountingApi.downloadExport("profit-loss", "xlsx", filters)}
        />
      )}
      {tab === "tax" && (
        <TaxPanel data={taxQuery.data?.tax} loading={taxQuery.isLoading} showByBranch={canSeeAllBranches && branchF === "all"} />
      )}
      {tab === "cash" && <CashBankPanel data={cashQuery.data?.accounts} loading={cashQuery.isLoading} />}
      {tab === "journal" && (
        <JournalPanel
          entries={journalQuery.data?.entries ?? []}
          loading={journalQuery.isLoading}
          canReverse={canManageAccounting}
          onReverse={(id) => reverseEntry.mutate(id)}
          onExportCsv={() => accountingApi.downloadExport("journal", "csv", filters)}
          onExportXlsx={() => accountingApi.downloadExport("journal", "xlsx", filters)}
        />
      )}
      {tab === "expenses" && (
        <ExpensesPanel
          expenses={expensesQuery.data?.expenses ?? []}
          loading={expensesQuery.isLoading}
          accounts={accountsQuery.data ?? []}
          canManage={canManageExpenses}
          branchId={effectiveBranchId}
          onDeleted={() => queryClient.invalidateQueries({ queryKey: ["accounting"] })}
          onDelete={(id) => deleteExpense.mutate(id)}
        />
      )}
      {tab === "accounts" && (
        <AccountsPanel
          accounts={accountsQuery.data ?? []}
          loading={accountsQuery.isLoading}
          canManage={canManageAccounting}
          onDelete={(code) => deleteAccount.mutate(code)}
        />
      )}
    </div>
  );
}

function MoneyRow({ label, value, bold }: { label: string; value: number; bold?: boolean }) {
  return (
    <div className={`flex items-center justify-between border-b border-[var(--border)] py-2.5 text-[13px] ${bold ? "font-bold" : ""}`}>
      <span>{label}</span>
      <span className={value < 0 ? "text-red-500" : ""}>{formatMoney(value)}</span>
    </div>
  );
}

function ProfitLossPanel({ data, loading, onExportCsv, onExportXlsx }: {
  data?: { revenue: number; cogs: number; grossProfit: number; expenses: { code: string; name: string; amount: number }[]; totalExpenses: number; netProfit: number; taxOwed: number; saleCount: number };
  loading: boolean;
  onExportCsv: () => void;
  onExportXlsx: () => void;
}) {
  if (loading) return <p className="text-[13px] text-muted">Loading profit &amp; loss…</p>;
  if (!data) return <p className="text-[13px] text-muted">No profit &amp; loss data.</p>;
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[15px] font-bold">Profit &amp; Loss</div>
        <div className="flex gap-2">
          <button className={BTN_GHOST_CLS} onClick={onExportCsv}>Export CSV</button>
          <button className={BTN_GHOST_CLS} onClick={onExportXlsx}>Export Excel</button>
        </div>
      </div>
      <MoneyRow label="Sales Income" value={data.revenue} />
      <MoneyRow label="Cost of Goods Sold" value={-data.cogs} />
      <MoneyRow label="Gross Profit" value={data.grossProfit} bold />
      {data.expenses.map((e) => (
        <MoneyRow key={e.code} label={`Expense — ${e.name}`} value={-e.amount} />
      ))}
      <MoneyRow label="Total Expenses" value={-data.totalExpenses} />
      <MoneyRow label="Net Profit" value={data.netProfit} bold />
      <p className="pt-3 text-[12px] text-muted">
        {data.saleCount} completed sale{data.saleCount === 1 ? "" : "s"} in this period ·{" "}
        Tax Payable in this period: {formatMoney(data.taxOwed)} (see Tax Owed tab).
      </p>
    </div>
  );
}

function TaxPanel({ data, loading, showByBranch }: {
  data?: { collected: number; refunded: number; owed: number; byBranch: { branchId: string | null; branchName: string; collected: number; refunded: number; owed: number }[] };
  loading: boolean;
  showByBranch: boolean;
}) {
  if (loading) return <p className="text-[13px] text-muted">Loading tax…</p>;
  if (!data) return <p className="text-[13px] text-muted">No tax data.</p>;
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 text-[15px] font-bold">Tax Owed</div>
      <MoneyRow label="Tax collected on sales" value={data.collected} />
      <MoneyRow label="Tax on refunds / cancellations" value={-data.refunded} />
      <MoneyRow label="Tax owed" value={data.owed} bold />
      <p className="pt-3 text-[12px] text-muted">
        Tax recorded on each sale (extracted from tax-inclusive prices, or added on top when prices exclude tax).
        Refunds reverse the tax they collected.
      </p>
      {showByBranch && data.byBranch.length > 0 && (
        <div className="pt-4">
          <div className="pb-2 text-[13px] font-bold">By branch</div>
          {data.byBranch.map((row) => (
            <MoneyRow key={row.branchId ?? "none"} label={row.branchName} value={row.owed} />
          ))}
        </div>
      )}
    </div>
  );
}

function CashBankPanel({ data, loading }: {
  data?: { code: string; name: string; inAmount: number; outAmount: number; net: number; balance: number }[];
  loading: boolean;
}) {
  if (loading) return <p className="text-[13px] text-muted">Loading cash &amp; bank…</p>;
  if (!data || data.length === 0) return <p className="text-[13px] text-muted">No cash or bank movements in this period.</p>;
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 text-[15px] font-bold">Cash &amp; Bank</div>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-[var(--border-strong)] text-left text-muted">
              <th className="py-2 pr-2 font-semibold">Account</th>
              <th className="py-2 pr-2 text-right font-semibold">In</th>
              <th className="py-2 pr-2 text-right font-semibold">Out</th>
              <th className="py-2 pr-2 text-right font-semibold">Net (period)</th>
              <th className="py-2 text-right font-semibold">Balance (all time)</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => (
              <tr key={row.code} className="border-b border-[var(--border)]">
                <td className="py-2 pr-2">{row.name}</td>
                <td className="py-2 pr-2 text-right">{formatMoney(row.inAmount)}</td>
                <td className="py-2 pr-2 text-right">{formatMoney(row.outAmount)}</td>
                <td className="py-2 pr-2 text-right">{formatMoney(row.net)}</td>
                <td className="py-2 text-right font-semibold">{formatMoney(row.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="pt-3 text-[12px] text-muted">
        In = money received (sales, less refunds); Out = money paid out (expenses, refunds).
        Balance is cumulative since accounting started — what should be in the drawer / account.
        No cash-drawer day-close yet: the till records no drawer sessions, so expected-vs-counted close-out is a next step.
      </p>
    </div>
  );
}

function JournalPanel({ entries, loading, canReverse, onReverse, onExportCsv, onExportXlsx }: {
  entries: JournalEntry[];
  loading: boolean;
  canReverse: boolean;
  onReverse: (id: string) => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
}) {
  if (loading) return <p className="text-[13px] text-muted">Loading journal…</p>;
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[15px] font-bold">Journal</div>
        <div className="flex gap-2">
          <button className={BTN_GHOST_CLS} onClick={onExportCsv}>Export CSV</button>
          <button className={BTN_GHOST_CLS} onClick={onExportXlsx}>Export Excel</button>
        </div>
      </div>
      <p className="pb-3 text-[12px] text-muted">
        Every entry is balanced (debits = credits) and immutable — corrections are reversing entries, never edits.
      </p>
      {entries.length === 0 ? (
        <p className="text-[13px] text-muted">No journal entries in this period.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {entries.map((entry) => (
            <div key={entry.id} className="rounded-xl border border-[var(--border)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                <span className="font-bold">{entry.entryNumber}</span>
                <span className="text-muted">
                  {new Date(entry.date).toISOString().slice(0, 10)} · {entry.type}
                  {entry.orderNumber ? ` · ${entry.orderNumber}` : ""}
                  {entry.isReversed ? " · reversed" : ""}
                </span>
                {canReverse && !entry.isReversed && entry.type !== "reversal" && (
                  <button
                    className={BTN_GHOST_CLS}
                    onClick={() => { if (window.confirm(`Reverse journal entry ${entry.entryNumber}? A reversing entry will be posted.`)) onReverse(entry.id); }}
                  >
                    Reverse
                  </button>
                )}
              </div>
              {entry.memo && <p className="pt-1 text-[12px] text-muted">{entry.memo}</p>}
              <div className="pt-2">
                {entry.lines.map((line, i) => (
                  <div key={i} className="flex items-center justify-between text-[13px] py-1 border-b border-[var(--border)] last:border-0">
                    <span>{line.accountCode} — {line.accountName}</span>
                    <span>
                      {line.debit > 0 && <span className="pr-3">Dr {formatMoney(line.debit)}</span>}
                      {line.credit > 0 && <span>Cr {formatMoney(line.credit)}</span>}
                    </span>
                  </div>
                ))}
              </div>
              <p className="pt-1 text-[12px] text-muted">
                {refName(entry.branchId)} · {refName(entry.staffId)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ExpensesPanel({ expenses, loading, accounts, canManage, branchId, onDeleted, onDelete }: {
  expenses: Expense[];
  loading: boolean;
  accounts: Account[];
  canManage: boolean;
  branchId?: string;
  onDeleted: () => void;
  onDelete: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [form, setForm] = useState({ date: today(), category: "6000", amount: "", paidFrom: "1000", description: "", receiptNote: "" });

  const expenseAccounts = accounts.filter((a) => a.category === "expense");
  const paymentAccounts = accounts.filter((a) => a.category === "payment");

  const saveExpense = useMutation({
    mutationFn: async () => {
      const input = { ...form, amount: Number(form.amount), branchId };
      if (editing) return accountingApi.updateExpense(editing.id, input);
      return accountingApi.createExpense(input);
    },
    onSuccess: () => {
      setShowForm(false);
      setEditing(null);
      setFormError(null);
      queryClient.invalidateQueries({ queryKey: ["accounting"] });
    },
    onError: (error: Error) => setFormError(error.message),
  });

  const openEdit = (expense: Expense) => {
    setEditing(expense);
    setForm({
      date: new Date(expense.date).toISOString().slice(0, 10),
      category: expense.category,
      amount: String(expense.amount),
      paidFrom: expense.paidFrom,
      description: expense.description,
      receiptNote: expense.receiptNote || "",
    });
    setShowForm(true);
  };

  if (loading) return <p className="text-[13px] text-muted">Loading expenses…</p>;
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[15px] font-bold">Expenses</div>
        {canManage && (
          <button
            className={BTN_CLS}
            onClick={() => {
              setEditing(null);
              setForm({ date: today(), category: "6000", amount: "", paidFrom: "1000", description: "", receiptNote: "" });
              setShowForm(!showForm);
            }}
          >
            {showForm ? "Close form" : "Record expense"}
          </button>
        )}
      </div>
      {showForm && canManage && (
        <form
          className="mb-4 grid gap-2 rounded-xl border border-[var(--border)] p-3 sm:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); saveExpense.mutate(); }}
        >
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Date</span>
            <input type="date" className={INPUT_CLS} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
          </label>
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Category</span>
            <select className={SELECT_CLS} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {expenseAccounts.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Amount (₦)</span>
            <input type="number" min="0.01" step="0.01" className={INPUT_CLS} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} required />
          </label>
          <label className="flex flex-col gap-1">
            <span className={formLabelCls}>Paid from</span>
            <select className={SELECT_CLS} value={form.paidFrom} onChange={(e) => setForm({ ...form, paidFrom: e.target.value })}>
              {paymentAccounts.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className={formLabelCls}>Description</span>
            <input className={INPUT_CLS} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} required />
          </label>
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className={formLabelCls}>Receipt note (optional)</span>
            <input className={INPUT_CLS} value={form.receiptNote} onChange={(e) => setForm({ ...form, receiptNote: e.target.value })} />
          </label>
          {formError && <p className="text-[13px] text-red-500 sm:col-span-2">{formError}</p>}
          <div className="sm:col-span-2">
            <button className={BTN_CLS} type="submit" disabled={saveExpense.isPending}>
              {saveExpense.isPending ? "Saving…" : editing ? "Save changes (old journal entry is reversed)" : "Record expense"}
            </button>
          </div>
        </form>
      )}
      {expenses.length === 0 ? (
        <p className="text-[13px] text-muted">No expenses in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-[var(--border-strong)] text-left text-muted">
                <th className="py-2 pr-2 font-semibold">Date</th>
                <th className="py-2 pr-2 font-semibold">Description</th>
                <th className="py-2 pr-2 font-semibold">Category</th>
                <th className="py-2 pr-2 text-right font-semibold">Amount</th>
                <th className="py-2 pr-2 font-semibold">Paid from</th>
                <th className="py-2 pr-2 font-semibold">Recorded by</th>
                {canManage && <th className="py-2 text-right font-semibold">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {expenses.map((expense) => (
                <tr key={expense.id} className="border-b border-[var(--border)]">
                  <td className="py-2 pr-2">{new Date(expense.date).toISOString().slice(0, 10)}</td>
                  <td className="py-2 pr-2">
                    {expense.description}
                    {expense.receiptNote && <div className="text-[12px] text-muted">Receipt: {expense.receiptNote}</div>}
                  </td>
                  <td className="py-2 pr-2">{accounts.find((a) => a.code === expense.category)?.name || expense.category}</td>
                  <td className="py-2 pr-2 text-right">{formatMoney(expense.amount)}</td>
                  <td className="py-2 pr-2">{accounts.find((a) => a.code === expense.paidFrom)?.name || expense.paidFrom}</td>
                  <td className="py-2 pr-2">{refName(expense.recordedBy)}</td>
                  {canManage && (
                    <td className="py-2 text-right">
                      <button className="mr-2 text-[13px] font-semibold text-[var(--primary)]" onClick={() => openEdit(expense)}>Edit</button>
                      <button
                        className="text-[13px] font-semibold text-red-500"
                        onClick={() => {
                          if (window.confirm(`Delete this ${formatMoney(expense.amount)} expense? Its journal entry will be reversed and the deletion logged.`)) {
                            onDelete(expense.id);
                            onDeleted();
                          }
                        }}
                      >
                        Delete
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="pt-3 text-[12px] text-muted">
        Editing an expense reverses its old journal entry and posts a new one; deleting reverses the entry.
        Both are written to the staff activity log.
      </p>
    </div>
  );
}

function AccountsPanel({ accounts, loading, canManage, onDelete }: {
  accounts: Account[];
  loading: boolean;
  canManage: boolean;
  onDelete: (code: string) => void;
}) {
  const queryClient = useQueryClient();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: ({ code, name }: { code: string; name: string }) => accountingApi.renameAccount(code, name),
    onSuccess: () => {
      setRenaming(null);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["accounting"] });
    },
    onError: (err: Error) => setError(err.message),
  });

  if (loading) return <p className="text-[13px] text-muted">Loading chart of accounts…</p>;
  const groups: { label: string; type: string }[] = [
    { label: "Assets", type: "asset" },
    { label: "Liabilities", type: "liability" },
    { label: "Equity", type: "equity" },
    { label: "Income", type: "income" },
    { label: "Expenses", type: "expense" },
  ];
  return (
    <div className="rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-4">
      <div className="mb-2 text-[15px] font-bold">Chart of Accounts</div>
      <p className="pb-3 text-[12px] text-muted">
        Seeded on first use from the shop&apos;s configured banks and POS terminals.
        Names can be edited; an account with journal entries can never be deleted.
      </p>
      {error && <p className="pb-2 text-[13px] text-red-500">{error}</p>}
      {groups.map((group) => {
        const rows = accounts.filter((a) => a.type === group.type);
        if (rows.length === 0) return null;
        return (
          <div key={group.type} className="pb-4">
            <div className="pb-1 text-[13px] font-bold">{group.label}</div>
            {rows.map((account) => (
              <div key={account.code} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] py-2 text-[13px]">
                <span>
                  <span className="text-muted">{account.code}</span>{" — "}
                  {renaming === account.code ? (
                    <input
                      className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 text-[13px] outline-none"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") rename.mutate({ code: account.code, name: newName });
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    />
                  ) : (
                    account.name
                  )}
                </span>
                {canManage && (
                  <span className="flex gap-2">
                    {renaming === account.code ? (
                      <>
                        <button className="font-semibold text-[var(--primary)]" onClick={() => rename.mutate({ code: account.code, name: newName })}>Save</button>
                        <button className="text-muted" onClick={() => setRenaming(null)}>Cancel</button>
                      </>
                    ) : (
                      <button
                        className="font-semibold text-[var(--primary)]"
                        onClick={() => { setRenaming(account.code); setNewName(account.name); }}
                      >
                        Rename
                      </button>
                    )}
                    {!account.isSystem && (
                      <button
                        className="font-semibold text-red-500"
                        onClick={() => { if (window.confirm(`Delete account "${account.name}"? Only accounts with no journal entries can be deleted.`)) onDelete(account.code); }}
                      >
                        Delete
                      </button>
                    )}
                  </span>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
