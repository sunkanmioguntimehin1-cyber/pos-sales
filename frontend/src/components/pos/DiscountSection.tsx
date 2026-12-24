'use client';
import { formatMoney } from '@/lib/utils/currency';
import type { DiscountRequest } from '@/lib/api/discountRequests';

interface DiscountSectionProps {
  /** The live request for this sale, or null when none has been asked for. */
  request: DiscountRequest | null;
  /** Discount amount the approved request takes off the total (₦0 unless approved). */
  discountAmount: number;
  /** Open the request modal. */
  onRequest: () => void;
  /** Cancel the open request (pending, approved, or rejected). */
  onCancel: () => void;
}

/**
 * Discount, by approval — shown in the cart totals and on the checkout
 * summary, the two places the old discount toggle used to live.
 *
 * Nothing here discounts the sale by itself: `Request discount` sends
 * the ask to a super admin / admin, `pending` waits on their decision
 * (the till polls the request), and only an `approved` request takes
 * money off the total. A rejected request names the reason and offers
 * to ask again; an expired approval does the same.
 */
export function DiscountSection({ request, discountAmount, onRequest, onCancel }: DiscountSectionProps) {
  if (!request) {
    return (
      <div className="flex items-center justify-between gap-2 text-[12.5px] text-muted">
        <span className="flex items-center gap-2">
          Discount
          <span className="text-[10.5px] text-subtle">needs approval</span>
        </span>
        <button
          type="button"
          onClick={onRequest}
          className="flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--primary)] transition-all hover:bg-[var(--primary-soft)]"
        >
          Request discount
        </button>
      </div>
    );
  }

  if (request.status === 'pending') {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] p-3">
        <div className="flex items-center gap-2">
          <span className="h-4 w-4 flex-shrink-0 animate-spin rounded-full border-2 border-[var(--warning)]/30 border-t-[var(--warning)]" />
          <span className="text-[12.5px] font-semibold text-[var(--warning)]">
            Discount {request.requestedRate}% requested — waiting for approval
          </span>
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-muted">
          A super admin or admin needs to approve this before the sale can
          be completed with the discount.
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="mt-2 flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-[12px] font-semibold text-muted transition-all hover:text-[var(--danger)]"
        >
          Cancel request
        </button>
      </div>
    );
  }

  if (request.status === 'approved' && !request.expired) {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--success)_25%,transparent)] bg-[var(--success-soft)] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12.5px] font-semibold text-[var(--success)]">
            Discount {request.requestedRate}% approved
            {request.decidedByName ? ` by ${request.decidedByName}` : ''}
          </span>
          <span className="text-[12.5px] font-extrabold tabular-nums text-[var(--success)]">
            −{formatMoney(discountAmount)}
          </span>
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-muted">
          Applies to this sale only — good for one hour from approval.
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="mt-2 flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-[12px] font-semibold text-muted transition-all hover:text-[var(--danger)]"
        >
          Remove discount
        </button>
      </div>
    );
  }

  if (request.status === 'approved' && request.expired) {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[var(--danger-soft)] p-3">
        <div className="text-[12.5px] font-semibold text-[var(--danger)]">
          Discount approval expired — the hour ran out
        </div>
        <div className="mt-1 text-[11px] leading-relaxed text-muted">
          This sale is back at full price. Ask again if a discount is
          still needed.
        </div>
        <button
          type="button"
          onClick={onRequest}
          className="mt-2 flex h-8 items-center rounded-lg bg-[var(--primary)] px-3 text-[12px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)]"
        >
          Request again
        </button>
      </div>
    );
  }

  if (request.status === 'rejected') {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[var(--danger-soft)] p-3">
        <div className="text-[12.5px] font-semibold text-[var(--danger)]">
          Discount {request.requestedRate}% rejected
          {request.decidedByName ? ` by ${request.decidedByName}` : ''}
        </div>
        {request.decisionNote && (
          <div className="mt-1 text-[11px] leading-relaxed text-muted">“{request.decisionNote}”</div>
        )}
        <button
          type="button"
          onClick={onRequest}
          className="mt-2 flex h-8 items-center rounded-lg bg-[var(--primary)] px-3 text-[12px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)]"
        >
          Request again
        </button>
      </div>
    );
  }

  // cancelled / used: the request is spent — back to asking fresh.
  return (
    <div className="flex items-center justify-between gap-2 text-[12.5px] text-muted">
      <span className="flex items-center gap-2">
        Discount
        <span className="text-[10.5px] text-subtle">needs approval</span>
      </span>
      <button
        type="button"
        onClick={onRequest}
        className="flex h-8 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--primary)] transition-all hover:bg-[var(--primary-soft)]"
      >
        Request discount
      </button>
    </div>
  );
}
