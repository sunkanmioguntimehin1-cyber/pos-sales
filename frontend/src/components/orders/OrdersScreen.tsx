'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  IconSearch, IconDownload, IconReceipt, IconStore, IconRefresh, IconX, IconAlertTriangle,
} from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import {
  useOrdersPaged, useOrder, useUpdateOrderStatus, useStaff, Order,
  getOrderCustomerName, getOrderStaffName, getOrderBranchName,
} from '@/lib/hooks';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { downloadCsv, datedCsvName } from '@/lib/utils/csv';
import { formatMoney } from '@/lib/utils/currency';
import { useCan, isSuperAdmin } from '@/lib/auth/can';
import { DiscountRequestsPanel } from './DiscountRequestsPanel';
import { branchesApi } from '@/lib/api/branches';
import type { OrderSummary } from '@/lib/api/orders';
import { OrderDetailPanel } from './OrderDetailPanel';

const selectCls = "h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none";

/**
 * `value` is the real Order status enum. The old options were UI labels
 * ('Paid', 'Voided') that were lowercased into 'paid'/'voided' and matched
 * nothing against the backend's completed/cancelled values. Labels are kept in
 * step with the enum so the filter, the badges and the API never disagree.
 */
const STATUS_OPTIONS: { value: Order['status']; label: string }[] = [
  { value: 'completed', label: 'Completed' },
  { value: 'pending', label: 'Pending' },
  { value: 'refunded', label: 'Refunded' },
  { value: 'cancelled', label: 'Cancelled' },
];

const ALL_STATUSES = 'all';
const ALL_BRANCHES = 'all';
const ALL_STAFF = 'all';
const ALL_PAYMENT_METHODS = 'all';

const PAYMENT_OPTIONS: { value: 'cash' | 'transfer' | 'pos'; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'pos', label: 'POS machine' },
];

const PAYMENT_METHOD_LABEL: Record<string, string> = {
  cash: 'Cash',
  transfer: 'Transfer',
  pos: 'POS machine',
  other: 'Other',
};

/**
 * Page-local fallback for the summary header, used only if the backend
 * did not return a summary (older deployment). Mirrors the server rules:
 * completed sales only, payments[] legs net of cash change, legacy label
 * read-back when an order has no legs.
 */
function summarisePage(orders: Order[]): OrderSummary {
  const completed = orders.filter((o) => o.status === 'completed');
  const revenue = completed.reduce((sum, o) => sum + o.total, 0);
  const byMethod = new Map<string, { method: OrderSummary['byPaymentMethod'][number]['method']; amount: number; legs: number }>();
  const addLeg = (method: string, amount: number) => {
    const key = PAYMENT_METHOD_LABEL[method] ? method : 'other';
    const row = byMethod.get(key) ?? {
      method: key as OrderSummary['byPaymentMethod'][number]['method'],
      amount: 0,
      legs: 0,
    };
    row.amount += amount;
    row.legs += 1;
    byMethod.set(key, row);
  };
  for (const order of completed) {
    if (order.payments && order.payments.length > 0) {
      for (const payment of order.payments) {
        addLeg(payment.method, payment.amount - (payment.changeDue ?? 0));
      }
    } else {
      const label = (order.paymentMethod ?? '').toLowerCase();
      const method = label.includes('cash')
        ? 'cash'
        : label.includes('transfer')
          ? 'transfer'
          : /\bpos\b/.test(label)
            ? 'pos'
            : 'other';
      addLeg(method, order.total);
    }
  }
  return {
    revenue,
    transactions: completed.length,
    averageBasket: completed.length > 0 ? revenue / completed.length : 0,
    byPaymentMethod: [...byMethod.values()].sort((a, b) => b.amount - a.amount),
  };
}

const STATUS_BADGE_CLASS: Record<Order['status'], string> = {
  completed: 'bg-[var(--success-soft)] text-[var(--success)]',
  pending: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  refunded: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  cancelled: 'bg-[var(--danger-soft)] text-[var(--danger)]',
};

const DATE_RANGES = {
  Today: () => ({ startDate: startOfDay(new Date()), endDate: endOfDay(new Date()) }),
  Yesterday: () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return { startDate: startOfDay(d), endDate: endOfDay(d) };
  },
  'This week': () => {
    const d = new Date();
    const start = new Date(d);
    start.setDate(d.getDate() - d.getDay());
    return { startDate: startOfDay(start), endDate: endOfDay(d) };
  },
  'This month': () => {
    const d = new Date();
    return {
      startDate: startOfDay(new Date(d.getFullYear(), d.getMonth(), 1)),
      endDate: endOfDay(d),
    };
  },
} as const;

type DateRangeKey = keyof typeof DATE_RANGES;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);

/** Both of these put the goods back on the shelf at the selling location. */
const RESTOCKING_ACTIONS: { value: Order['status']; label: string; verb: string }[] = [
  { value: 'cancelled', label: 'Cancel', verb: 'cancel' },
  { value: 'refunded', label: 'Refund', verb: 'refund' },
];

/**
 * The Sales screen (renamed from Orders; the tab id, permission and order
 * APIs underneath are unchanged). Reuses the existing orders list, detail
 * panel and refund/cancel flow — only the framing, filters and summary
 * are sales-shaped.
 *
 * Branch scoping is enforced server-side: without `pos:any-branch` the
 * list only ever contains the caller's branch, so the branch filter is
 * locked to that branch here instead of offering a choice the server
 * would override. Staff scoping is the same rule one level down: a
 * scoped staff member only ever sees their own sales (server-forced),
 * a branch login sees its branch's staff, and any-branch callers may
 * filter by any seller.
 */
/**
 * `highlightDiscountRequestId` comes from a notification link
 * (`/dashboard?section=orders&discountRequestId=…`): the Discount
 * requests panel opens with that request highlighted.
 */
export function OrdersScreen({ highlightDiscountRequestId }: { highlightDiscountRequestId?: string | null } = {}) {
  const [search, setSearch]   = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusF, setStatusF] = useState<string>(ALL_STATUSES);
  const [dateF, setDateF]     = useState<DateRangeKey | 'All'>('Today');
  const [branchF, setBranchF] = useState<string>(ALL_BRANCHES);
  const [staffF, setStaffF] = useState<string>(ALL_STAFF);
  const [paymentF, setPaymentF] = useState<string>(ALL_PAYMENT_METHODS);
  const [pendingAction, setPendingAction] = useState<{ order: Order; status: Order['status'] } | null>(null);
  const updateStatus = useUpdateOrderStatus();
  const { has, user } = useCan();
  const canManageOrders = has('orders:manage');
  const canSeeAllBranches = has('pos:any-branch');
  // Staff filter: any-branch callers pick any seller; a branch login picks
  // staff of its branch. Scoped staff (cashier) get no picker — the server
  // forces their list to their own sales, shown as a "My sales" chip below.
  const canFilterStaff = canSeeAllBranches || user?.role === 'branch';
  const { data: filterStaff = [] } = useStaff({
    branchId: canSeeAllBranches && branchF !== ALL_BRANCHES ? branchF : undefined,
    limit: 1000,
    enabled: canFilterStaff,
  });
  // The detail panel re-fetches the single order by id (rather than
  // reusing the list row): that is the read the server scopes by branch
  // AND staff, so a sale outside the caller's scope answers 403 and the
  // panel can say so — the scoped list would never offer the row at all.
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const detail = useOrder(selectedOrderId ?? '');
  const detailError = detail.error as { response?: { status?: number; data?: { error?: string } } } | null;
  const detailDenied = detailError?.response?.status === 403;
  const detailLoadError = detail.isError
    ? {
        denied: detailDenied,
        message:
          detailError?.response?.data?.error ??
          (detailDenied
            ? 'This sale is not available for your branch or role.'
            : 'Could not load this sale. Please try again.'),
      }
    : null;
  const [page, setPage] = useState(1);

  // Search runs server-side (order #, customer, product) so it covers
  // every page, not just the visible one; debounce to one request per pause.
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Same cache key as useBranches, but gated on branches:view so a custom
  // role holding only orders:view does not eat a 403 toast for the filter.
  const { data: branches = [] } = useQuery({
    queryKey: ['branches'],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60 * 1000,
    enabled: has('branches:view'),
  });
  const ownBranchName = branches.find((b) => b.id === user?.branchId)?.name;

  const { startDate, endDate } = dateF === 'All'
    ? { startDate: undefined, endDate: undefined }
    : DATE_RANGES[dateF]();

  const { data: paged, isLoading, isFetching } = useOrdersPaged({
    status: statusF !== ALL_STATUSES ? statusF : undefined,
    // Scoped users send no branch: the server pins them to their own.
    branchId: canSeeAllBranches && branchF !== ALL_BRANCHES ? branchF : undefined,
    // Staff of record. Scoped staff send none: the server forces the list
    // to their own sales. A branch+staff pair that disagrees is rejected
    // server-side, so switching branch drops the staff choice (below).
    staffId: canFilterStaff && staffF !== ALL_STAFF ? staffF : undefined,
    paymentMethod: paymentF !== ALL_PAYMENT_METHODS ? paymentF : undefined,
    search: debouncedSearch || undefined,
    summary: true,
    startDate: startDate ? startDate.toISOString() : undefined,
    // Full timestamp, not a bare date: truncating endOfDay() to YYYY-MM-DD
    // would resolve to midnight and silently drop the final day of the range.
    endDate: endDate ? endDate.toISOString() : undefined,
    page,
    limit: 25,
  });
  const orders = paged?.items ?? [];
  const pagination = paged?.pagination ?? { page, limit: 25, total: orders.length, pages: 1 };

  // Every filter is applied server-side now, so the page is the result.
  const filtered = orders;
  const summary = paged?.summary ?? summarisePage(filtered);
  const summaryScopeLabel = dateF === 'All' ? 'all dates' : dateF.toLowerCase();

  const handleExportCsv = () => {
    downloadCsv(
      datedCsvName('sales'),
      ['Sale', 'Date', 'Customer', 'Cashier', 'Branch', 'Items', 'Subtotal (NGN)', 'Tax (NGN)', 'Discount (NGN)', 'Total (NGN)', 'Payment method', 'Status'],
      filtered.map(o => [
        o.orderNumber,
        new Date(o.createdAt).toISOString(),
        getOrderCustomerName(o) || 'Walk-in',
        getOrderStaffName(o) || '',
        getOrderBranchName(o) ?? '',
        o.items.length,
        o.subtotal.toFixed(2),
        o.tax.toFixed(2),
        (o.discount ?? 0).toFixed(2),
        o.total.toFixed(2),
        o.paymentMethod || '',
        o.status,
      ]),
    );
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'completed': return 'Completed';
      case 'refunded': return 'Refunded';
      case 'cancelled': return 'Cancelled';
      case 'pending': return 'Pending';
      default: return status;
    }
  };

  const formatDateTime = (dateStr: string) => {
    const date = new Date(dateStr);
    const day = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const time = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${day} · ${time}`;
  };

  // Discount approvals live here for the people who decide them
  // (super admin / `discounts:manage` holders — the `administrator`
  // role). Everyone else never sees the panel; the server scopes the
  // list itself, so this is only hiding controls.
  const canDecideDiscounts = isSuperAdmin(user) || has('discounts:manage');

  return (
    <div className="flex flex-col gap-4">
      {canDecideDiscounts && (
        <DiscountRequestsPanel highlightRequestId={highlightDiscountRequestId} />
      )}

      <SectionBar title={`Sales summary (${summaryScopeLabel}, completed sales)`} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Revenue</div>
          <div className="text-[22px] font-extrabold tabular-nums text-[var(--success)]">{isLoading ? '...' : formatMoney(summary.revenue)}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Transactions</div>
          <div className="text-[22px] font-extrabold tabular-nums text-[var(--primary)]">{isLoading ? '...' : summary.transactions}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Average basket</div>
          <div className="text-[22px] font-extrabold tabular-nums text-[var(--text)]">{isLoading ? '...' : formatMoney(summary.averageBasket)}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">By payment method</div>
          {isLoading ? (
            <div className="text-[22px] font-extrabold tabular-nums text-muted">...</div>
          ) : summary.byPaymentMethod.length === 0 ? (
            <div className="text-[13px] text-subtle">No completed sales</div>
          ) : (
            <ul className="flex flex-col gap-1">
              {summary.byPaymentMethod.map((row) => (
                <li key={row.method} className="flex items-baseline justify-between gap-2 text-[12.5px]">
                  <span className="font-semibold text-muted">
                    {PAYMENT_METHOD_LABEL[row.method] ?? row.method}
                    {summary.revenue > 0 && (
                      <span className="ml-1.5 font-medium text-subtle">
                        {Math.round((row.amount / summary.revenue) * 100)}%
                      </span>
                    )}
                  </span>
                  <span className="font-bold tabular-nums text-[var(--text)]">{formatMoney(row.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)] flex-wrap">
          <div className="relative max-w-[260px]">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none"><IconSearch size={14} /></span>
            <input className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all" placeholder="Search sale #, customer, product..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <select className={selectCls} value={dateF} onChange={e => { setDateF(e.target.value as DateRangeKey | 'All'); setPage(1); }} aria-label="Date range">
            {(Object.keys(DATE_RANGES) as DateRangeKey[]).map(d => <option key={d} value={d}>{d}</option>)}
            <option value="All">All Dates</option>
          </select>
          {canSeeAllBranches ? (
            <select className={selectCls} value={branchF} onChange={e => { setBranchF(e.target.value); setStaffF(ALL_STAFF); setPage(1); }} aria-label="Branch">
              <option value={ALL_BRANCHES}>All Branches</option>
              {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          ) : (
            <span
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 text-[13px] font-semibold text-muted"
              title="You can only see sales from your assigned branch"
            >
              <IconStore size={13} className="text-subtle" />
              {ownBranchName ?? 'Your branch'}
            </span>
          )}
          {canFilterStaff ? (
            <select className={selectCls} value={staffF} onChange={e => { setStaffF(e.target.value); setPage(1); }} aria-label="Staff">
              <option value={ALL_STAFF}>All Staff</option>
              <option value="me">My sales</option>
              {filterStaff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : (
            <span
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 text-[13px] font-semibold text-muted"
              title="You can only see your own sales"
            >
              My sales
            </span>
          )}
          <select className={selectCls} value={statusF} onChange={e => { setStatusF(e.target.value); setPage(1); }} aria-label="Status">
            <option value={ALL_STATUSES}>All Status</option>
            {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className={selectCls} value={paymentF} onChange={e => { setPaymentF(e.target.value); setPage(1); }} aria-label="Payment method">
            <option value={ALL_PAYMENT_METHODS}>All Payments</option>
            {PAYMENT_OPTIONS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <div className="flex-1" />
          <button
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            title="Download the sales currently shown (this page, with filters) as CSV"
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconDownload size={12} /> Export CSV
          </button>
        </div>

        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={5} cols={9} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Sale #', 'Customer', 'Cashier', 'Branch', 'Items', 'Method', 'Total', 'Date', 'Status', ''].map(h => (
                    <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3.5 py-10 text-center text-[13px] text-subtle">
                      No sales match these filters.
                    </td>
                  </tr>
                )}
                {filtered.map(o => (
                  <tr key={o.id} className="hover:bg-[var(--input-bg)] transition-colors">
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className="font-mono text-[12px] text-[var(--primary)] font-bold">{o.orderNumber}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-[var(--text)] font-medium text-sm">{getOrderCustomerName(o) || 'Walk-in'}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-muted text-xs">{getOrderStaffName(o) || '-'}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-muted text-xs">
                      <span className="inline-flex items-center gap-1">
                        <IconStore size={11} className="text-subtle" />
                        {getOrderBranchName(o) ?? '-'}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className="inline-flex items-center justify-center w-[22px] h-[22px] rounded-full bg-[var(--surface-2)] text-[11px] font-bold text-muted">{o.items.length}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${o.paymentMethod === 'cash' ? 'bg-[var(--input-bg)] text-muted' : 'bg-[var(--primary-soft)] text-[var(--primary)]'}`}>{o.paymentMethod || '-'}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-right font-bold tabular-nums text-sm text-[var(--text)]">
                      {formatMoney(o.total)}
                      {!!o.discount && o.discount > 0 && (
                        <div className="text-[10px] font-semibold text-[var(--warning)]">−{formatMoney(o.discount)}</div>
                      )}
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-xs text-subtle">{formatDateTime(o.createdAt)}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE_CLASS[o.status] ?? 'bg-[var(--input-bg)] text-muted'}`}>{getStatusLabel(o.status)}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setSelectedOrderId(o.id)}
                          className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] transition-all"
                          title="View sale details"
                          aria-label={`View sale ${o.orderNumber}`}
                        >
                          <IconReceipt size={11} />
                        </button>
                        {/* Only an order that actually moved stock can be
                            reversed; re-reversing would double-count. */}
                        {(o.status === 'completed' || o.status === 'pending') && canManageOrders &&
                          RESTOCKING_ACTIONS.map(action => (
                            <button
                              key={action.value}
                              onClick={() => setPendingAction({ order: o, status: action.value })}
                              className={`w-7 h-7 flex items-center justify-center rounded-md border transition-all ${
                                action.value === 'refunded'
                                  ? 'bg-[var(--surface-2)] border-[var(--border-strong)] text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)]'
                                  : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]'
                              }`}
                              title={`${action.label} this sale and return its stock`}
                              aria-label={`${action.label} sale ${o.orderNumber}`}
                            >
                              {action.value === 'refunded' ? <IconRefresh size={11} /> : <IconX size={11} />}
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <Pagination
          pagination={pagination}
          showing={filtered.length}
          noun="sales"
          onPageChange={setPage}
          isFetching={isFetching}
        />
      </div>

      <Modal
        isOpen={!!pendingAction}
        onClose={() => setPendingAction(null)}
        title={pendingAction ? `${pendingAction.status === 'refunded' ? 'Refund' : 'Cancel'} sale ${pendingAction.order.orderNumber}?` : ''}
        width="sm"
        footer={
          <>
            <button
              onClick={() => setPendingAction(null)}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Keep Sale
            </button>
            <button
              onClick={() => {
                if (!pendingAction) return;
                updateStatus.mutate(
                  { orderId: pendingAction.order.id, status: pendingAction.status },
                  { onSettled: () => setPendingAction(null) }
                );
              }}
              disabled={updateStatus.isPending}
              className={`h-9 px-4 text-white rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 ${
                pendingAction?.status === 'refunded' ? 'bg-[var(--warning)] hover:opacity-90' : 'bg-[var(--danger)] hover:opacity-90'
              }`}
            >
              {pendingAction?.status === 'refunded' ? 'Refund' : 'Cancel Sale'}
            </button>
          </>
        }
      >
        {pendingAction && (
          <div className="flex flex-col items-center text-center gap-3">
            <div className="w-12 h-12 rounded-full bg-[var(--warning-soft)] flex items-center justify-center">
              <IconAlertTriangle size={24} className="text-[var(--warning)]" />
            </div>
            <p className="text-[13px] text-muted">
              This will return every item on the sale to stock at{' '}
              <span className="font-semibold text-[var(--text)]">
                {getOrderBranchName(pendingAction.order) ?? 'its original location'}
              </span>.
            </p>
            <ul className="w-full flex flex-col gap-1 text-left">
              {pendingAction.order.items.map((item, i) => (
                <li key={`${item.productId}-${item.size ?? ''}-${i}`} className="flex items-center justify-between text-[12px] px-3 py-1.5 rounded-lg" style={{ backgroundColor: 'var(--input-bg)' }}>
                  <span className="text-[var(--text)] font-medium">
                    {item.productName}
                    {item.size && (
                      <span className="ml-1.5 rounded-md bg-[var(--primary-soft)] px-1.5 py-px text-[9.5px] font-extrabold text-[var(--primary)]">
                        {item.sex ? `${item.sex[0].toUpperCase()}${item.sex.slice(1)} · ` : ''}Size {item.size}
                      </span>
                    )}
                  </span>
                  <span className="text-subtle tabular-nums">×{item.quantity}</span>
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-subtle">
              The stock is returned once. This cannot be applied again to the same sale.
            </p>
          </div>
        )}
      </Modal>

      <OrderDetailPanel
        isOpen={selectedOrderId !== null}
        onClose={() => setSelectedOrderId(null)}
        order={detail.data ?? null}
        isLoading={detail.isLoading || detail.isFetching}
        loadError={detailLoadError}
      />
    </div>
  );
}
