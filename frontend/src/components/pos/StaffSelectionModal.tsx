'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconUser, IconLock } from '@/components/ui/Icons';
import { Staff } from '@/components/staff/types';
import { useVerifyPin } from '@/lib/hooks/useStaff';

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

export function StaffSelectionModal({ isOpen, onClose, onSelect, staffList, branchId, branchName }: StaffSelectionModalProps) {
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
      await verifyPin.mutateAsync({ staffId: selectedStaff.id, pin, branchId });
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

  // Branch logins have no passcode and never sell; only active staff of
  // this branch are selectable.
  const activeStaff = staffList.filter(s => s.status === 'active' && s.role !== 'branch');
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
        <>
          <button
            onClick={handleClose}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={!canConfirm}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            {verifyPin.isPending ? 'Verifying…' : 'Confirm & Complete Sale'}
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
            <div className="text-[11px] text-muted">Select the staff member completing this sale</div>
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
              activeStaff.map(staff => (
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
                  </div>
                  <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${staff.roleColor ?? roleColors[staff.role] ?? 'bg-[var(--primary-soft)] text-[var(--primary)]'}`}>
                    {staff.roleName ?? roleLabels[staff.role] ?? staff.role}
                  </span>
                </button>
              ))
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

        {noPasscode && (
          <div className="p-3 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[12px] text-[var(--warning)]">
            <span className="font-semibold">{selectedStaff?.name}</span> has not set a passcode yet.
            Ask them to create one in <span className="font-semibold">Settings → Security</span> before
            completing this sale.
          </div>
        )}

        {selectedStaff && !noPasscode && (
          <div className="p-3 bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_25%,transparent)] rounded-lg flex items-center gap-2">
            <div className="w-6 h-6 rounded-full bg-[var(--success)]/20 flex items-center justify-center text-[var(--success)]">
              <IconUser size={14} />
            </div>
            <span className="text-[12px] text-[var(--success)]">
              <span className="font-semibold">{selectedStaff.name}</span> will be recorded as the cashier for this sale
            </span>
          </div>
        )}
      </div>
    </Modal>
  );
}
