'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconCheck, IconShield, IconX } from '@/components/ui/Icons';
import type { RoleDeleteRequest } from '@/lib/api/roles';
import {
  useRoleDeleteRequests,
  useApproveRoleDeleteRequest,
  useRejectRoleDeleteRequest,
} from '@/lib/hooks/useRoles';
import { formLabelCls } from '@/components/shared/SectionBar';

const textareaCls =
  'w-full px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all resize-y';

const STATUS_STYLES: Record<RoleDeleteRequest['status'], string> = {
  pending: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  approved: 'bg-[var(--success-soft)] text-[var(--success)]',
  rejected: 'bg-[var(--danger-soft)] text-[var(--danger)]',
};

function fmtDate(iso: string) {
  const date = new Date(iso);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
  });
}

interface ReviewState {
  request: RoleDeleteRequest;
  action: 'approve' | 'reject';
}

/**
 * The role delete-request queue on the Roles screen.
 *
 * A super admin sees every request — pending ones first, with the pending
 * count badged in the header — and approves (the role is deleted, unless
 * staff still hold it) or rejects with a reason. An admin sees only their
 * own requests, so the status and the super admin's note are how they
 * learn the outcome. The server scopes the list; this only renders it.
 */
export function RoleDeleteRequestsSection({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const { data, isLoading } = useRoleDeleteRequests(true);
  const [review, setReview] = useState<ReviewState | null>(null);

  const requests = data?.requests ?? [];
  const pendingCount = data?.pendingCount ?? 0;

  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
      <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)]">
        <div className="flex-1">
          <p className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-0.5">
            Role delete requests
          </p>
          <p className="text-[12px] text-muted">
            {isSuperAdmin
              ? 'Admins ask here; only you can delete a role. Approve to delete it, or reject with a reason.'
              : 'Your requests to delete a role, and the super admin\u2019s decision on each.'}
          </p>
        </div>
        {pendingCount > 0 && (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[var(--warning-soft)] text-[var(--warning)]">
            <IconShield size={11} />
            {pendingCount} pending
          </span>
        )}
      </div>

      {isLoading ? (
        <p className="px-4 py-6 text-[13px] text-muted">Loading delete requests…</p>
      ) : requests.length === 0 ? (
        <p className="px-4 py-6 text-[13px] text-muted">
          {isSuperAdmin
            ? 'No role delete requests. When an admin asks to delete a role, it will appear here for your approval.'
            : 'You have not requested any role deletions.'}
        </p>
      ) : (
        <div className="flex flex-col divide-y divide-[var(--border)]">
          {requests.map((request) => (
            <div key={request.id} className="px-4 py-3 flex flex-col gap-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-semibold text-[var(--text)]">{request.roleName}</span>
                <span className="text-[11px] text-subtle">{request.roleKey}</span>
                <span
                  className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${STATUS_STYLES[request.status]}`}
                >
                  {request.status}
                </span>
                {request.status === 'pending' && request.memberCount > 0 && (
                  <span className="text-[11px] text-[var(--warning)]">
                    Assigned to {request.memberCount} staff member{request.memberCount === 1 ? '' : 's'} —
                    reassign before approval
                  </span>
                )}
                {isSuperAdmin && request.status === 'pending' && (
                  <span className="ml-auto flex items-center gap-2">
                    <button
                      onClick={() => setReview({ request, action: 'reject' })}
                      className="h-8 flex items-center gap-1 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--danger)] rounded-lg text-[12px] font-semibold transition-all"
                    >
                      <IconX size={12} /> Reject
                    </button>
                    <button
                      onClick={() => setReview({ request, action: 'approve' })}
                      disabled={request.memberCount > 0}
                      title={
                        request.memberCount > 0
                          ? 'Staff still hold this role — reassign them first'
                          : 'Approve and delete this role'
                      }
                      className="h-8 flex items-center gap-1 px-3 bg-[var(--danger)] hover:opacity-90 disabled:opacity-50 text-white rounded-lg text-[12px] font-semibold shadow-sm transition-all"
                    >
                      <IconCheck size={12} /> Approve &amp; delete
                    </button>
                  </span>
                )}
              </div>
              <p className="text-[12.5px] text-muted">
                <span className="font-semibold text-[var(--text)]">
                  {request.requestedByName || 'An admin'}
                </span>{' '}
                asked on {fmtDate(request.createdAt)}: “{request.reason}”
              </p>
              {request.status !== 'pending' && (
                <p className="text-[12px] text-subtle">
                  {request.status === 'approved' ? 'Approved' : 'Rejected'}
                  {request.reviewedByName ? ` by ${request.reviewedByName}` : ''}
                  {request.reviewedAt ? ` on ${fmtDate(request.reviewedAt)}` : ''}
                  {request.reviewNote ? ` — “${request.reviewNote}”` : ''}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {review && (
        <ReviewDeleteRequestModal
          key={`${review.request.id}-${review.action}`}
          review={review}
          onClose={() => setReview(null)}
        />
      )}
    </div>
  );
}

function ReviewDeleteRequestModal({
  review,
  onClose,
}: {
  review: ReviewState;
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const approve = useApproveRoleDeleteRequest();
  const reject = useRejectRoleDeleteRequest();
  const { request, action } = review;
  const trimmed = note.trim();
  const busy = approve.isPending || reject.isPending;

  const handleSubmit = () => {
    if (action === 'approve') {
      approve.mutate(
        { requestId: request.id, reviewNote: trimmed || undefined },
        { onSuccess: onClose }
      );
    } else {
      if (!trimmed) return;
      reject.mutate({ requestId: request.id, reviewNote: trimmed }, { onSuccess: onClose });
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={action === 'approve' ? 'Approve role deletion' : 'Reject delete request'}
      width="sm"
      footer={
        <>
          <button
            onClick={onClose}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={busy || (action === 'reject' && !trimmed)}
            className={`h-9 px-4 hover:opacity-90 disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all ${
              action === 'approve' ? 'bg-[var(--danger)]' : 'bg-[var(--primary)]'
            }`}
          >
            {action === 'approve' ? 'Approve & delete role' : 'Reject request'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-muted">
          {action === 'approve' ? (
            <>
              Delete <span className="font-semibold text-[var(--text)]">{request.roleName}</span>,
              as requested by {request.requestedByName || 'an admin'}? This cannot be undone.
            </>
          ) : (
            <>
              Keep <span className="font-semibold text-[var(--text)]">{request.roleName}</span> and
              turn down {request.requestedByName || 'the admin'}&rsquo;s request? They will see
              your reason.
            </>
          )}
        </p>
        <p className="text-[12.5px] text-subtle">Their reason: “{request.reason}”</p>
        <div>
          <label htmlFor="role-delete-review-note" className={formLabelCls}>
            {action === 'approve' ? 'Note (optional)' : 'Reason for rejecting'}
          </label>
          <textarea
            id="role-delete-review-note"
            className={textareaCls}
            rows={3}
            maxLength={500}
            placeholder={
              action === 'approve'
                ? 'Anything the requester should know?'
                : 'Why is this role staying?'
            }
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </div>
    </Modal>
  );
}
