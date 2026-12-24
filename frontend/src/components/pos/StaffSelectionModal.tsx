'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal } from '@/components/ui/Modal';
import { IconUser, IconLock } from '@/components/ui/Icons';
import { PasswordField } from '@/components/shared/PasswordField';
import { Staff } from '@/components/staff/types';
import { useVerifyPin } from '@/lib/hooks/useStaff';
import { useCan } from '@/lib/auth/can';

interface StaffSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * Completes the sale for the verified staff member. Returns a promise
   * that resolves only once the order is saved and the receipt is ready:
   * the modal stays open with a spinner until then, and rejects if the
   * sale could not be completed, so the modal can offer a retry.
   */
  onSelect: (staff: Staff) => Promise<void>;
  staffList: Staff[];
  /** Selling branch: only its staff may be verified for this sale. */
  branchId?: string;
  branchName?: string;
  /**
   * Jump to the Attendance tab so a staff member who is not clocked in
   * can clock in there. Optional: without it the modal only names the
   * Attendance page. Wired by the dashboard page, which owns tab state
   * (same remount pattern as DashboardScreen's onOpenRegister).
   */
  onGoToAttendance?: () => void;
}

const roleColors: Record<string, string> = {
  admin: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  manager: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  cashier: 'bg-[var(--success-soft)] text-[var(--success)]',
};

const roleLabels: Record<string, string> = {
  admin: 'Admin',
  manager: 'Manager',
  cashier: 'Cashier',
  branch: 'Branch Login',
};

/** HH:MM (24h) for "clocked in since …" lines. */
const fmtClockTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';

const fmtClockDateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '';

/**
 * One-line clock state for a picker row. The server judges validity
 * (today, ≤16h, this branch); this only words it. Anyone who may not
 * sell here is pointed at the Attendance page — clocking in/out never
 * happens from the sale flow. Leave / off days are judged the same way:
 * off or on leave means not selectable, with the reason named.
 */
function clockLine(staff: Staff, branchName?: string): { text: string; className: string } {
  const leave = staff.leaveStatus;
  if (leave?.kind === 'on-leave') {
    return {
      text: `On approved leave until ${leave.endDate} (${leave.reason}) — cannot sell`,
      className: 'text-[var(--warning)]',
    };
  }
  if (leave?.kind === 'off') {
    return {
      text: `Off today (${leave.reason}) — cannot sell`,
      className: 'text-[var(--warning)]',
    };
  }
  const clock = staff.clock;
  if (!clock) {
    return {
      text: 'Not clocked in — clock in on the Attendance page to sell here',
      className: 'text-[var(--warning)]',
    };
  }
  switch (clock.status) {
    case 'clocked-in':
      return {
        text: `Clocked in since ${fmtClockTime(clock.clockInAt)}`,
        className: 'text-[var(--success)]',
      };
    case 'clocked-in-elsewhere':
      return {
        text: `Clocked in at ${clock.branchName || 'another branch'} since ${fmtClockTime(clock.clockInAt)} — cannot sell at ${branchName || 'this branch'}; clock out and in again on the Attendance page`,
        className: 'text-[var(--warning)]',
      };
    case 'stale-clock-in':
      return {
        text: `Stale clock-in since ${fmtClockDateTime(clock.clockInAt)} — clock out on the Attendance page, then clock in again`,
        className: 'text-[var(--danger)]',
      };
    case 'future-clock-in':
      return {
        text: `Clock-in dated in the future (${fmtClockDateTime(clock.clockInAt)}) — clock out on the Attendance page or ask an admin to correct it`,
        className: 'text-[var(--danger)]',
      };
    default:
      return {
        text: 'Not clocked in — clock in on the Attendance page to sell here',
        className: 'text-[var(--warning)]',
      };
  }
}

function errorMessage(err: unknown, fallback: string): string {
  return (
    (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback
  );
}

/**
 * Sale attribution.
 *
 * Only a staff member clocked in at this branch today may be attributed
 * a sale (the server enforces the same gate in order creation). Staff
 * who are not clocked in here — no open record, clocked in at another
 * branch, or a stale/future-dated record — are shown disabled and
 * cannot be selected at all: there is no clock-in (or clock-out) from
 * the sale flow. They are referred to the Attendance page to clock in
 * there first, then come back to the sale.
 *
 * This holds for branch-login tills exactly as for personal logins: the
 * picker only ever lists this branch's staff, and the branch login
 * itself is never a seller or clocked in.
 */
export function StaffSelectionModal({ isOpen, onClose, onSelect, staffList, branchId, branchName, onGoToAttendance }: StaffSelectionModalProps) {
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  // Order creation in progress (after the passcode checks out): the popup
  // stays open with a spinner until the receipt is ready. A failed
  // completion leaves the popup open with this error and a retry button —
  // the passcode is already verified, so retrying does not ask for it again.
  const [isCompleting, setIsCompleting] = useState(false);
  const [completionError, setCompletionError] = useState('');
  const verifyPin = useVerifyPin();
  const queryClient = useQueryClient();
  const { has } = useCan();

  const reset = () => {
    setSelectedStaffId(null);
    setPin('');
    setError('');
    setIsCompleting(false);
    setCompletionError('');
  };

  // The passcode field must always start empty: clear any previous entry
  // (and selection) whenever the modal opens or closes, so a PIN typed for
  // one sale/staff member can never linger into the next. There is no
  // default/prefilled PIN anywhere — `pin` only ever holds typed digits.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    setSelectedStaffId(null);
    setPin('');
    setError('');
    setIsCompleting(false);
    setCompletionError('');
  }

  // Clock status goes stale while the till sits open (someone clocks in
  // on the attendance screen, or out at another till): refetch the staff
  // list every time the picker opens so rows show current state.
  useEffect(() => {
    if (isOpen) queryClient.invalidateQueries({ queryKey: ['staff'] });
  }, [isOpen, queryClient]);

  // Branch logins have no passcode and never sell; only active staff of
  // this branch are listed. The selected member is derived from the
  // (refetched) list by id, so if their clock state changes under an
  // open picker the row and buttons follow instead of freezing on the
  // object first tapped.
  const activeStaff = staffList.filter(s => s.status === 'active' && s.role !== 'branch');
  const selectedStaff = activeStaff.find(s => s.id === selectedStaffId) ?? null;
  const clock = selectedStaff?.clock;
  // Off / on leave is not selectable even if a clock record would allow
  // it: the server sale gate blocks it too, so the picker and the gate agree.
  const canSell = (clock?.isValidForSale ?? false) && !selectedStaff?.leaveStatus;
  const noPasscode = !!selectedStaff && selectedStaff.hasPin === false;
  const pinReady = /^\d{4,6}$/.test(pin);
  // Busy covers both phases: passcode verification, then order creation.
  // While either runs the popup cannot be closed — the sale is mid-flight
  // and dismissing it would leave the cashier unsure whether the sale
  // went through.
  const busy = verifyPin.isPending || isCompleting;
  const canConfirm = !!selectedStaff && canSell && !noPasscode && pinReady && !busy;
  const hasUnselectableStaff = activeStaff.some(s => !s.clock?.isValidForSale || !!s.leaveStatus);
  // The Attendance tab needs attendance:view (every system role has it;
  // a custom role might not) — without it, name the page but offer no
  // button that would only land on Access Denied.
  const canGoToAttendance = !!onGoToAttendance && has('attendance:view');

  const handleSelectStaff = (staff: Staff) => {
    // While a sale is being verified or completed, the selection is
    // frozen — switching staff mid-flight would complete the wrong sale.
    if (busy) return;
    // Not clocked in at this branch, or off / on leave: not clickable,
    // full stop. The row is disabled too; this guard keeps the rule if
    // that ever changes.
    if (!staff.clock?.isValidForSale || staff.leaveStatus) return;
    setSelectedStaffId(staff.id);
    setPin('');
    setError('');
  };

  /**
   * Runs the sale to completion for the verified staff member. The popup
   * stays open with a spinner while the order is being saved — it only
   * closes once the sale resolves and the receipt screen is ready. If the
   * save fails, the popup stays open with the error and a retry button
   * (see handleRetry): the cart and the idempotency key are untouched, so
   * retrying can never create a second order.
   */
  const completeSale = async (staff: Staff) => {
    setIsCompleting(true);
    setCompletionError('');
    try {
      await onSelect(staff);
      reset();
      onClose();
    } catch (err) {
      setIsCompleting(false);
      setCompletionError(errorMessage(err, 'Sale could not be completed — try again'));
    }
  };

  const handleConfirm = async () => {
    if (!selectedStaff || !canConfirm) return;
    try {
      await verifyPin.mutateAsync({ staffId: selectedStaff.id, pin, branchId });
      await completeSale(selectedStaff);
    } catch (err) {
      setError(errorMessage(err, 'Incorrect passcode'));
      setPin('');
      // The clock state may have moved under us (clocked out elsewhere):
      // refresh so the rows tell the truth.
      queryClient.invalidateQueries({ queryKey: ['staff'] });
    }
  };

  // Retry after a failed completion: the passcode was already verified,
  // so this goes straight back to saving the same sale.
  const handleRetry = () => {
    if (!selectedStaff || isCompleting) return;
    void completeSale(selectedStaff);
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleGoToAttendance = () => {
    if (busy || !onGoToAttendance) return;
    reset();
    onClose();
    onGoToAttendance();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Select Staff Member"
      width="md"
      footer={
        <>
          <button
            onClick={handleClose}
            disabled={busy}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canConfirm}
            className="flex h-9 items-center gap-2 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            {isCompleting ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                Completing sale…
              </>
            ) : verifyPin.isPending ? (
              'Verifying…'
            ) : (
              'Confirm & Complete Sale'
            )}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3 p-3 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_25%,transparent)] rounded-lg">
          <div className="w-10 h-10 rounded-full bg-[var(--primary-soft)] flex items-center justify-center text-[var(--primary)]">
            <IconUser size={18} />
          </div>
          <div>
            <div className="text-[13px] font-semibold text-[var(--text)]">Staff Verification</div>
            <div className="text-[11px] text-muted">
              Select the staff member completing this sale — they must be clocked in at{' '}
              {branchName || 'this branch'}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">
            Select Staff Member
          </label>
          <div className="bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg overflow-hidden">
            {activeStaff.length === 0 ? (
              <div className="p-4 text-center text-[13px] text-subtle">
                No active staff assigned to {branchName || 'this branch'} yet — add or move staff to this branch before selling.
              </div>
            ) : (
              activeStaff.map(staff => {
                const line = clockLine(staff, branchName);
                const selectable = !!staff.clock?.isValidForSale && !staff.leaveStatus;
                return (
                  <button
                    key={staff.id}
                    onClick={() => handleSelectStaff(staff)}
                    disabled={!selectable}
                    aria-disabled={!selectable}
                    title={
                      selectable
                        ? undefined
                        : staff.leaveStatus?.kind === 'on-leave'
                          ? `${staff.name} is on approved leave until ${staff.leaveStatus.endDate} — they cannot sell`
                          : staff.leaveStatus?.kind === 'off'
                            ? `${staff.name} is off today (${staff.leaveStatus.reason}) — they cannot sell`
                            : `${staff.name} is not clocked in at ${branchName || 'this branch'} — they must clock in on the Attendance page before they can sell`
                    }
                    className={`w-full px-4 py-3 flex items-center gap-3 border-b border-[var(--border)] last:border-0 transition-colors ${
                      !selectable
                        ? 'opacity-55 cursor-not-allowed'
                        : selectedStaff?.id === staff.id
                          ? 'bg-[var(--primary-soft)] border-[color-mix(in_srgb,var(--primary)_35%,transparent)]'
                          : 'hover:bg-[var(--input-bg)]'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--accent)] flex items-center justify-center text-white text-[13px] font-bold flex-shrink-0">
                      {staff.name.split(' ').map(n => n[0]).join('').toUpperCase()}
                    </div>
                    <div className="flex-1 text-left">
                      <div className="text-[13px] font-semibold text-[var(--text)]">{staff.name}</div>
                      {/* Email is stripped for pos-only callers; fall back to role. */}
                      <div className="text-[11px] text-subtle">{staff.email || staff.roleName || staff.role}</div>
                      <div className={`text-[11px] font-semibold ${line.className}`}>{line.text}</div>
                    </div>
                    <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${staff.roleColor ?? roleColors[staff.role] ?? 'bg-[var(--primary-soft)] text-[var(--primary)]'}`}>
                      {staff.roleName ?? roleLabels[staff.role] ?? staff.role}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {hasUnselectableStaff && (
          <div className="p-3 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[12px] text-[var(--warning)]">
            <span className="font-semibold">Not clocked in?</span> Staff who are not clocked in
            at {branchName || 'this branch'} cannot be selected for a sale. They must clock in
            first on the <span className="font-semibold">Attendance</span> page, then come back
            to complete the sale.
            {canGoToAttendance && (
              <button
                onClick={handleGoToAttendance}
                disabled={busy}
                className="mt-2 flex h-8 items-center px-3 bg-[var(--surface-2)] border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] text-[var(--warning)] hover:text-[var(--text)] disabled:opacity-50 rounded-lg text-[12px] font-semibold transition-all"
              >
                Go to Attendance to clock in
              </button>
            )}
          </div>
        )}

        {selectedStaff && canSell && !noPasscode && (
          <div className="flex flex-col gap-2">
            <label
              htmlFor="staff-pin-entry"
              className="text-[10px] font-bold uppercase tracking-widest text-subtle flex items-center gap-1.5"
            >
              <IconLock size={12} /> Enter {selectedStaff.name.split(' ')[0]}&apos;s passcode
            </label>
            {/*
              Starts and stays empty until typed — the placeholder is words,
              not dots, so it never looks prefilled. autoComplete="one-time-code"
              (browsers largely ignore "off" on password fields) plus a
              non-credential name/id tells browsers and password managers this
              is a transient staff PIN, not a saved account password to fill in.
            */}
            <PasswordField
              id="staff-pin-entry"
              name="staff-pin-entry"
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
                if (e.key === 'Enter' && canConfirm) handleConfirm();
              }}
              className={`h-11 px-3 text-center bg-[var(--input-bg)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] placeholder:text-subtle placeholder:tracking-normal placeholder:text-[13px] focus:border-[var(--primary)] focus:outline-none transition-colors ${
                pin ? 'text-[20px] tracking-[0.5em]' : 'text-[13px] tracking-normal'
              }`}
            />
            {error && (
              <div className="text-[12px] text-[var(--danger)] font-medium">{error}</div>
            )}
          </div>
        )}

        {noPasscode && canSell && (
          <div className="p-3 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[12px] text-[var(--warning)]">
            <span className="font-semibold">{selectedStaff?.name}</span> has not set a passcode yet,
            so they cannot sell at this till. Ask them to create one in{' '}
            <span className="font-semibold">Settings → Security</span> before completing this sale.
          </div>
        )}

        {isCompleting && (
          <div className="flex items-center gap-3 rounded-lg border border-[color-mix(in_srgb,var(--primary)_25%,transparent)] bg-[var(--primary-soft)] p-3">
            <span className="h-6 w-6 flex-shrink-0 animate-spin rounded-full border-2 border-[var(--border-strong)] border-t-[var(--primary)]" />
            <div>
              <div className="text-[13px] font-semibold text-[var(--text)]">Completing sale…</div>
              <div className="text-[11px] text-muted">
                Generating your receipt — please wait, do not close this window.
              </div>
            </div>
          </div>
        )}

        {completionError && !isCompleting && (
          <div className="rounded-lg border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[var(--danger-soft)] p-3">
            <div className="text-[12px] font-medium text-[var(--danger)]">{completionError}</div>
            <button
              type="button"
              onClick={handleRetry}
              className="mt-2 flex h-9 items-center px-4 rounded-lg bg-[var(--primary)] text-[13px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)]"
            >
              Try again
            </button>
          </div>
        )}

        {selectedStaff && !noPasscode && canSell && (
          <div className="p-3 bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_25%,transparent)] rounded-lg flex items-center gap-2">
            <div className="w-6 h-6 rounded-full bg-[var(--success)]/20 flex items-center justify-center text-[var(--success)]">
              <IconUser size={14} />
            </div>
            <span className="text-[12px] text-[var(--success)]">
              <span className="font-semibold">{selectedStaff.name}</span> clocked in since{' '}
              {fmtClockTime(clock?.clockInAt)} and will be recorded as the cashier for this sale
            </span>
          </div>
        )}

        {/* Selected while valid, then their clock state changed under the
            open picker (e.g. clocked out at another till, or marked off /
            approved leave): no passcode prompt, no sale — Attendance page
            first, like everyone else. */}
        {selectedStaff && !canSell && (
          <div className="p-3 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] rounded-lg text-[12px] text-[var(--danger)]">
            <span className="font-semibold">{selectedStaff.name}</span>{' '}
            {selectedStaff.leaveStatus?.kind === 'on-leave'
              ? `is on approved leave until ${selectedStaff.leaveStatus.endDate}, so they cannot complete this sale.`
              : selectedStaff.leaveStatus?.kind === 'off'
                ? `is off today (${selectedStaff.leaveStatus.reason}), so they cannot complete this sale.`
                : `is no longer clocked in at ${branchName || 'this branch'}, so they cannot complete this sale. They must clock in on the Attendance page first.`}
          </div>
        )}
      </div>
    </Modal>
  );
}
