'use client';
import { useState, useMemo } from 'react';
import {
  IconSearch, IconPlus, IconRefresh, IconArrowDown, IconAlertTriangle,
} from '@/components/ui/Icons';
import {
  useBranches, useTransfers, useCreateBranch, useActiveBranch,
  getTransferFromName, getTransferToName, getTransferStaffName,
} from '@/lib/hooks';
import { getTransferRef, type TransferStatus } from '@/lib/api/transfers';
import { AddBranchModal } from '@/components/branches/AddBranchModal';
import { BranchFormData } from '@/components/branches/types';
import { NewTransferModal } from './NewTransferModal';
import { useCan } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

const field =
  'h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all';

const fmtDate = (iso: string) => {
  const date = new Date(iso);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    // Transfers are an audit trail — a bare "Dec 5" is ambiguous a year on.
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
};

/** "Female · Size 42" for a sized transfer item, '' when unsized. */
const itemSizeLabel = (item: { size?: string; sex?: string }): string =>
  item.size
    ? `${item.sex ? `${item.sex[0].toUpperCase()}${item.sex.slice(1)} · ` : ''}Size ${item.size}`
    : '';

const STATUS_HINTS: Record<TransferStatus, string> = {
  completed: 'Stock moved and logged at both locations',
  pending: 'Recorded but not confirmed complete — stock may already have moved; check both locations',
  failed: 'Failed and could not be fully rolled back — check stock at both locations',
  cancelled: 'Cancelled — no stock moved',
};

export function TransfersScreen() {
  const { data: branches = [], isLoading: branchesLoading } = useBranches();
  const { activeBranch } = useActiveBranch();
  const [statusFilter, setStatusFilter] = useState<'all' | TransferStatus>('all');
  const {
    data,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useTransfers(statusFilter === 'all' ? undefined : { status: statusFilter });
  const transfers = data?.transfers ?? [];
  const totalTransfers = data?.total ?? transfers.length;
  const { has } = useCan();
  const canTransfer = has('stock:transfer');
  const canMakeBranch = has('branches:manage');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAddBranchOpen, setIsAddBranchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const createBranch = useCreateBranch();

  // A transfer needs two *active* locations — the backend rejects inactive
  // branches, so counting them here would enable a popup that cannot succeed.
  const activeBranchCount = branches.filter((b) => b.status === 'active').length;
  const needsSecondLocation = !branchesLoading && activeBranchCount < 2;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return transfers;
    return transfers.filter((t) =>
      t.items.some(
        (item) =>
          item.productName.toLowerCase().includes(term) ||
          itemSizeLabel(item).toLowerCase().includes(term) ||
          (typeof item.productId === 'object' && item.productId?.sku
            ? item.productId.sku.toLowerCase().includes(term)
            : false)
      ) ||
      (getTransferFromName(t) ?? '').toLowerCase().includes(term) ||
      (getTransferToName(t) ?? '').toLowerCase().includes(term) ||
      (getTransferStaffName(t) ?? '').toLowerCase().includes(term) ||
      t.status.includes(term) ||
      (t.notes ?? '').toLowerCase().includes(term) ||
      getTransferRef(t).toLowerCase().includes(term)
    );
  }, [transfers, search]);

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Stock transfers between locations" />
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
            <IconSearch size={14} />
          </span>
          <input
            className={`${field} w-full pl-8`}
            placeholder="Search by product, location, staff, status or ref…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search transfers"
          />
        </div>
        <select
          className={field}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | TransferStatus)}
          aria-label="Filter transfers by status"
        >
          <option value="all">All statuses</option>
          <option value="completed">Completed</option>
          <option value="pending">Pending</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <button
          onClick={() => refetch()}
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh transfers"
        >
          <IconRefresh size={15} className={isFetching ? 'animate-spin' : undefined} />
        </button>
        {canTransfer && (
          <button
            onClick={() => setIsModalOpen(true)}
            disabled={needsSecondLocation || branchesLoading}
            title={needsSecondLocation ? 'Add a second active location first' : undefined}
            className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-[13px] font-semibold text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: 'var(--primary)' }}
          >
            <IconPlus size={14} /> New Transfer
          </button>
        )}
      </div>

      {needsSecondLocation && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--warning-soft)] px-4 py-3 text-[12px] text-[var(--warning)]">
          <IconAlertTriangle size={14} className="flex-shrink-0" />
          <span className="flex-1 min-w-[220px]">
            A transfer needs somewhere to move stock <em>to</em>. Every new product
            is received at the head office, so add your first branch to start
            sending it out.
          </span>
          {canMakeBranch && (
            <button
              onClick={() => setIsAddBranchOpen(true)}
              className="flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white transition-all"
              style={{ background: 'var(--primary)' }}
            >
              <IconPlus size={13} /> Add Branch
            </button>
          )}
        </div>
      )}

      <div
        className="rounded-2xl border overflow-hidden"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="overflow-x-auto scroll-area">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)' }}>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">When</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Movement</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Items</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Status</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">By</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-subtle text-xs">
                    Loading transfers…
                  </td>
                </tr>
              )}
              {!isLoading && isError && transfers.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-xs">
                    <span className="text-[var(--danger)]">Could not load transfers.</span>{' '}
                    <button
                      onClick={() => refetch()}
                      className="font-semibold underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              )}
              {!isLoading && filtered.length === 0 && !(isError && transfers.length === 0) && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-subtle text-xs">
                    {search || statusFilter !== 'all'
                      ? 'No transfers match that search or filter.'
                      : 'No stock has been moved between locations yet.'}
                  </td>
                </tr>
              )}
              {filtered.map((transfer) => {
                const totalUnits = transfer.items.reduce((sum, item) => sum + item.quantity, 0);
                return (
                  <tr key={transfer.id} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="text-[12px] text-subtle">{fmtDate(transfer.createdAt)}</div>
                      <div className="text-[10px] font-semibold tracking-wide text-subtle">
                        {getTransferRef(transfer)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold whitespace-nowrap">
                        <span>{getTransferFromName(transfer) ?? '—'}</span>
                        {/* Rotated to point right: source → destination. */}
                        <IconArrowDown size={12} className="text-subtle -rotate-90" />
                        <span>{getTransferToName(transfer) ?? '—'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {transfer.items.map((item, i) => (
                          <span
                            key={`${transfer.id}-${i}`}
                            className="px-2 py-0.5 rounded-md text-[11px]"
                            style={{ backgroundColor: 'var(--input-bg)' }}
                          >
                            {item.productName}
                            {itemSizeLabel(item) && (
                              <span className="font-semibold" style={{ color: 'var(--primary)' }}>
                                {' '}· {itemSizeLabel(item)}
                              </span>
                            )}
                            <span className="text-subtle"> ×{item.quantity}</span>
                          </span>
                        ))}
                      </div>
                      <div className="mt-1 text-[11px] text-subtle">
                        {totalUnits} unit{totalUnits === 1 ? '' : 's'} total
                        {transfer.notes ? ` · ${transfer.notes}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span
                        title={STATUS_HINTS[transfer.status]}
                        className={`badge ${
                          transfer.status === 'completed'
                            ? 'badge-success'
                            : transfer.status === 'failed' || transfer.status === 'cancelled'
                              ? 'badge-danger'
                              : 'badge-warning'
                        }`}
                      >
                        {transfer.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[12px] text-subtle whitespace-nowrap">
                      {getTransferStaffName(transfer) ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {totalTransfers > transfers.length && (
          <div
            className="border-t px-4 py-2.5 text-[11px] text-subtle"
            style={{ borderColor: 'var(--border)' }}
          >
            Showing the latest {transfers.length} of {totalTransfers} transfers
            {statusFilter !== 'all' ? ` with status “${statusFilter}”` : ''} — search
            only covers the transfers shown.
          </div>
        )}
      </div>

      {/* Mounted only while open: each open starts a fresh draft with a
          fresh idempotency key, defaulting the source to wherever the
          till is set — that is usually where the stock being moved is. */}
      {isModalOpen && (
        <NewTransferModal
          branches={branches}
          defaultFromBranchId={activeBranch?.id}
          onClose={() => setIsModalOpen(false)}
        />
      )}

      {/* Creating a branch here rather than sending the user off to another
          screen: the whole reason they landed on Transfers is that they need
          a second location, so making them navigate away to get one is the
          same dead end in a different window. */}
      <AddBranchModal
        isOpen={isAddBranchOpen}
        onClose={() => setIsAddBranchOpen(false)}
        onAdd={(data: BranchFormData) => {
          createBranch.mutate(
            {
              name: data.name,
              address: data.address,
              phone: data.phone,
              status: data.status,
              manager: data.manager,
            },
            { onSuccess: () => setIsAddBranchOpen(false) }
          );
        }}
      />
    </div>
  );
}
