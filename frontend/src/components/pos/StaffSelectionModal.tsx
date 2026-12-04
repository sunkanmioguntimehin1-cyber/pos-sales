'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconUser } from '@/components/ui/Icons';
import { Staff } from '@/components/staff/types';

interface StaffSelectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (staff: Staff) => void;
  staffList: Staff[];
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

export function StaffSelectionModal({ isOpen, onClose, onSelect, staffList }: StaffSelectionModalProps) {
  const [selectedStaff, setSelectedStaff] = useState<Staff | null>(null);

  const handleConfirm = () => {
    if (selectedStaff) {
      onSelect(selectedStaff);
      setSelectedStaff(null);
      onClose();
    }
  };

  const handleClose = () => {
    setSelectedStaff(null);
    onClose();
  };

  const activeStaff = staffList.filter(s => s.status === 'active');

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
            disabled={!selectedStaff}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            Confirm & Complete Sale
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
              <div className="p-4 text-center text-[13px] text-subtle">No active staff members found</div>
            ) : (
              activeStaff.map(staff => (
                <button
                  key={staff.id}
                  onClick={() => setSelectedStaff(staff)}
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
                    <div className="text-[11px] text-subtle">{staff.email}</div>
                  </div>
                  <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${roleColors[staff.role]}`}>
                    {roleLabels[staff.role]}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>

        {selectedStaff && (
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
