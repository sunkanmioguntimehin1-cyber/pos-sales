'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { BranchForm } from './BranchForm';
import { BranchFormData, emptyBranchFormData } from './types';
import { Branch } from '@/lib/api/branches';

interface EditBranchModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** May return a promise; the modal stays open if it rejects (e.g. duplicate login email). */
  onEdit: (id: string, data: BranchFormData) => void | Promise<void>;
  branch: Branch | null;
}

export function EditBranchModal({ isOpen, onClose, onEdit, branch }: EditBranchModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<BranchFormData>({
    defaultValues: emptyBranchFormData,
  });

  // `defaultValues` is only read on mount, and this modal stays mounted across
  // opens — so without an explicit reset the second branch you edit would show
  // the first one's details. It also used to blank the manager and infer status
  // from `isDefault`, which is a separate concern entirely.
  useEffect(() => {
    if (!isOpen || !branch) return;
    reset({
      name: branch.name,
      address: branch.address || '',
      phone: branch.phone || '',
      manager: branch.manager || '',
      status: branch.status,
      // A branch with a login edits it in place; one without gets the
      // add-a-login toggle, off until asked for. Passwords always start
      // empty — blank means "keep the current password".
      createLogin: false,
      hasLogin: Boolean(branch.login),
      loginEmail: branch.login?.email || '',
      loginPassword: '',
      loginConfirmPassword: '',
      loginEnabled: branch.login ? branch.login.enabled : true,
    });
  }, [isOpen, branch, reset]);

  const onFormSubmit = async (data: BranchFormData) => {
    if (!branch) return;
    setIsSubmitting(true);
    try {
      await onEdit(branch.id, data);
      handleClose();
    } catch {
      // Error already toasted by the API layer; keep the form open to fix it.
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    reset(emptyBranchFormData);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Edit Branch"
      width="lg"
      footer={
        <>
          <button
            onClick={handleClose}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit(onFormSubmit)}
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Saving…' : 'Save Changes'}
          </button>
        </>
      }
    >
      <BranchForm
        control={control}
        errors={errors}
        isHeadOffice={branch?.type === 'head_office'}
        mode="edit"
        showLogin
      />
    </Modal>
  );
}
