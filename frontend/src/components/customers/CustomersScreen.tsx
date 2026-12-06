'use client';
import { useState } from 'react';
import { IconSearch, IconEye, IconHistory, IconPlus } from '@/components/ui/Icons';
import { SidePanel } from '@/components/ui/SidePanel';
import { CustomerHistoryPanel } from './CustomerHistoryPanel';
import { AddCustomerModal } from '@/components/pos/AddCustomerModal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { useCustomersPaged, useCreateCustomer, useBranches, Customer } from '@/lib/hooks';
import { useCan } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { formatMoney } from '@/lib/utils/currency';

const tierBadge: Record<string, string> = {
  platinum: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  gold: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  silver: 'bg-[var(--input-bg)] text-muted',
  bronze: 'bg-[var(--warning-soft)] text-[var(--warning)]',
};

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

export function CustomersScreen() {
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState('all');
  const [branchFilter, setBranchFilter] = useState('all');
  const { has, user } = useCan();
  const canManage = has('customers:manage');
  // Branch login / cashier: the server scopes the list to their branch's
  // customers (same list the POS picker reads). Manager/admin see all
  // branches and get the branch filter instead.
  const isBranchScoped = !has('pos:any-branch');
  const { data: branches = [] } = useBranches();
  const ownBranchName = branches.find((b) => b.id === user?.branchId)?.name;
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);

  const createCustomer = useCreateCustomer();

  const [page, setPage] = useState(1);
  const { data: paged, isLoading, isFetching } = useCustomersPaged({
    // Lowercase enum values — 'Platinum' would never match the stored tier.
    tier: tierFilter !== 'all' ? tierFilter : undefined,
    branchId: !isBranchScoped && branchFilter !== 'all' ? branchFilter : undefined,
    search: search || undefined,
    page,
    limit: 25,
  });
  const customers = paged?.items ?? [];
  const pagination = paged?.pagination ?? { page, limit: 25, total: customers.length, pages: 1 };

  const filteredCustomers = customers.filter(customer => {
    const matchesSearch = 
      customer.name.toLowerCase().includes(search.toLowerCase()) ||
      (customer.email?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      (customer.phone?.includes(search) ?? false);
    return matchesSearch;
  });

  const handleViewHistory = (customer: Customer) => {
    setSelectedCustomer(customer);
    setIsHistoryOpen(true);
  };

  const handleAddCustomer = async (data: {
    name: string;
    phone: string;
    email: string;
    address?: string;
    weddingAnniversary?: string;
    proposalAnniversary?: string;
    notes?: string;
  }) => {
    await createCustomer.mutateAsync(data);
  };

  const totalCustomers = pagination.total;
  const loyaltyMembers = customers.filter(c => c.tier !== 'bronze').length;
  const totalSpent = customers.reduce((sum, c) => sum + (c.totalSpent || 0), 0);
  // Real figure from this page's data (the old card showed a hard-coded 312).
  const [activeSince] = useState(() => Date.now() - 30 * 24 * 60 * 60 * 1000);
  const active30d = customers.filter(c => {
    if (!c.lastVisit) return false;
    const when = new Date(c.lastVisit).getTime();
    return !Number.isNaN(when) && when >= activeSince;
  }).length;

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Customers" />
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Customers</div>
          <div className="text-[24px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : totalCustomers.toLocaleString()}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Active (30d, this page)</div>
          <div className="text-[24px] font-extrabold text-[var(--success)]">{isLoading ? '...' : active30d}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Avg. Lifetime Value (this page)</div>
          <div className="text-[24px] font-extrabold text-[var(--text)]">{isLoading ? '...' : formatMoney(customers.length ? totalSpent / customers.length : 0, 0)}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Loyalty Members (this page)</div>
          <div className="text-[24px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : loyaltyMembers.toLocaleString()}</div>
        </div>
      </div>

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)] flex-wrap">
          <div className="relative flex-1">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconSearch size={14} />
            </span>
            <input
              className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all"
              placeholder="Search customers..."
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <select className={selectCls} value={tierFilter} onChange={e => { setTierFilter(e.target.value); setPage(1); }}>
            <option value="all">All Tiers</option>
            <option value="platinum">Platinum</option>
            <option value="gold">Gold</option>
            <option value="silver">Silver</option>
            <option value="bronze">Bronze</option>
          </select>
          {!isBranchScoped && (
            <select
              className={selectCls}
              value={branchFilter}
              onChange={e => { setBranchFilter(e.target.value); setPage(1); }}
              aria-label="Filter customers by home branch"
            >
              <option value="all">All Branches</option>
              {branches.map(branch => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}{branch.type === 'head_office' ? ' (HQ)' : ''}
                </option>
              ))}
              <option value="unassigned">Unassigned (no branch)</option>
            </select>
          )}
          {canManage && (
          <button
            onClick={() => setIsAddOpen(true)}
            className="h-9 px-3 flex items-center gap-1.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all whitespace-nowrap"
          >
            <IconPlus size={14} />
            Add Customer
          </button>
          )}
        </div>
        {isBranchScoped && ownBranchName && (
          <div className="px-4 py-2 text-[12px] text-subtle border-b border-[var(--border)]">
            Showing customers of <strong className="text-muted">{ownBranchName}</strong> (your branch) only.
            New customers you add belong to this branch.
          </div>
        )}

        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={5} cols={8} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Customer', 'Phone', 'Branch', 'Tier', 'Visits', 'Total Spent', 'Last Visit', 'Actions'].map(h => (
                    <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredCustomers.map(customer => (
                  <tr key={customer.id} className="hover:bg-[var(--input-bg)] transition-colors">
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <div className="flex items-center gap-2.5">
                        <div className="w-[30px] h-[30px] rounded-full bg-[var(--primary)] flex items-center justify-center text-[10px] font-extrabold text-white flex-shrink-0">
                          {customer.name.split(' ').map(n => n[0]).join('')}
                        </div>
                        <div>
                          <div className="font-semibold text-[var(--text)] text-[13px]">{customer.name}</div>
                          <div className="text-[10px] text-subtle">{customer.email || '-'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-muted text-xs">{customer.phone}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-muted text-xs">
                      {customer.branchName
                        ? customer.branchName
                        : customer.branches && customer.branches.length > 0
                          ? customer.branches.join(', ')
                          : <span className="text-subtle">Unassigned</span>}
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${tierBadge[customer.tier]}`}>
                        ★ {customer.tier.charAt(0).toUpperCase() + customer.tier.slice(1)}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] tabular-nums text-[var(--text)] text-xs">{customer.visitCount || 0}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] font-bold text-[var(--success)] tabular-nums text-xs">{formatMoney(customer.totalSpent || 0, 0)}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] text-xs text-subtle">{customer.lastVisit || '-'}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleViewHistory(customer)}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--primary)] hover:bg-[var(--primary-soft)] transition-all"
                          title="View Purchase History"
                        >
                          <IconHistory size={14} />
                        </button>
                        <button
                          onClick={() => handleViewHistory(customer)}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] transition-all"
                          title="View Details"
                        >
                          <IconEye size={14} />
                        </button>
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
          showing={filteredCustomers.length}
          noun="customers"
          onPageChange={setPage}
          isFetching={isFetching}
        />
      </div>

      <SidePanel
        isOpen={isHistoryOpen}
        onClose={() => {
          setIsHistoryOpen(false);
          setSelectedCustomer(null);
        }}
        title={`Purchase History — ${selectedCustomer?.name || ''}`}
        width="520px"
      >
        <CustomerHistoryPanel customer={selectedCustomer} />
      </SidePanel>

      <AddCustomerModal
        isOpen={isAddOpen}
        onClose={() => setIsAddOpen(false)}
        onAdd={handleAddCustomer}
      />
    </div>
  );
}
