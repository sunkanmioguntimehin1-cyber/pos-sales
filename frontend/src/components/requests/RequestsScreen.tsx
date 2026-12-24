'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  useRequests,
  useBranches,
  useApproveDiscountRequest,
  useRejectDiscountRequest,
  useApproveTransferRequest,
  useRejectTransferRequest,
  useApproveRoleDeleteRequest,
  useRejectRoleDeleteRequest,
  REQUEST_KIND_LABELS,
  REQUEST_STATUS_LABELS,
  type UnifiedRequest,
  type RequestKind,
  type RequestStatus,
} from '@/lib/hooks';
import { leaveApi } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { useCan, isSuperAdmin } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  approved: 'bg-[var(--success-soft)] text-[var(--success)]',
  rejected: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  cancelled: 'bg-[var(--input-bg)] text-muted',
  used: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  withdrawn: 'bg-[var(--input-bg)] text-muted',
  active: 'bg-[var(--primary-soft)] text-[var(--primary)]',
};

const KIND_BADGE: Record<RequestKind, string> = {
  leave: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  discount: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  transfer: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  'role-delete': 'bg-[var(--danger-soft)] text-[var(--danger)]',
  'off-day': 'bg-[var(--input-bg)] text-muted',
};

function timeAgo(dateStr: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function fmtDateTime(dateStr?: string): string {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const TYPE_OPTIONS: { value: '' | RequestKind; label: string }[] = [
  { value: '', label: 'All types' },
  { value: 'leave', label: 'Leave' },
  { value: 'discount', label: 'Discount' },
  { value: 'transfer', label: 'Transfer' },
  { value: 'role-delete', label: 'Role deletion' },
  { value: 'off-day', label: 'Off day' },
];

const STATUS_OPTIONS: { value: '' | RequestStatus; label: string }[] = [
  { value: '', label: 'All statuses' },
  { value: 'pending', label: 'Waiting for approval' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'used', label: 'Used' },
  { value: 'withdrawn', label: 'Withdrawn' },
  { value: 'active', label: 'Off day' },
];

/**
 * Requests — one per-branch overview of every request and approval in
 * the app (leave, discount, transfer, role deletion, off days).
 *
 * Read-only overview: deciding an item calls that kind's own endpoint
 * with its existing permission and branch-scope checks — the server
 * there is still the enforcer, and a refusal surfaces as an error
 * instead of a silent no-op. The buttons below are only shown where
 * the viewer can plausibly decide (right permission, right branch,
 * still pending); off days are view-only records and never get buttons.
 * Discount notification links point here
 * (`/dashboard?section=requests&discountRequestId=…`): the module
 * opens with that request expanded and highlighted.
 */
export function RequestsScreen({
  highlightDiscountRequestId,
}: {
  /** From a discount notification link (?discountRequestId=): open with that request expanded and highlighted. */
  highlightDiscountRequestId?: string | null;
} = {}) {
  const user = useAuthStore((s) => s.user);
  const { has } = useCan();
  const queryClient = useQueryClient();

  const [branchId, setBranchId] = useState('');
  const [type, setType] = useState<'' | RequestKind>(highlightDiscountRequestId ? 'discount' : '');
  const [status, setStatus] = useState<'' | RequestStatus>('');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(1);
  // A highlighted request from a notification link: initial only — the
  // page remounts the Requests screen on navigation, so the prop never
  // changes under a live list. It clears once the approver acts on it
  // or collapses the row.
  const [highlightedId, setHighlightedId] = useState<string | null>(
    highlightDiscountRequestId ? `discount:${highlightDiscountRequestId}` : null,
  );
  const [expandedId, setExpandedId] = useState<string | null>(highlightedId);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');

  const { data: branches = [] } = useBranches();
  const { data, isLoading } = useRequests({
    branchId: branchId || undefined,
    type: type || undefined,
    status: status || undefined,
    search: search || undefined,
    page,
    limit: 20,
  });

  const requests = data?.requests ?? [];
  const pagination = data?.pagination;
  const isSystem = isSuperAdmin(user);

  const approveDiscount = useApproveDiscountRequest();
  const rejectDiscount = useRejectDiscountRequest();
  const approveTransfer = useApproveTransferRequest();
  const rejectTransfer = useRejectTransferRequest();
  const approveRoleDelete = useApproveRoleDeleteRequest();
  const rejectRoleDelete = useRejectRoleDeleteRequest();
  const decideLeave = useMutation({
    mutationFn: ({ item, approve, note }: { item: UnifiedRequest; approve: boolean; note?: string }) =>
      approve
        ? leaveApi.approveRequest(item.entityId, note)
        : leaveApi.rejectRequest(item.entityId, note ?? ''),
    onSuccess: () => toast.success('Leave request decided'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['requests'] });
    },
  });
  const anyDeciding =
    approveDiscount.isPending ||
    rejectDiscount.isPending ||
    approveTransfer.isPending ||
    rejectTransfer.isPending ||
    approveRoleDelete.isPending ||
    rejectRoleDelete.isPending ||
    decideLeave.isPending;

  /** Whether the viewer may plausibly decide this item. The decide
      endpoints re-check everything server-side; this only hides buttons
      the viewer clearly cannot use. Off days are never decidable. */
  const canDecide = (item: UnifiedRequest): boolean => {
    if (item.status !== 'pending' || item.kind === 'off-day') return false;
    const scopeBranch = item.decideBranchId ?? item.branchId;
    const inScope = isSystem || (scopeBranch && user?.branchId && scopeBranch === user.branchId);
    switch (item.kind) {
      case 'leave':
        return has('leave:manage') && !!inScope;
      case 'discount':
        return has('discounts:manage') && !!inScope;
      case 'transfer':
        // A transfer is decided at its source branch, and nobody
        // decides their own request (server rule, mirrored here).
        return (
          has('stock:transfer') &&
          !!inScope &&
          !(item.requestedBy === user?.id && !isSystem)
        );
      case 'role-delete':
        return isSystem;
      default:
        return false;
    }
  };

  const handleApprove = async (item: UnifiedRequest) => {
    try {
      switch (item.kind) {
        case 'leave':
          await decideLeave.mutateAsync({ item, approve: true });
          break;
        case 'discount':
          await approveDiscount.mutateAsync({ requestId: item.entityId });
          break;
        case 'transfer':
          await approveTransfer.mutateAsync(item.entityId);
          break;
        case 'role-delete':
          await approveRoleDelete.mutateAsync({ requestId: item.entityId });
          break;
        default:
          return;
      }
      queryClient.invalidateQueries({ queryKey: ['requests'] });
      setHighlightedId(null);
      setExpandedId(null);
    } catch {
      // The interceptor already surfaces the server error.
    }
  };

  const handleReject = async (item: UnifiedRequest) => {
    const note = rejectNote.trim();
    if (!note) return;
    try {
      switch (item.kind) {
        case 'leave':
          await decideLeave.mutateAsync({ item, approve: false, note });
          break;
        case 'discount':
          await rejectDiscount.mutateAsync({ requestId: item.entityId, note });
          break;
        case 'transfer':
          await rejectTransfer.mutateAsync({ requestId: item.entityId, reason: note });
          break;
        case 'role-delete':
          await rejectRoleDelete.mutateAsync({ requestId: item.entityId, reviewNote: note });
          break;
        default:
          return;
      }
      queryClient.invalidateQueries({ queryKey: ['requests'] });
      setRejectingId(null);
      setRejectNote('');
      setHighlightedId(null);
      setExpandedId(null);
    } catch {
      // The interceptor already surfaces the server error.
    }
  };

  const applyFilters = () => {
    setSearch(searchInput.trim());
    setPage(1);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 shadow-[var(--shadow-xs)]">
        <SectionBar title="Requests" />
        <p className="mt-1 text-[12px] leading-relaxed text-muted">
          Every request and approval in the app, per branch — leave,
          discounts, stock transfers, role deletions and off days.
          Deciding still happens under each kind&apos;s own rules; this
          screen is the overview, and off days are view-only.
        </p>

        <div className="mt-3 flex flex-wrap items-end gap-2">
          {isSystem && (
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">Branch</span>
              <select
                value={branchId}
                onChange={(e) => {
                  setBranchId(e.target.value);
                  setPage(1);
                }}
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--primary)]"
              >
                <option value="">All branches</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">Type</span>
            <select
              value={type}
              onChange={(e) => {
                setType(e.target.value as '' | RequestKind);
                setPage(1);
              }}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--primary)]"
            >
              {TYPE_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">Status</span>
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as '' | RequestStatus);
                setPage(1);
              }}
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--primary)]"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-[180px] flex-1 flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">Search</span>
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyFilters();
              }}
              placeholder="Name, product, role…"
              className="h-9 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none placeholder:text-subtle focus:border-[var(--primary)]"
            />
          </label>
          <button
            type="button"
            onClick={applyFilters}
            className="flex h-9 items-center rounded-lg bg-[var(--primary)] px-4 text-[13px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)]"
          >
            Search
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {isLoading ? (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-[13px] text-subtle">
            Loading requests…
          </div>
        ) : requests.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-[13px] text-subtle">
            No requests match these filters.
          </div>
        ) : (
          requests.map((item) => {
            const expanded = expandedId === item.id;
            const decidable = canDecide(item);
            return (
              <div
                key={item.id}
                className={`rounded-2xl border bg-[var(--card)] shadow-[var(--shadow-xs)] ${
                  item.id === highlightedId
                    ? 'border-[var(--primary)] ring-2 ring-[color-mix(in_srgb,var(--primary)_35%,transparent)]'
                    : 'border-[var(--border)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (expanded) setHighlightedId(null);
                    setExpandedId(expanded ? null : item.id);
                  }}
                  className="flex w-full flex-wrap items-start justify-between gap-2 px-4 py-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${KIND_BADGE[item.kind]}`}
                      >
                        {REQUEST_KIND_LABELS[item.kind]}
                      </span>
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[item.status] ?? STATUS_BADGE.cancelled}`}
                      >
                        {REQUEST_STATUS_LABELS[item.status]}
                        {item.expired ? ' — expired' : ''}
                      </span>
                      <span className="text-[11px] text-subtle">{timeAgo(item.createdAt)}</span>
                    </div>
                    <div className="mt-1 text-[13.5px] font-semibold leading-snug text-[var(--text)]">
                      {item.summary}
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-subtle">
                      {item.requestedByName ?? 'Unknown'}
                      {item.branchName ? ` · ${item.branchName}` : ''}
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-[var(--primary)]">
                    {expanded ? 'Hide' : 'Details'}
                  </span>
                </button>

                {expanded && (
                  <div className="border-t border-[var(--border)] px-4 py-3">
                    <div className="flex flex-col gap-1 text-[12px] text-muted">
                      <div>
                        <span className="font-semibold text-[var(--text)]">Requested by: </span>
                        {item.requestedByName ?? 'Unknown'}
                        {item.branchName ? ` (${item.branchName})` : ''}
                      </div>
                      <div>
                        <span className="font-semibold text-[var(--text)]">Requested: </span>
                        {fmtDateTime(item.createdAt)}
                      </div>
                      {item.decidedByName && (
                        <div>
                          <span className="font-semibold text-[var(--text)]">Decided by: </span>
                          {item.decidedByName}
                          {item.decidedAt ? ` · ${fmtDateTime(item.decidedAt)}` : ''}
                        </div>
                      )}
                      {item.note && (
                        <div>
                          <span className="font-semibold text-[var(--text)]">Note: </span>
                          “{item.note}”
                        </div>
                      )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {decidable && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleApprove(item)}
                            disabled={anyDeciding}
                            className="flex h-9 items-center rounded-lg bg-[var(--success)] px-4 text-[13px] font-semibold text-white transition-all hover:brightness-105 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          {rejectingId === item.id ? (
                            <span className="flex flex-1 flex-wrap items-center gap-2">
                              <input
                                value={rejectNote}
                                onChange={(e) => setRejectNote(e.target.value)}
                                placeholder="Why is this rejected? (required)"
                                className="h-9 min-w-[200px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none placeholder:text-subtle focus:border-[var(--primary)]"
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => void handleReject(item)}
                                disabled={!rejectNote.trim() || anyDeciding}
                                className="flex h-9 items-center rounded-lg bg-[var(--danger)] px-4 text-[13px] font-semibold text-white transition-all disabled:opacity-50"
                              >
                                Reject with this note
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectingId(null);
                                  setRejectNote('');
                                }}
                                className="flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[12.5px] font-semibold text-muted"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(item.id);
                                setRejectNote('');
                              }}
                              disabled={anyDeciding}
                              className="flex h-9 items-center rounded-lg border border-[color-mix(in_srgb,var(--danger)_40%,transparent)] bg-[var(--danger-soft)] px-4 text-[13px] font-semibold text-[var(--danger)] transition-all disabled:opacity-50"
                            >
                              Reject
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {pagination && pagination.pages > 1 && (
          <div className="flex items-center justify-between px-1 text-[12px] text-muted">
            <span>
              Page {pagination.page} of {pagination.pages} · {pagination.total} request
              {pagination.total === 1 ? '' : 's'}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 font-semibold disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pagination.pages, p + 1))}
                disabled={page >= pagination.pages}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 font-semibold disabled:opacity-40"
              >
                Next
              </button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
