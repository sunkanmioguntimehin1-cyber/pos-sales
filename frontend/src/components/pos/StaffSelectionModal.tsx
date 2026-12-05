'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconUser, IconLock, IconCheck } from '@/components/ui/Icons';
import { Staff } from '@/components/staff/types';
import { useVerifyPin } from '@/lib/hooks/useStaff';

interface StaffSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (staff: Staff) => void;
  staffList: Staff[];
}

/*
 * Register (emerald) styling. Modal renders inline (no portal), so these
 * components normally inherit the --reg-* tokens from the .pos-register
 * subtree in POSTerminalScreen. The content/footer roots also carry the
 * `pos-register` class so the tokens resolve even if the modal is ever
 * moved outside that subtree, and every --reg-* reference falls back to an
 * always-defined theme token so light/dark/gold stay readable regardless.
 */
const emeraldBg = 'bg-[var(--reg-emerald-strong,var(--success))]';
const emeraldHover = 'hover:bg-[var(--reg-emerald-hover,var(--success))]';
const emeraldSoft = 'bg-[var(--reg-emerald-soft,var(--success-soft))]';
const emeraldText = 'text-[var(--reg-emerald-text,var(--success))]';
const onEmerald = 'text-[var(--reg-on-emerald,#ffffff)]';
const regBorder = 'border-[var(--reg-border,var(--border))]';

const roleColors: Record<string, string> = {
  admin: 'bg-[var(--reg-red-soft,var(--danger-soft))] text-[var(--reg-red-text,var(--danger))]',
  manager: 'bg-[var(--reg-indigo-soft,var(--primary-soft))] text-[var(--reg-indigo-text,var(--primary))]',
  cashier: 'bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))]',
};

const roleLabels: Record<string, string> = {
  admin: 'Admin',
  manager: 'Manager',
  cashier: 'Cashier',
};

export function StaffSelectionModal({ isOpen, onClose, onSelect, staffList }: StaffSelectionModalProps) {
  const [selectedStaff, setSelectedStaff] = useState<Staff | null>(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const verifyPin = useVerifyPin();

  const reset = () => {
    setSelectedStaff(null);
    setPin('');
    setError('');
  };

  // The passcode field must always start empty: clear any previous entry
  // (and selection) whenever the modal opens or closes, so a PIN typed for
  // one sale/staff member can never linger into the next. There is no
  // default/prefilled PIN anywhere — `pin` only ever holds typed digits.
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    setSelectedStaff(null);
    setPin('');
    setError('');
  }

  const handleSelectStaff = (staff: Staff) => {
    setSelectedStaff(staff);
    setPin('');
    setError('');
  };

  const handleConfirm = async () => {
    if (!selectedStaff || selectedStaff.hasPin === false) return;
    if (!/^\d{4,6}$/.test(pin)) {
      setError('Enter the 4 to 6 digit passcode');
      return;
    }

    try {
      await verifyPin.mutateAsync({ staffId: selectedStaff.id, pin });
      onSelect(selectedStaff);
      reset();
      onClose();
    } catch (err) {
      const message =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        'Incorrect passcode';
      setError(message);
      setPin('');
    }
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const activeStaff = staffList.filter(s => s.status === 'active');
  const noPasscode = !!selectedStaff && selectedStaff.hasPin === false;
  const canConfirm =
    !!selectedStaff && selectedStaff.hasPin !== false && /^\d{4,6}$/.test(pin) && !verifyPin.isPending;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Select Staff Member"
      width="md"
      footer={
        <div className="pos-register flex w-full items-center gap-2.5" style={{ background: 'transparent' }}>
          <button
            onClick={handleClose}
            className={`h-[52px] shrink-0 rounded-full border ${regBorder} bg-[var(--reg-panel,var(--card))] px-6 text-[14px] font-bold text-muted transition-colors hover:text-[var(--text)]`}
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canConfirm}
            className={`h-[52px] flex-1 rounded-full ${emeraldBg} ${emeraldHover} ${onEmerald} text-[15px] font-extrabold shadow-sm transition-all disabled:cursor-not-allowed disabled:opacity-40`}
          >
            {verifyPin.isPending ? 'Verifying…' : 'Confirm & Complete Sale'}
          </button>
        </div>
      }
    >
      <div className="pos-register flex flex-col gap-5" style={{ background: 'transparent' }}>
        <div className={`flex items-center gap-3.5 rounded-[18px] border ${regBorder} ${emeraldSoft} p-4`}>
          <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] ${emeraldBg} ${onEmerald}`}>
            <IconUser size={22} />
          </div>
          <div className="min-w-0">
            <div className="text-[15px] font-extrabold leading-snug text-[var(--text)]">Staff Verification</div>
            <div className="text-[12px] text-muted">Select the staff member completing this sale</div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <label className="mb-0.5 text-[10px] font-extrabold uppercase tracking-[0.14em] text-subtle">
            Select Staff Member
          </label>
          {activeStaff.length === 0 ? (
            <div className={`rounded-[18px] border ${regBorder} bg-[var(--reg-panel,var(--card))] p-6 text-center text-[13px] font-semibold text-subtle`}>
              No active staff members found
            </div>
          ) : (
            activeStaff.map(staff => {
              const selected = selectedStaff?.id === staff.id;
              return (
                <button
                  key={staff.id}
                  onClick={() => handleSelectStaff(staff)}
                  aria-pressed={selected}
                  className={`flex min-h-[68px] w-full items-center gap-3.5 rounded-[18px] border-2 px-4 py-3 text-left transition-all ${
                    selected
                      ? `border-[var(--reg-emerald,var(--success))] ${emeraldSoft} shadow-[var(--reg-ring,0_0_0_3px_rgba(0,168,107,0.18))]`
                      : `${regBorder} bg-[var(--reg-panel,var(--card))] hover:border-[var(--reg-emerald,var(--success))]`
                  }`}
                >
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] text-[14px] font-extrabold ${
                      selected ? `${emeraldBg} ${onEmerald}` : `${emeraldSoft} ${emeraldText}`
                    }`}
                  >
                    {staff.name.split(' ').map(n => n[0]).join('').toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-extrabold leading-snug text-[var(--text)]">
                      {staff.name}
                    </div>
                    {/* Email is stripped for pos-only callers; fall back to role. */}
                    <div className="truncate text-[12px] text-subtle">
                      {staff.email || staff.roleName || staff.role}
                    </div>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.08em] ${staff.roleColor ?? roleColors[staff.role] ?? 'bg-[var(--reg-indigo-soft,var(--primary-soft))] text-[var(--reg-indigo-text,var(--primary))]'}`}
                  >
                    {staff.roleName ?? roleLabels[staff.role] ?? staff.role}
                  </span>
                  {selected && (
                    <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${emeraldBg} ${onEmerald}`}>
                      <IconCheck size={14} />
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {selectedStaff && !noPasscode && (
          <div className="flex flex-col gap-2">
            <label
              htmlFor="staff-pin-entry"
              className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.14em] text-subtle"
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
              className={`h-16 w-full rounded-[18px] border-2 bg-[var(--input-bg)] px-4 text-center font-extrabold text-[var(--text)] transition-all placeholder:font-semibold placeholder:tracking-normal placeholder:text-subtle focus:outline-none ${
                error
                  ? 'border-[var(--reg-red,var(--danger))] shadow-[0_0_0_3px_var(--reg-red-soft,var(--danger-soft))]'
                  : `${regBorder} focus:border-[var(--reg-emerald,var(--success))] focus:shadow-[var(--reg-ring,0_0_0_3px_rgba(0,168,107,0.18))]`
              } ${pin ? 'text-[26px] tracking-[0.6em] [text-indent:0.6em]' : 'text-[14px] tracking-normal'}`}
            />
            {error && (
              <div className="rounded-full bg-[var(--reg-red-soft,var(--danger-soft))] px-3.5 py-2 text-center text-[12px] font-bold text-[var(--reg-red-text,var(--danger))]">
                {error}
              </div>
            )}
          </div>
        )}

        {noPasscode && (
          <div className="rounded-[18px] border border-[var(--reg-amber,var(--warning))] bg-[var(--reg-amber-soft,var(--warning-soft))] p-4 text-[13px] leading-relaxed text-[var(--reg-amber-text,var(--warning))]">
            <span className="font-extrabold">{selectedStaff?.name}</span> has not set a passcode yet.
            Ask them to create one in <span className="font-extrabold">Settings → Security</span> before
            completing this sale.
          </div>
        )}

        {selectedStaff && !noPasscode && (
          <div className={`flex items-center gap-2.5 rounded-[18px] border ${regBorder} ${emeraldSoft} p-3.5`}>
            <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${emeraldBg} ${onEmerald}`}>
              <IconCheck size={14} />
            </div>
            <span className={`text-[13px] ${emeraldText}`}>
              <span className="font-extrabold">{selectedStaff.name}</span> will be recorded as the cashier for this sale
            </span>
          </div>
        )}
      </div>
    </Modal>
  );
}
