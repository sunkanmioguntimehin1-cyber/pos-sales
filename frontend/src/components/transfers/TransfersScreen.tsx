'use client';
import { useState, useMemo } from 'react';
import {
  IconSearch, IconPlus, IconRefresh, IconArrowDown, IconAlertTriangle,
} from '@/components/ui/Icons';
import {
  useBranches, useTransfers, useCreateBranch, useActiveBranch,
  useTransferRequests, useApproveTransferRequest, useRejectTransferRequest,
  useCancelTransferRequest, type TransferRequest,
  getTransferFromName, getTransferToName, getTransferStaffName,
} from '@/lib/hooks';
import toast from 'react-hot-toast';
import { getTransferRef, type TransferStatus } from '@/lib/api/transfers';
import { AddBranchModal } from '@/components/branches/AddBranchModal';
import { BranchFormData } from '@/components/branches/types';
import { NewTransferModal } from './NewTransferModal';
import { RequestTransferModal } from './RequestTransferModal';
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

/** Populated ref helpers for transfer requests (same shapes as transfers). */
const refName = (value: unknown): string | undefined =>
  value && typeof value === 'object' ? (value as { name?: string }).name : undefined;
const refId = (value: unknown): string | undefined =>
  value && typeof value === 'object'
    ? (value as { id?: string; _id?: string }).id ?? (value as { _id?: string })._id
    : typeof value === 'string'
      ? value
      : undefined;

const REQUEST_STATUS_BADGE: Record<TransferRequest['status'], string> = {
  pending: 'badge-warning',
  approved: 'badge-success',
  rejected: 'badge-danger',
  cancelled: 'badge-danger',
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
  const { has, user, isSuperAdmin } = useCan();
  const canTransfer = has('stock:transfer');
  const canRequest = has('transfers:request');
  const canMakeBranch = has('branches:manage');
  // Branch-scoped callers (branch login / cashier) only ever receive
  // their own branch's transfers and requests — the server scopes both
  // lists; this only drives the wording and which buttons make sense.
  const isBranchScoped = !has('pos:any-branch');
  const ownBranchId = isBranchScoped ? user?.branchId ?? null : null;
  const ownBranchName = branches.find((b) => b.id === ownBranchId)?.name;

  const { data: requestData, isLoading: requestsLoading } = useTransferRequests();
  const transferRequests = requestData?.requests ?? [];
  const approveRequest = useApproveTransferRequest();
  const rejectRequest = useRejectTransferRequest();
  const cancelRequest = useCancelTransferRequest();
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  /** Mirrors the server: stock:transfer + source-branch/any-branch, never own request. */
  const canDecide = (request: TransferRequest) => {
    if (!canTransfer || request.status !== 'pending') return false;
    if (isBranchScoped && refId(request.fromBranchId) !== ownBranchId) return false;
    if (!isSuperAdmin && refId(request.requestedBy) === user?.id) return false;
    return true;
  };

  const handleApprove = async (request: TransferRequest) => {
    try {
      await approveRequest.mutateAsync(request.id);
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(message || 'Could not approve the request');
    }
  };

  const handleReject = async (request: TransferRequest) => {
    if (!rejectReason.trim()) {
      toast.error('Give a reason — the requesting branch sees it');
      return;
    }
    try {
      await rejectRequest.mutateAsync({ requestId: request.id, reason: rejectReason.trim() });
      setRejectingId(null);
      setRejectReason('');
    } catch (err) {
      const message = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      toast.error(message || 'Could not reject the request');
    }
  };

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
        {canRequest && (
          <button
            onClick={() => setIsRequestModalOpen(true)}
            disabled={needsSecondLocation || branchesLoading}
            title={needsSecondLocation ? 'Add a second active location first' : 'Ask another branch or HQ to send stock here'}
            className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-[13px] font-semibold border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconPlus size={14} /> Request Transfer
          </button>
        )}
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

      {isBranchScoped && ownBranchName && (
        <p className="text-[12px] text-subtle">
          Showing transfers and requests involving <strong className="text-muted">{ownBranchName}</strong> only.
          Use <strong className="text-muted">Request Transfer</strong> to ask another branch or HQ for stock.
        </p>
      )}

      {/* Transfer requests: pending ones a branch is waiting on, with the
          decision buttons for whoever may move stock out of the source. */}
      <div
        className="rounded-2xl border overflow-hidden"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="px-4 py-3 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[13px] font-bold text-[var(--text)]">Transfer requests</h3>
          {transferRequests.some((r) => r.status === 'pending') && (
            <span className="badge badge-warning">
              {transferRequests.filter((r) => r.status === 'pending').length} pending
            </span>
          )}
        </div>
        <div className="overflow-x-auto scroll-area">
          <table className="w-full min-w-[720px]">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)' }}>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">When</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Request</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Product</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Status</th>
                <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">By</th>
                <th className="px-4 py-3 text-right text-[10px] font-bold uppercase tracking-widest text-subtle">Actions</th>
              </tr>
            </thead>
            <tbody>
              {requestsLoading && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-subtle text-xs">Loading requests…</td></tr>
              )}
              {!requestsLoading && transferRequests.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-subtle text-xs">
                    No transfer requests yet.{canRequest ? ' Use Request Transfer to ask another branch for stock.' : ''}
                  </td>
                </tr>
              )}
              {transferRequests.map((request) => (
                <tr key={request.id} className="border-b last:border-0 align-top" style={{ borderColor: 'var(--border)' }}>
                  <td className="px-4 py-3 whitespace-nowrap text-[12px] text-subtle">{fmtDate(request.createdAt)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold whitespace-nowrap">
                      <span>{refName(request.fromBranchId) ?? '—'}</span>
                      <IconArrowDown size={12} className="text-subtle -rotate-90" />
                      <span>{refName(request.toBranchId) ?? '—'}</span>
                    </div>
                    {isBranchScoped && (
                      <div className="text-[11px] text-subtle">
                        {refId(request.toBranchId) === ownBranchId ? 'Incoming request' : 'Outgoing request'}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded-md text-[11px]" style={{ backgroundColor: 'var(--input-bg)' }}>
                      {request.productName}
                      {request.size && (
                        <span className="font-semibold" style={{ color: 'var(--primary)' }}> · Size {request.size}</span>
                      )}
                      <span className="text-subtle"> ×{request.quantity}</span>
                    </span>
                    {request.note && <div className="mt-1 text-[11px] text-subtle">{request.note}</div>}
                    {request.status === 'pending' && typeof request.availableAtRequest === 'number' && request.availableAtRequest < request.quantity && (
                      <div className="mt-1 text-[11px] text-[var(--warning)]">
                        Only {request.availableAtRequest} at the source when requested
                      </div>
                    )}
                    {request.status === 'rejected' && request.rejectionReason && (
                      <div className="mt-1 text-[11px] text-[var(--danger)]">Reason: {request.rejectionReason}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className={`badge ${REQUEST_STATUS_BADGE[request.status]}`}>{request.status}</span>
                  </td>
                  <td className="px-4 py-3 text-[12px] text-subtle whitespace-nowrap">
                    {refName(request.requestedBy) ?? '—'}
                    {request.decidedBy && request.status !== 'pending' && (
                      <div className="text-[11px]">decided by {refName(request.decidedBy) ?? '—'}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-right">
                    {canDecide(request) && rejectingId !== request.id && (
                      <span className="inline-flex gap-1.5">
                        <button
                          onClick={() => handleApprove(request)}
                          disabled={approveRequest.isPending}
                          className="h-8 px-3 rounded-lg text-[12px] font-semibold text-white disabled:opacity-50"
                          style={{ background: 'var(--primary)' }}
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => { setRejectingId(request.id); setRejectReason(''); }}
                          className="h-8 px-3 rounded-lg text-[12px] font-semibold border border-[var(--border-strong)] bg-[var(--surface-2)] text-muted hover:text-[var(--danger)]"
                        >
                          Reject
                        </button>
                      </span>
                    )}
                    {canDecide(request) && rejectingId === request.id && (
                      <span className="inline-flex items-center gap-1.5">
                        <input
                          className={`${field} w-44`}
                          placeholder="Reason (requester sees it)"
                          value={rejectReason}
                          maxLength={500}
                          onChange={(e) => setRejectReason(e.target.value)}
                          aria-label="Rejection reason"
                        />
                        <button
                          onClick={() => handleReject(request)}
                          disabled={rejectRequest.isPending}
                          className="h-8 px-3 rounded-lg text-[12px] font-semibold text-white bg-[var(--danger)] disabled:opacity-50"
                        >
                          Reject
                        </button>
                        <button
                          onClick={() => setRejectingId(null)}
                          className="h-8 px-2.5 rounded-lg text-[12px] font-semibold text-muted"
                        >
                          Back
                        </button>
                      </span>
                    )}
                    {request.status === 'pending' && refId(request.requestedBy) === user?.id && (
                      <button
                        onClick={() => cancelRequest.mutate(request.id)}
                        disabled={cancelRequest.isPending}
                        className="h-8 px-3 rounded-lg text-[12px] font-semibold text-muted hover:text-[var(--danger)] disabled:opacity-50"
                      >
                        Cancel request
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
      {isRequestModalOpen && (
        <RequestTransferModal
          branches={branches}
          ownBranchId={ownBranchId}
          onClose={() => setIsRequestModalOpen(false)}
        />
      )}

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
