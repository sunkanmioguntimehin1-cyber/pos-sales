'use client';
import { useState } from 'react';
import {
  useDiscountRequests,
  useApproveDiscountRequest,
  useRejectDiscountRequest,
  DISCOUNT_REQUEST_STATUS_LABELS,
  type DiscountRequest,
} from '@/lib/hooks';
import { SectionBar } from '@/components/shared/SectionBar';
import { formatMoney } from '@/lib/utils/currency';

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  approved: 'bg-[var(--success-soft)] text-[var(--success)]',
  rejected: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  cancelled: 'bg-[var(--input-bg)] text-muted',
  used: 'bg-[var(--primary-soft)] text-[var(--primary)]',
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

/**
 * Discount requests — where a super admin / admin decides them.
 *
 * Shown on the Sales screen only to approvers (`discounts:manage`
 * holders and the system roles). Pending requests come first with
 * Approve / Reject; rejecting asks for a note, because the staff
 * member at the till deserves to know why. Decided requests follow
 * underneath. A notification link opens this panel with the request
 * highlighted (`highlightRequestId`).
 */
export function DiscountRequestsPanel({ highlightRequestId }: { highlightRequestId?: string | null }) {
  // Re-poll while the panel is open so a request from a till appears
  // without the approver having to refresh the page.
  const { data, isLoading } = useDiscountRequests({ refetchInterval: 30_000 });
  const approve = useApproveDiscountRequest();
  const reject = useRejectDiscountRequest();
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  // A highlighted request from a notification link: initial only — the
  // page remounts the Sales screen on navigation, so the prop never
  // changes under a live panel. It clears once the approver acts on it.
  const [highlighted, setHighlighted] = useState<string | null>(highlightRequestId ?? null);

  const requests = data?.requests ?? [];
  const pending = requests
    .filter((r) => r.status === 'pending')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const decided = requests
    .filter((r) => r.status !== 'pending')
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 10);

  const handleReject = async (request: DiscountRequest) => {
    if (!rejectNote.trim()) return;
    await reject.mutateAsync({ requestId: request.id, note: rejectNote.trim() });
    setRejectingId(null);
    setRejectNote('');
    setHighlighted(null);
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 shadow-[var(--shadow-xs)]">
      <SectionBar title="Discount requests" />
      <p className="text-[12px] leading-relaxed text-muted">
        The branch asks for a discount per sale and you approve or reject
        it here. An approval is good for that sale only, for one hour.
      </p>

      {isLoading ? (
        <div className="text-[13px] text-subtle">Loading discount requests…</div>
      ) : pending.length === 0 && decided.length === 0 ? (
        <div className="text-[13px] text-subtle">No discount requests yet.</div>
      ) : (
        <>
          {pending.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="text-[11px] font-bold uppercase tracking-widest text-[var(--warning)]">
                Waiting for approval ({pending.length})
              </div>
              {pending.map((request) => {
                const isHighlighted = highlighted === request.id;
                const busy = approve.isPending || reject.isPending;
                return (
                  <div
                    key={request.id}
                    className={`rounded-xl border p-3 ${
                      isHighlighted
                        ? 'border-[color-mix(in_srgb,var(--primary)_50%,transparent)] bg-[var(--primary-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface-2)]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[14px] font-extrabold tabular-nums text-[var(--text)]">
                          {request.requestedRate}% off
                          <span className="ml-2 text-[12px] font-semibold text-muted">
                            {request.requestedByName ?? 'Till'} · {request.branchName ?? 'Branch'}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-subtle">
                          {request.saleTotal !== undefined
                            ? `Sale of ${formatMoney(request.saleTotal)}${request.itemCount ? ` · ${request.itemCount} item${request.itemCount === 1 ? '' : 's'}` : ''} · `
                            : ''}
                          {timeAgo(request.createdAt)}
                        </div>
                        {request.reason && (
                          <div className="mt-1 text-[12px] leading-relaxed text-muted">“{request.reason}”</div>
                        )}
                      </div>
                      <span className={`inline-flex flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[request.status]}`}>
                        {DISCOUNT_REQUEST_STATUS_LABELS[request.status]}
                      </span>
                    </div>

                    {rejectingId === request.id ? (
                      <div className="mt-3 flex flex-col gap-2">
                        <input
                          type="text"
                          value={rejectNote}
                          maxLength={500}
                          onChange={(e) => setRejectNote(e.target.value)}
                          placeholder="Why is this discount rejected? (required)"
                          autoFocus
                          className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none placeholder:text-subtle focus:border-[var(--primary)]"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => void handleReject(request)}
                            disabled={!rejectNote.trim() || busy}
                            className="flex h-9 items-center rounded-lg bg-[var(--danger)] px-4 text-[13px] font-semibold text-white transition-all hover:brightness-105 disabled:opacity-50"
                          >
                            {reject.isPending ? 'Rejecting…' : 'Reject with this note'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(null);
                              setRejectNote('');
                            }}
                            disabled={busy}
                            className="flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-muted transition-all hover:text-[var(--text)] disabled:opacity-50"
                          >
                            Back
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setHighlighted(null);
                            void approve.mutateAsync({ requestId: request.id });
                          }}
                          disabled={busy}
                          className="flex h-9 items-center rounded-lg bg-[var(--success)] px-4 text-[13px] font-semibold text-white transition-all hover:brightness-105 disabled:opacity-50"
                        >
                          {approve.isPending ? 'Approving…' : 'Approve'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(request.id);
                            setRejectNote('');
                          }}
                          disabled={busy}
                          className="flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-[var(--danger)] transition-all hover:bg-[var(--danger-soft)] disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {decided.length > 0 && (
            <div className="flex flex-col gap-2">
              <div className="text-[11px] font-bold uppercase tracking-widest text-subtle">
                Decided
              </div>
              {decided.map((request) => (
                <div
                  key={request.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2"
                >
                  <div className="min-w-0 text-[12.5px] text-muted">
                    <span className="font-bold text-[var(--text)]">{request.requestedRate}% off</span>
                    {' · '}
                    {request.requestedByName ?? 'Till'} · {request.branchName ?? 'Branch'}
                    {request.decidedByName ? ` · decided by ${request.decidedByName}` : ''}
                    {request.decisionNote ? ` — “${request.decisionNote}”` : ''}
                    <span className="text-subtle"> · {timeAgo(request.createdAt)}</span>
                  </div>
                  <span className={`inline-flex flex-shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[request.status]}`}>
                    {DISCOUNT_REQUEST_STATUS_LABELS[request.status]}
                    {request.status === 'approved' && request.expired ? ' (expired)' : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
