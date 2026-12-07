'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconAlertTriangle } from '@/components/ui/Icons';
import type { Role } from '@/lib/api/roles';
import { useRequestRoleDelete } from '@/lib/hooks/useRoles';
import { formLabelCls } from '@/components/shared/SectionBar';

interface RequestDeleteRoleModalProps {
  isOpen: boolean;
  onClose: () => void;
  role: Role | null;
}

const textareaCls =
  'w-full px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all resize-y';

/**
 * The admin's route to deleting a role: only a super admin deletes, so an
 * admin with `roles:manage` sends a request with a reason and the super
 * admin approves or rejects it from the Roles screen. The parent keys this
 * component by role, so the reason starts empty on every open.
 */
export function RequestDeleteRoleModal({ isOpen, onClose, role }: RequestDeleteRoleModalProps) {
  const [reason, setReason] = useState('');
  const requestDelete = useRequestRoleDelete();

  if (!role) return null;

  const trimmed = reason.trim();
  const inUse = role.memberCount > 0;

  const handleSubmit = () => {
    if (!trimmed) return;
    requestDelete.mutate({ roleId: role.id, reason: trimmed }, { onSuccess: onClose });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Request role deletion"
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
            disabled={!trimmed || requestDelete.isPending}
            className="h-9 px-4 bg-[var(--danger)] hover:opacity-90 disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            Send request
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 shrink-0 rounded-full bg-[var(--danger-soft)] flex items-center justify-center">
            <IconAlertTriangle size={20} className="text-[var(--danger)]" />
          </div>
          <p className="text-[13px] text-muted">
            Only a super admin can delete a role. Ask for{' '}
            <span className="font-semibold text-[var(--text)]">{role.name}</span> to be deleted and
            a super admin will approve or reject the request — you will see the outcome here.
          </p>
        </div>

        {inUse && (
          <p className="text-[12px] text-[var(--warning)]">
            This role is assigned to {role.memberCount} staff member{role.memberCount === 1 ? '' : 's'}.
            You can still request deletion, but it cannot be approved until they are reassigned to
            another role.
          </p>
        )}

        <div>
          <label htmlFor="role-delete-reason" className={formLabelCls}>
            Reason for deleting
          </label>
          <textarea
            id="role-delete-reason"
            className={textareaCls}
            rows={3}
            maxLength={500}
            placeholder="Why should this role be deleted?"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
      </div>
    </Modal>
  );
}
