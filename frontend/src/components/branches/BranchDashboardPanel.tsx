'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { SidePanel } from '@/components/ui/SidePanel';
import {
  IconStore, IconMapPin, IconPhone, IconUser, IconLock, IconEdit,
  IconDownload, IconPackage, IconReceipt, IconRefresh, IconAlertTriangle,
} from '@/components/ui/Icons';
import type { Branch } from '@/lib/api/branches';
import { BranchManagerPickerModal } from './BranchManagerPickerModal';
import { useBranchDashboard } from '@/lib/hooks/useBranches';
import { useCan } from '@/lib/auth/can';
import { formatMoney } from '@/lib/utils/currency';
import api from '@/lib/api/axios';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  branch: Branch | null;
  onEdit: (branch: Branch) => void;
  onNavigate?: (tab: string, branchId: string) => void;
}

const statusCls: Record<string, string> = {
  completed: 'bg-[var(--success-soft)] text-[var(--success)]',
  pending: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  cancelled: 'bg-[var(--input-bg)] text-muted',
  refunded: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  failed: 'bg-[var(--danger-soft)] text-[var(--danger)]',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
      <div className="section-bar mb-3"><span className="section-bar-title">{title}</span></div>
      {children}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-3 py-5 text-center text-subtle text-[12px]">{text}</div>;
}

export function BranchDashboardPanel({ isOpen, onClose, branch, onEdit, onNavigate }: Props) {
  const { has, isSuperAdmin } = useCan();
  const canManage = isSuperAdmin;
  const [exporting, setExporting] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [isManagerPickerOpen, setIsManagerPickerOpen] = useState(false);
  const { data, isLoading, isError, refetch } = useBranchDashboard(
    branch?.id,
    isOpen && !!branch
  );

  if (!branch) return null;
  const detail = data?.branch ?? branch;
  const kpis = data?.kpis;
  // Server-decided: a branch-scoped caller viewing another branch gets a
  // redacted payload (stock only). The UI mirrors it — no sales/staff
  // sections, no mutating or sales-exposing quick actions.
  const readOnly = data?.readOnly ?? false;
  const canExport = has('stock:manage') && !readOnly;
  const canRequestTransfer = has('transfers:request');
  const canViewProducts = has('products:view');

  const stockedProducts = data?.stockedProducts ?? [];
  const productTerm = productSearch.trim().toLowerCase();
  const matchingProducts = productTerm
    ? stockedProducts.filter(
        (row) =>
          row.name.toLowerCase().includes(productTerm) ||
          row.code.toLowerCase().includes(productTerm) ||
          row.size.toLowerCase().includes(productTerm)
      )
    : stockedProducts;
  // Absent from the redacted payload; default so the full sections below
  // never dereference undefined even if readOnly were somehow false.
  const recentOrders = data?.recentOrders ?? [];
  const recentTransfers = data?.recentTransfers ?? [];
  const staffList = data?.staff ?? [];

  const exportExcel = async () => {
    setExporting(true);
    try {
      const response = await api.get(
        `/api/products/export/inventory?branchId=${encodeURIComponent(branch.id)}`,
        { responseType: 'blob', timeout: 60000 }
      );
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute(
        'download',
        `inventory-${branch.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.xlsx`
      );
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      toast.success(`Downloaded inventory list for ${branch.name}.`);
    } catch {
      toast.error('Could not generate the inventory list. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  const kpiCards = !kpis
    ? []
    : readOnly
      ? [
          { label: 'Stock units', value: kpis.stockUnits.toLocaleString() },
          { label: 'Products stocked', value: String(kpis.productCount) },
          { label: 'Low stock lines', value: String(kpis.lowStockCount) },
        ]
      : [
          { label: "Today's sales", value: formatMoney(kpis.todayRevenue ?? 0) },
          { label: 'Transactions today', value: String(kpis.todayTransactions ?? 0) },
          { label: 'Average basket', value: formatMoney(kpis.todayAverageBasket ?? 0) },
          { label: 'Stock units', value: kpis.stockUnits.toLocaleString() },
          { label: 'Stock value', value: formatMoney(kpis.stockValue ?? 0) },
          { label: 'Low stock lines', value: String(kpis.lowStockCount) },
          { label: 'Staff assigned', value: String(kpis.staffCount ?? 0) },
          { label: 'Products stocked', value: String(kpis.productCount) },
        ];

  return (
    <SidePanel isOpen={isOpen} onClose={onClose} title="Branch Dashboard" width="640px">
      <div className="flex flex-col gap-4">
        {/* Header */}
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-5">
          <div className="flex items-start gap-3">
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${
              detail.type === 'head_office'
                ? 'bg-violet-500/10 text-violet-400'
                : 'bg-[var(--primary-soft)] text-[var(--primary)]'
            }`}>
              <IconStore size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[16px] font-bold text-[var(--text)] truncate">{detail.name}</h3>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary-soft)] text-[var(--primary)]">
                  {detail.type === 'head_office' ? 'Head Office' : 'Branch'}
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                  detail.status === 'active'
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : 'bg-[var(--input-bg)] text-muted'
                }`}>
                  {detail.status === 'active' ? 'Active' : 'Inactive'}
                </span>
                {detail.isDefault && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">Default</span>
                )}
                {readOnly && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--warning-soft)] text-[var(--warning)]">Read-only</span>
                )}
              </div>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[12px] text-muted">
                <span className="flex items-center gap-1.5"><IconMapPin size={12} /> {detail.address || 'No address'}</span>
                <span className="flex items-center gap-1.5"><IconPhone size={12} /> {detail.phone || 'No phone'}</span>
                <span className="flex items-center gap-1.5"><IconUser size={12} /> Manager: {detail.managerName || detail.manager || '—'}</span>
                {!readOnly && (
                  <span className="flex items-center gap-1.5 min-w-0">
                    <IconLock size={12} />
                    <span className="truncate">
                      Login: {detail.login?.email || 'No login set up'}
                      {detail.login && !detail.login.enabled ? ' (disabled)' : ''}
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Branch manager — a label, not a role: naming someone here
              changes no permissions. The linked staff member is shown
              first; a typed-in name from before the picker existed is
              the fallback. Super admin only, and never on a read-only
              (other-branch) view. */}
          <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-subtle">Branch manager</div>
                <div className="mt-1 text-[13px] font-semibold text-[var(--text)]">
                  {detail.managerName ?? detail.manager ?? 'No branch manager yet'}
                </div>
                {detail.managerName ? (
                  <div className="text-[11px] text-subtle">Linked staff member — shown as branch manager wherever staff are listed.</div>
                ) : detail.manager ? (
                  <div className="text-[11px] text-subtle">Name only, typed in before — pick a staff member to link them.</div>
                ) : (
                  <div className="text-[11px] text-subtle">Pick a staff member of this branch to name them its manager.</div>
                )}
              </div>
              {canManage && !readOnly && (
                <button
                  type="button"
                  onClick={() => setIsManagerPickerOpen(true)}
                  className="flex h-9 items-center rounded-lg bg-[var(--primary)] px-3.5 text-[12.5px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)]"
                >
                  {detail.managerId ? 'Change branch manager' : 'Choose branch manager'}
                </button>
              )}
            </div>
          </div>

          {/* Quick actions. Read-only (another branch): only checking stock
              and asking for a transfer — no edit, inventory, sales or
              export. Inventory/sales are also scoped/blocked for branch
              logins server-side, so offering them would just error. */}
          <div className="mt-4 flex flex-wrap gap-2">
            {canManage && !readOnly && (
              <button onClick={() => onEdit(branch)} className="btn btn-secondary btn-sm">
                <IconEdit size={12} /> Edit branch / login
              </button>
            )}
            {onNavigate && readOnly && (
              <>
                {canViewProducts && (
                  <button onClick={() => onNavigate('products', branch.id)} className="btn btn-secondary btn-sm">
                    <IconPackage size={12} /> View products
                  </button>
                )}
                {canRequestTransfer && (
                  <button onClick={() => onNavigate('transfers', branch.id)} className="btn btn-secondary btn-sm">
                    <IconRefresh size={12} /> Request transfer
                  </button>
                )}
              </>
            )}
            {onNavigate && !readOnly && (
              <>
                <button onClick={() => onNavigate('inventory', branch.id)} className="btn btn-secondary btn-sm">
                  <IconPackage size={12} /> View inventory
                </button>
                <button onClick={() => onNavigate('transfers', branch.id)} className="btn btn-secondary btn-sm">
                  <IconRefresh size={12} /> Transfer stock
                </button>
                <button onClick={() => onNavigate('orders', branch.id)} className="btn btn-secondary btn-sm">
                  <IconReceipt size={12} /> View sales
                </button>
              </>
            )}
            {canExport && (
              <button onClick={exportExcel} disabled={exporting} className="btn btn-secondary btn-sm disabled:opacity-50">
                <IconDownload size={12} /> {exporting ? 'Generating…' : 'Export inventory Excel'}
              </button>
            )}
          </div>
        </div>

        {isLoading ? (
          <Empty text="Loading branch dashboard…" />
        ) : isError || !data ? (
          <div className="flex flex-col items-center gap-2 px-3 py-6 text-[12px] text-subtle">
            <IconAlertTriangle size={16} />
            Could not load this branch&apos;s dashboard.
            <button onClick={() => refetch()} className="btn btn-secondary btn-sm">Retry</button>
          </div>
        ) : (
          <>
            {readOnly && (
              <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--warning-soft)] px-4 py-3 text-[12px] text-[var(--text)]">
                <IconLock size={14} />
                <span>
                  <strong>Read-only view.</strong> This is another branch — you can check its
                  stock here, but its sales and staff are not shown and it cannot be edited
                  or deleted from your login.
                </span>
              </div>
            )}

            <div className={`grid grid-cols-2 gap-3 ${readOnly ? 'sm:grid-cols-3' : 'sm:grid-cols-4'}`}>
              {kpiCards.map((card) => (
                <div key={card.label} className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3.5">
                  <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1">{card.label}</div>
                  <div className="text-[17px] font-extrabold text-[var(--text)] tabular-nums truncate">{card.value}</div>
                </div>
              ))}
            </div>

            {!readOnly && (
            <Section title="Recent sales">
              {recentOrders.length === 0 ? (
                <Empty text="No sales recorded at this branch yet." />
              ) : (
                <div className="flex flex-col gap-2">
                  {recentOrders.map((order) => (
                    <div key={order.id} className="flex items-center gap-3 px-3 py-2.5 bg-[var(--card)] border border-[var(--border)] rounded-lg">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12px] font-semibold font-mono truncate">{order.orderNumber}</span>
                          <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold capitalize ${statusCls[order.status] ?? statusCls.completed}`}>
                            {order.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-subtle truncate">
                          {new Date(order.createdAt).toLocaleString()} · {order.itemCount} item{order.itemCount === 1 ? '' : 's'}
                          {order.paymentMethod ? ` · ${order.paymentMethod}` : ''}
                        </div>
                      </div>
                      <div className="font-extrabold tabular-nums">{formatMoney(order.total || 0)}</div>
                    </div>
                  ))}
                </div>
              )}
            </Section>
            )}

            {readOnly && (
              <Section title={`Products stocked at this branch (${stockedProducts.length})`}>
                <input
                  className="w-full h-9 px-3 mb-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all"
                  placeholder="Search this branch's products by name or code…"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                />
                {stockedProducts.length === 0 ? (
                  <Empty text="No products stocked at this branch yet." />
                ) : matchingProducts.length === 0 ? (
                  <Empty text={`No product matching "${productSearch.trim()}" at this branch.`} />
                ) : (
                  <div className="flex flex-col gap-2">
                    {matchingProducts.slice(0, 100).map((row) => (
                      <div key={`${row.productId}-${row.size}`} className="flex items-center gap-3 px-3 py-2.5 bg-[var(--card)] border border-[var(--border)] rounded-lg">
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-semibold truncate">
                            {row.name}{row.size ? ` · Size ${row.size}` : ''}
                          </div>
                          <div className="text-[11px] text-subtle">{row.code || 'No code'}</div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          row.quantity === 0
                            ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                            : 'bg-[var(--success-soft)] text-[var(--success)]'
                        }`}>
                          {row.quantity === 0 ? 'Out of stock' : `${row.quantity} in stock`}
                        </span>
                      </div>
                    ))}
                    {matchingProducts.length > 100 && (
                      <div className="px-3 py-2 text-center text-subtle text-[11px]">
                        Showing first 100 of {matchingProducts.length} — search to narrow the list.
                      </div>
                    )}
                  </div>
                )}
              </Section>
            )}

            <Section title="Low stock at this branch">
              {data.lowStock.length === 0 ? (
                <Empty text="Nothing at or below its reorder level." />
              ) : (
                <div className="flex flex-col gap-2">
                  {data.lowStock.map((row) => (
                    <div key={`${row.productId}-${row.size}`} className="flex items-center gap-3 px-3 py-2.5 bg-[var(--card)] border border-[var(--border)] rounded-lg">
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-semibold truncate">
                          {row.name}{row.size ? ` · Size ${row.size}` : ''}
                        </div>
                        <div className="text-[11px] text-subtle">{row.code || 'No code'} · reorder at {row.threshold}</div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        row.quantity === 0
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      }`}>
                        {row.quantity === 0 ? 'Out of stock' : `${row.quantity} left`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            {!readOnly && (
            <>
            <Section title="Recent transfers">
              {recentTransfers.length === 0 ? (
                <Empty text="No transfers in or out of this branch yet." />
              ) : (
                <div className="flex flex-col gap-2">
                  {recentTransfers.map((transfer) => (
                    <div key={transfer.id} className="flex items-center gap-3 px-3 py-2.5 bg-[var(--card)] border border-[var(--border)] rounded-lg">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        transfer.direction === 'in'
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      }`}>
                        {transfer.direction === 'in' ? 'In' : 'Out'}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-semibold truncate">
                          {transfer.direction === 'in' ? 'From' : 'To'} {transfer.otherBranchName}
                        </div>
                        <div className="text-[11px] text-subtle truncate">
                          {transfer.items.map((i) => `${i.quantity} × ${i.productName}${i.size ? ` (${i.size})` : ''}`).join(', ')}
                        </div>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <span className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold capitalize ${statusCls[transfer.status] ?? statusCls.pending}`}>
                          {transfer.status}
                        </span>
                        <div className="text-[10px] text-subtle mt-1">
                          {new Date(transfer.createdAt).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Section>

            <Section title={`Staff at this branch (${staffList.length})`}>
              {onNavigate && data.canViewStaff && (
                <button
                  onClick={() => {
                    try { window.localStorage.setItem('staffBranchFilter', branch.id); } catch {}
                    onNavigate('staff', branch.id);
                  }}
                  className="btn btn-secondary btn-sm mb-3"
                >
                  <IconUser size={12} /> View staff at {branch.name}
                </button>
              )}
              {!data.canViewStaff ? (
                <Empty text="You do not have permission to view staff details." />
              ) : staffList.length === 0 ? (
                <Empty text="No staff assigned to this branch yet." />
              ) : (
                <div className="flex flex-col gap-2">
                  {staffList.map((member) => (
                    <div key={member.id} className="flex items-center gap-3 px-3 py-2.5 bg-[var(--card)] border border-[var(--border)] rounded-lg">
                      <div className="w-8 h-8 rounded-full bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center text-[11px] font-bold flex-shrink-0">
                        {member.name.split(' ').filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-[13px] font-semibold truncate">{member.name}</div>
                        <div className="text-[11px] text-subtle truncate">{member.email}</div>
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted capitalize">
                        {member.role.replace(/-/g, ' ')}
                      </span>
                      {detail.managerId && member.id === detail.managerId && (
                        <span className="inline-flex flex-shrink-0 rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                          Branch manager
                        </span>
                      )}
                      <span className={`w-1.5 h-1.5 rounded-full ${member.status === 'active' ? 'bg-emerald-400' : 'bg-muted/40'}`} />
                    </div>
                  ))}
                </div>
              )}
            </Section>
            </>
            )}
          </>
        )}
      </div>

      <BranchManagerPickerModal
        isOpen={isManagerPickerOpen}
        onClose={() => setIsManagerPickerOpen(false)}
        branch={detail}
      />
    </SidePanel>
  );
}
