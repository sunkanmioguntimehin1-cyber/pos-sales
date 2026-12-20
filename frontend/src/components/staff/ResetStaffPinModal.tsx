'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconLock } from '@/components/ui/Icons';
import { PasswordField } from '@/components/shared/PasswordField';
import { useResetStaffPin } from '@/lib/hooks/useStaff';
import { Staff } from './types';

interface ResetStaffPinModalProps {
  isOpen: boolean;
  onClose: () => void;
  staff: Staff | null;
}

const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] tracking-widest placeholder:text-subtle placeholder:tracking-normal outline-none focus:border-[var(--primary)] transition-all";
const labelCls = "block text-[11px] font-semibold text-muted mb-1.5";

/**
 * Admin set/reset of a staff member's POS passcode.
 *
 * This is the recovery path for a forgotten passcode (and the way to give a
 * first passcode to someone who never set one), so it never asks for the
 * current passcode — the backend authorises it with `staff:manage` plus the
 * role ceiling. Both fields always start empty and opt out of autofill: a
 * prefilled passcode field is how the wrong person's code gets saved.
 * The modal closes only on success; a server refusal (e.g. the target
 * outranks the caller) is shown inline and the entries are kept for a retry.
 */
export function ResetStaffPinModal({ isOpen, onClose, staff }: ResetStaffPinModalProps) {
  const resetPin = useResetStaffPin();
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');

  // Parent keys this modal by staff id, so each person starts with empty fields.
  if (!staff) return null;

  const isSet = staff.hasPin === false;
  const actionLabel = isSet ? 'Set passcode' : 'Reset passcode';
  const digitsOnly = (value: string) => value.replace(/\D/g, '').slice(0, 6);

  const handleClose = () => {
    if (resetPin.isPending) return;
    setPin('');
    setConfirmPin('');
    setError('');
    onClose();
  };

  const handleSubmit = async () => {
    setError('');
    if (!/^\d{4,6}$/.test(pin)) {
      setError('New passcode must be 4 to 6 digits');
      return;
    }
    if (pin !== confirmPin) {
      setError('Passcodes do not match');
      return;
    }
    try {
      await resetPin.mutateAsync({
        staffId: staff.id,
        pin,
        confirmPin,
        staffName: staff.name,
        hadPin: staff.hasPin,
      });
      // Success toast comes from the hook; only now is it safe to close.
      setPin('');
      setConfirmPin('');
      onClose();
    } catch (err) {
      setError(
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error
          ?? 'Failed to update passcode'
      );
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={`${actionLabel} — ${staff.name}`}
      width="sm"
      footer={
        <>
          <button
            onClick={handleClose}
            disabled={resetPin.isPending}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={resetPin.isPending}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-40"
          >
            {resetPin.isPending ? 'Saving...' : actionLabel}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 shrink-0 rounded-lg bg-[var(--warning-soft)] flex items-center justify-center text-[var(--warning)]">
            <IconLock size={16} />
          </div>
          <p className="text-[12px] text-muted">
            {isSet ? (
              <>
                <span className="font-semibold text-[var(--text)]">{staff.name}</span> has not
                set a POS passcode yet, so they cannot complete a sale. Set one here and tell
                them what it is — they can change it later in Settings → Security.
              </>
            ) : (
              <>
                This replaces <span className="font-semibold text-[var(--text)]">{staff.name}</span>&apos;s
                current POS passcode. The old passcode stops working immediately; tell them the
                new one — they can change it later in Settings → Security.
              </>
            )}
          </p>
        </div>

        <div>
          <label className={labelCls} htmlFor="reset-staff-pin-new">New Passcode</label>
          <PasswordField
            id="reset-staff-pin-new"
            toggleLabel="passcode"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={pin}
            onChange={(e) => setPin(digitsOnly(e.target.value))}
            placeholder="4 to 6 digits"
            className={inputCls}
          />
        </div>

        <div>
          <label className={labelCls} htmlFor="reset-staff-pin-confirm">Confirm Passcode</label>
          <PasswordField
            id="reset-staff-pin-confirm"
            toggleLabel="passcode"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={confirmPin}
            onChange={(e) => setConfirmPin(digitsOnly(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmit();
            }}
            placeholder="Re-enter passcode"
            className={inputCls}
          />
        </div>

        {error && (
          <div className="text-[12px] text-[var(--danger)] font-medium">{error}</div>
        )}
      </div>
    </Modal>
  );
}
