'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal } from '@/components/ui/Modal';
import { IconUser, IconLock } from '@/components/ui/Icons';
import { Staff } from '@/components/staff/types';
import { useVerifyPin } from '@/lib/hooks/useStaff';
import { attendanceApi } from '@/lib/api/attendance';

interface StaffSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (staff: Staff) => void;
  staffList: Staff[];
  /** Selling branch: only its staff may be verified for this sale. */
  branchId?: string;
  branchName?: string;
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
 * (today, ≤16h, this branch); this only words it.
 */
function clockLine(staff: Staff, branchName?: string): { text: string; className: string } {
  const clock = staff.clock;
  if (!clock) return { text: 'Clock status will be checked on confirm', className: 'text-subtle' };
  switch (clock.status) {
    case 'clocked-in':
      return {
        text: `Clocked in since ${fmtClockTime(clock.clockInAt)}`,
        className: 'text-[var(--success)]',
      };
    case 'clocked-in-elsewhere':
      return {
        text: `Clocked in at ${clock.branchName || 'another branch'} since ${fmtClockTime(clock.clockInAt)} — cannot sell at ${branchName || 'this branch'}`,
        className: 'text-[var(--warning)]',
      };
    case 'stale-clock-in':
      return {
        text: `Stale clock-in since ${fmtClockDateTime(clock.clockInAt)} — clock out first`,
        className: 'text-[var(--danger)]',
      };
    case 'future-clock-in':
      return {
        text: `Clock-in dated in the future (${fmtClockDateTime(clock.clockInAt)}) — clock out or ask an admin to correct it`,
        className: 'text-[var(--danger)]',
      };
    default:
      return { text: 'Not clocked in', className: 'text-[var(--warning)]' };
  }
}

function errorMessage(err: unknown, fallback: string): string {
  return (
    (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback
  );
}

/**
 * Sale attribution + clock state machine.
 *
 * Only a staff member clocked in at this branch today may be attributed a
 * sale (the server enforces the same gate in order creation). So:
 * - Clocked in here: passcode + Confirm & Complete Sale. The only clock
 *   action offered is Clock Out (secondary, same passcode).
 * - Not clocked in: they cannot be selected for the sale as-is. The
 *   primary action is Clock In & Complete Sale — their passcode clocks
 *   them in at this branch first (the clock-in endpoint verifies the
 *   passcode, lockout included), then the sale is attributed to them.
 * - Open record elsewhere / stale / future-dated: sale blocked. The only
 *   clock action offered is Clock Out with their passcode; once closed,
 *   Clock In & Complete Sale appears. No Clock In is ever offered while
 *   a record is open, and no Clock Out while none is.
 *
 * This holds for branch-login tills exactly as for personal logins: the
 * picker only ever lists this branch's staff, and the branch login
 * itself is never a seller or clocked in.
 */
export function StaffSelectionModal({ isOpen, onClose, onSelect, staffList, branchId, branchName }: StaffSelectionModalProps) {
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [clockAction, setClockAction] = useState<'in' | 'out' | null>(null);
  const verifyPin = useVerifyPin();
  const queryClient = useQueryClient();

  const reset = () => {
    setSelectedStaffId(null);
    setPin('');
    setError('');
    setNotice('');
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
    setNotice('');
  }

  // Clock status goes stale while the till sits open (someone clocks in
  // on the attendance screen, or out at another till): refetch the staff
  // list every time the picker opens so rows/buttons show current state.
  useEffect(() => {
    if (isOpen) queryClient.invalidateQueries({ queryKey: ['staff'] });
  }, [isOpen, queryClient]);

  const invalidateClockQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['staff'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-me'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-today'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-history'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-till-staff'] });
  };

  // Branch logins have no passcode and never sell; only active staff of
  // this branch are selectable. The selected member is derived from the
  // (refetched) list by id, so their clock state flips in place after a
  // clock in/out instead of freezing on the object first tapped.
  const activeStaff = staffList.filter(s => s.status === 'active' && s.role !== 'branch');
  const selectedStaff = activeStaff.find(s => s.id === selectedStaffId) ?? null;
  const clock = selectedStaff?.clock;
  const isClockedIn = clock?.isClockedIn ?? false;
  const canSell = clock?.isValidForSale ?? false;
  const noPasscode = !!selectedStaff && selectedStaff.hasPin === false;
  const pinReady = /^\d{4,6}$/.test(pin);
  const busy = verifyPin.isPending || clockAction !== null;
  const canConfirm = !!selectedStaff && !noPasscode && pinReady && !busy && (canSell || !isClockedIn);
  const canClockOut = !!selectedStaff && !noPasscode && pinReady && !busy && isClockedIn;

  const handleSelectStaff = (staff: Staff) => {
    setSelectedStaffId(staff.id);
    setPin('');
    setError('');
    setNotice('');
  };

  const handleConfirm = async () => {
    if (!selectedStaff || noPasscode || !pinReady || busy) return;
    // Open record that does not count here (elsewhere/stale/future): the
    // sale is blocked until it is clocked out — never offer a way past.
    if (isClockedIn && !canSell) return;

    try {
      if (canSell) {
        await verifyPin.mutateAsync({ staffId: selectedStaff.id, pin, branchId });
        onSelect(selectedStaff);
      } else {
        // Not clocked in: clock in with their passcode first, then the
        // sale is attributed to them. The clock-in endpoint verifies the
        // passcode itself (shared lockout with verify-pin), so this one
        // call is both the clock action and the attribution proof.
        setClockAction('in');
        const record = await attendanceApi.clockIn({
          staffId: selectedStaff.id,
          pin,
          branchId,
        });
        invalidateClockQueries();
        onSelect({
          ...selectedStaff,
          clock: {
            status: 'clocked-in',
            isClockedIn: true,
            isValidForSale: true,
            isStale: false,
            staleReason: null,
            clockInAt: record.clockInAt,
            branchId: record.branchId,
            branchName: record.branchName,
          },
        });
      }
      reset();
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Incorrect passcode'));
      setPin('');
      // A 409 here means the clock state moved under us (already clocked
      // in/out elsewhere): refresh so the row and buttons tell the truth.
      invalidateClockQueries();
    } finally {
      setClockAction(null);
    }
  };

  const handleClockOut = async () => {
    if (!selectedStaff || !canClockOut) return;
    try {
      setClockAction('out');
      await attendanceApi.clockOut({ staffId: selectedStaff.id, pin, branchId });
      setPin('');
      setError('');
      setNotice(
        `${selectedStaff.name} clocked out. To sell, clock in again at ${branchName || 'this branch'} — Clock In & Complete Sale will do it with their passcode.`
      );
      invalidateClockQueries();
    } catch (err) {
      setError(errorMessage(err, 'Could not clock out'));
      setPin('');
      invalidateClockQueries();
    } finally {
      setClockAction(null);
    }
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const confirmLabel = busy
    ? clockAction === 'in'
      ? 'Clocking in…'
      : clockAction === 'out'
        ? 'Clocking out…'
        : 'Verifying…'
    : !selectedStaff
      ? 'Confirm & Complete Sale'
      : isClockedIn
        ? 'Confirm & Complete Sale'
        : 'Clock In & Complete Sale';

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
          {/* Clocked in (here, elsewhere, or stale): the only clock action
              is Clock Out. Not clocked in: no Clock Out is offered. */}
          {selectedStaff && isClockedIn && !noPasscode && (
            <button
              onClick={handleClockOut}
              disabled={!canClockOut}
              aria-label={`Clock out ${selectedStaff.name}`}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] disabled:opacity-50 rounded-lg text-[13px] font-semibold transition-all"
            >
              {clockAction === 'out' ? 'Clocking out…' : 'Clock Out'}
            </button>
          )}
          {/* No sale button at all while an open record blocks selling:
              clock out first, then Clock In & Complete Sale appears. */}
          {!(selectedStaff && isClockedIn && !canSell) && (
            <button
              onClick={handleConfirm}
              disabled={!canConfirm}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              {confirmLabel}
            </button>
          )}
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
                return (
                  <button
                    key={staff.id}
                    onClick={() => handleSelectStaff(staff)}
                    className={`w-full px-4 py-3 flex items-center gap-3 border-b border-[var(--border)] last:border-0 transition-colors ${
                      selectedStaff?.id === staff.id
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

        {selectedStaff && !noPasscode && (
          <div className="flex flex-col gap-2">
            <label
              htmlFor="staff-pin-entry"
              className="text-[10px] font-bold uppercase tracking-widest text-subtle flex items-center gap-1.5"
            >
              <IconLock size={12} /> Enter {selectedStaff.name.split(' ')[0]}&apos;s passcode
              {isClockedIn && !canSell
                ? ' to clock out'
                : !isClockedIn
                  ? ' to clock in and complete the sale'
                  : ''}
            </label>
            {/*
              Starts and stays empty until typed — the placeholder is words,
              not dots, so it never looks prefilled. autoComplete="one-time-code"
              (browsers largely ignore "off" on password fields) plus a
              non-credential name/id tells browsers and password managers this
              is a transient staff PIN, not a saved account password to fill in.
            */}
            <input
              id="staff-pin-entry"
              name="staff-pin-entry"
              type="password"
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

        {notice && (
          <div className="p-3 bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_25%,transparent)] rounded-lg text-[12px] text-[var(--success)]">
            {notice}
          </div>
        )}

        {noPasscode && (
          <div className="p-3 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[12px] text-[var(--warning)]">
            <span className="font-semibold">{selectedStaff?.name}</span> has not set a passcode yet,
            so they cannot clock in or sell at this till. Ask them to create one in{' '}
            <span className="font-semibold">Settings → Security</span> before completing this sale.
            {isClockedIn &&
              ' They are currently clocked in — they can clock out from their own My clock card.'}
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

        {selectedStaff && !noPasscode && !isClockedIn && (
          <div className="p-3 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[12px] text-[var(--warning)]">
            <span className="font-semibold">{selectedStaff.name}</span> is not clocked in at{' '}
            {branchName || 'this branch'}. Enter their passcode and choose{' '}
            <span className="font-semibold">Clock In &amp; Complete Sale</span> — they will be
            clocked in first, then recorded as the cashier for this sale.
          </div>
        )}

        {selectedStaff && !noPasscode && isClockedIn && !canSell && (
          <div className="p-3 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] rounded-lg text-[12px] text-[var(--danger)]">
            {clock?.status === 'clocked-in-elsewhere' ? (
              <>
                <span className="font-semibold">{selectedStaff.name}</span> is clocked in at{' '}
                {clock.branchName || 'another branch'} since {fmtClockTime(clock.clockInAt)}, so
                they cannot sell at {branchName || 'this branch'}. Enter their passcode and choose{' '}
                <span className="font-semibold">Clock Out</span>, then clock in here to complete
                the sale.
              </>
            ) : clock?.status === 'future-clock-in' ? (
              <>
                <span className="font-semibold">{selectedStaff.name}</span>&apos;s clock-in is
                dated in the future ({fmtClockDateTime(clock.clockInAt)}) and does not count.
                Enter their passcode and choose <span className="font-semibold">Clock Out</span>{' '}
                (or ask an admin to correct it), then clock in here to complete the sale.
              </>
            ) : (
              <>
                <span className="font-semibold">{selectedStaff.name}</span> has a stale clock-in
                since {fmtClockDateTime(clock?.clockInAt)}
                {clock?.branchName ? ` at ${clock.branchName}` : ''} — it does not count for
                today. Enter their passcode and choose{' '}
                <span className="font-semibold">Clock Out</span> (or ask an admin to correct it),
                then clock in here to complete the sale.
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
