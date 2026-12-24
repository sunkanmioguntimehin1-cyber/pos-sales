'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { PasswordField } from '@/components/shared/PasswordField';
import { IconLock, IconUser } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import { useVerifyPin } from '@/lib/hooks';
import type { Staff } from '@/components/staff/types';

interface DiscountRequestModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Suggested rate prefilled: the store discount rate from Settings. */
  suggestedRate: number;
  /** Current sale total, for context on the request. */
  saleTotal: number;
  /** Staff of this branch to pick the requester from (same list as the sale picker). */
  staffList: Staff[];
  branchId?: string;
  branchName?: string;
  /**
   * Resolves once the request is created so the caller can track it.
   * `staffId` is the PIN-verified staff member asking for the discount —
   * the request is recorded under their name.
   */
  onSubmit: (data: { requestedRate: number; reason?: string; staffId: string }) => Promise<void> | void;
}

function errorMessage(err: unknown, fallback: string): string {
  return (
    (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback
  );
}

/**
 * Ask for a discount for the open sale — in two steps.
 *
 * Step 1 names the staff member asking: pick someone clocked in at this
 * branch (same eligibility as the sale picker — clocked in here, not off
 * and not on leave) and enter THEIR passcode, verified against the
 * server. A wrong passcode fails here and no request is ever created,
 * so the approvals panel and the Requests module always show exactly
 * who asked. Step 2 is the % (typed per sale, prefilled with the store
 * discount rate from Settings as the suggested rate) and an optional
 * reason. Nothing is discounted here — the request goes to a super
 * admin / admin, and only an approved request discounts the sale.
 */
export function DiscountRequestModal({
  isOpen,
  onClose,
  suggestedRate,
  saleTotal,
  staffList,
  branchId,
  branchName,
  onSubmit,
}: DiscountRequestModalProps) {
  const [step, setStep] = useState<'staff' | 'details'>('staff');
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [verifiedStaff, setVerifiedStaff] = useState<Staff | null>(null);
  const [rateInput, setRateInput] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const verifyPin = useVerifyPin();

  // Reset to step 1 with a fresh form each time the modal opens, and
  // prefill the suggested rate — a previous request's staff, PIN or
  // figure must never linger into the next request.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setStep('staff');
      setSelectedStaffId(null);
      setPin('');
      setVerifiedStaff(null);
      setRateInput(suggestedRate > 0 ? String(suggestedRate) : '');
      setReason('');
      setError('');
    }
  }

  // Same eligibility as the sale picker: only staff clocked in at this
  // branch today, not off and not on leave, with a passcode set. The
  // server re-checks all of it (clock gate) when the request is created.
  const eligibleStaff = staffList.filter(
    (s) => s.status === 'active' && s.role !== 'branch',
  );
  const selectedStaff = eligibleStaff.find((s) => s.id === selectedStaffId) ?? null;
  const selectable = (staff: Staff) =>
    !!staff.clock?.isValidForSale && !staff.leaveStatus && staff.hasPin !== false;
  const pinReady = /^\d{4,6}$/.test(pin);
  const verifying = verifyPin.isPending;
  const busy = verifying || isSubmitting;

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handleSelectStaff = (staff: Staff) => {
    if (busy || !selectable(staff)) return;
    setSelectedStaffId(staff.id);
    setPin('');
    setError('');
  };

  const handleVerify = async () => {
    if (!selectedStaff || !pinReady || busy) return;
    setError('');
    try {
      await verifyPin.mutateAsync({ staffId: selectedStaff.id, pin, branchId });
      setVerifiedStaff(selectedStaff);
      setPin('');
      setStep('details');
    } catch (err) {
      setError(errorMessage(err, 'Incorrect passcode'));
      setPin('');
    }
  };

  const rate = Number(rateInput);
  const rateValid = rateInput.trim() !== '' && Number.isFinite(rate) && rate > 0 && rate <= 100;
  const discountAmount = rateValid ? (saleTotal * rate) / 100 : 0;

  const handleSubmit = async () => {
    if (!verifiedStaff || !rateValid || isSubmitting) return;
    setError('');
    setIsSubmitting(true);
    try {
      await onSubmit({
        requestedRate: Math.round(rate * 100) / 100,
        reason: reason.trim() || undefined,
        staffId: verifiedStaff.id,
      });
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
        step === 'staff' ? (
          <>
            <button
              onClick={handleClose}
              disabled={busy}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={() => void handleVerify()}
              disabled={!selectedStaff || !pinReady || busy}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              {verifying ? 'Verifying…' : 'Verify & continue'}
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                setStep('staff');
                setError('');
              }}
              disabled={isSubmitting}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50"
            >
              Back
            </button>
            <button
              onClick={() => void handleSubmit()}
              disabled={!rateValid || isSubmitting}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              {isSubmitting ? 'Sending…' : 'Send request'}
            </button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div className="p-3 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_25%,transparent)] rounded-lg text-[12px] leading-relaxed text-muted">
          A discount needs a super admin or admin to approve it for this
          sale. The request is recorded under the staff member who asks
          for it — pick them and enter their passcode first. Send the
          request and keep selling — the discount applies to the total the
          moment it is approved. It is good for this sale only, for one hour.
        </div>

        {step === 'staff' && (
          <>
            <div className="flex flex-col gap-1.5">
              <label className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">
                Who is asking for this discount?
              </label>
              <div className="bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg overflow-hidden">
                {eligibleStaff.length === 0 ? (
                  <div className="p-4 text-center text-[13px] text-subtle">
                    No active staff assigned to {branchName || 'this branch'} yet.
                  </div>
                ) : (
                  eligibleStaff.map((staff) => {
                    const ok = selectable(staff);
                    const why = !staff.clock?.isValidForSale
                      ? 'Not clocked in at this branch — cannot ask for a discount'
                      : staff.leaveStatus
                        ? 'Off or on leave — cannot ask for a discount'
                        : staff.hasPin === false
                          ? 'No passcode set yet'
                          : undefined;
                    return (
                      <button
                        key={staff.id}
                        type="button"
                        onClick={() => handleSelectStaff(staff)}
                        disabled={!ok}
                        title={why}
                        className={`w-full px-4 py-3 flex items-center gap-3 border-b border-[var(--border)] last:border-0 transition-colors ${
                          !ok
                            ? 'opacity-55 cursor-not-allowed'
                            : selectedStaff?.id === staff.id
                              ? 'bg-[var(--primary-soft)]'
                              : 'hover:bg-[var(--input-bg)]'
                        }`}
                      >
                        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--accent)] flex items-center justify-center text-white text-[13px] font-bold flex-shrink-0">
                          {staff.name.split(' ').map((n) => n[0]).join('').toUpperCase()}
                        </div>
                        <div className="flex-1 text-left">
                          <div className="text-[13px] font-semibold text-[var(--text)]">{staff.name}</div>
                          <div className="text-[11px] text-subtle">{staff.email || staff.roleName || staff.role}</div>
                          {!ok && why && (
                            <div className="text-[11px] font-semibold text-[var(--warning)]">{why}</div>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {selectedStaff && selectable(selectedStaff) && (
              <div className="flex flex-col gap-2">
                <label
                  htmlFor="discount-pin-entry"
                  className="text-[10px] font-bold uppercase tracking-widest text-subtle flex items-center gap-1.5"
                >
                  <IconLock size={12} /> Enter {selectedStaff.name.split(' ')[0]}&apos;s passcode
                </label>
                <PasswordField
                  id="discount-pin-entry"
                  name="discount-pin-entry"
                  toggleLabel="passcode"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  value={pin}
                  maxLength={6}
                  placeholder="Enter passcode"
                  autoFocus
                  onChange={(e) => {
                    setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (error) setError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && pinReady && !busy) void handleVerify();
                  }}
                  className={`h-11 px-3 text-center bg-[var(--input-bg)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] placeholder:text-subtle placeholder:tracking-normal placeholder:text-[13px] focus:border-[var(--primary)] focus:outline-none transition-colors ${
                    pin ? 'text-[20px] tracking-[0.5em]' : 'text-[13px] tracking-normal'
                  }`}
                />
              </div>
            )}

            {error && <div className="text-[12px] font-medium text-[var(--danger)]">{error}</div>}
          </>
        )}

        {step === 'details' && verifiedStaff && (
          <>
            <div className="p-3 bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_25%,transparent)] rounded-lg flex items-center gap-2">
              <div className="w-6 h-6 rounded-full bg-[var(--success)]/20 flex items-center justify-center text-[var(--success)]">
                <IconUser size={14} />
              </div>
              <span className="text-[12px] text-[var(--success)]">
                <span className="font-semibold">{verifiedStaff.name}</span> is asking for this discount
              </span>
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
          </>
        )}
      </div>
    </Modal>
  );
}
