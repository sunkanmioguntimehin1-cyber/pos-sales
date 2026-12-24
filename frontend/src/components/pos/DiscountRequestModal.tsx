'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { formatMoney } from '@/lib/utils/currency';

interface DiscountRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Suggested rate prefilled: the store discount rate from Settings. */
  suggestedRate: number;
  /** Current sale total, for context on the request. */
  saleTotal: number;
  /** Resolves once the request is created so the caller can track it. */
  onSubmit: (data: { requestedRate: number; reason?: string }) => Promise<void> | void;
}

/**
 * Ask for a discount for the open sale.
 *
 * The cashier types the percentage for this sale (prefilled with the
 * store discount rate from Settings as the suggested rate) and an
 * optional reason. Nothing is discounted here — the request goes to a
 * super admin / admin, and only an approved request discounts the
 * sale (see the Discount section on the checkout screen).
 */
export function DiscountRequestModal({
  isOpen,
  onClose,
  suggestedRate,
  saleTotal,
  onSubmit,
}: DiscountRequestModalProps) {
  const [rateInput, setRateInput] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Prefill with the suggested rate each time the modal opens for a
  // sale, so a previous request's figure never lingers into the next.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setRateInput(suggestedRate > 0 ? String(suggestedRate) : '');
      setReason('');
      setError('');
    }
  }

  const rate = Number(rateInput);
  const rateValid = rateInput.trim() !== '' && Number.isFinite(rate) && rate > 0 && rate <= 100;
  const discountAmount = rateValid ? (saleTotal * rate) / 100 : 0;

  const handleClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  const handleSubmit = async () => {
    if (!rateValid || isSubmitting) return;
    if (rate <= 0 || rate > 100) {
      setError('Discount must be more than 0% and at most 100%');
      return;
    }
    setError('');
    setIsSubmitting(true);
    try {
      await onSubmit({ requestedRate: Math.round(rate * 100) / 100, reason: reason.trim() || undefined });
      onClose();
    } catch {
      setError('Could not send the discount request. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Request a discount"
      width="md"
      footer={
        <>
          <button
            onClick={handleClose}
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={!rateValid || isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            {isSubmitting ? 'Sending…' : 'Send request'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="p-3 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_25%,transparent)] rounded-lg text-[12px] leading-relaxed text-muted">
          A discount needs a super admin or admin to approve it for this
          sale. Send the request and keep selling — the discount applies
          to the total the moment it is approved. It is good for this sale
          only, for one hour.
        </div>

        <div>
          <label htmlFor="discount-rate" className={formLabelCls}>
            Discount (%) *
          </label>
          <input
            id="discount-rate"
            type="number"
            inputMode="decimal"
            min="0"
            max="100"
            step="0.5"
            value={rateInput}
            onChange={(e) => {
              setRateInput(e.target.value);
              if (error) setError('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && rateValid) void handleSubmit();
            }}
            autoFocus
            placeholder={suggestedRate > 0 ? `Suggested rate: ${suggestedRate}%` : 'e.g. 10'}
            className="h-11 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-3 text-[15px] font-bold tabular-nums text-[var(--text)] outline-none placeholder:font-normal placeholder:text-subtle focus:border-[var(--primary)]"
          />
          {rateValid && saleTotal > 0 && (
            <div className="mt-1.5 text-[12px] text-muted">
              {rate}% off {formatMoney(saleTotal)} ={' '}
              <span className="font-semibold text-[var(--warning)]">−{formatMoney(discountAmount)}</span>
            </div>
          )}
          {rateInput.trim() !== '' && !rateValid && (
            <div className="mt-1.5 text-[12px] text-[var(--danger)]">
              Enter a percentage between 0 and 100.
            </div>
          )}
        </div>

        <div>
          <label htmlFor="discount-reason" className={formLabelCls}>
            Reason (optional)
          </label>
          <input
            id="discount-reason"
            type="text"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Loyal customer, damaged box"
            className="h-9 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none placeholder:text-subtle focus:border-[var(--primary)]"
          />
        </div>

        {error && <div className="text-[12px] font-medium text-[var(--danger)]">{error}</div>}

        <SectionBar title="How approval works" />
        <div className="text-[12px] leading-relaxed text-muted">
          The request goes to the super admin and the admins for this
          branch. While it waits, the sale stays at full price — if it is
          approved, the total drops by the approved percentage; if it is
          rejected, the till shows the reason and you can ask again.
        </div>
      </div>
    </Modal>
  );
}
