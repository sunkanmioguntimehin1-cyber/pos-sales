'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { BranchForm } from './BranchForm';
import { BranchFormData, emptyBranchFormData } from './types';

interface AddBranchModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** May return a promise; the modal stays open if it rejects (e.g. duplicate login email). */
  onAdd: (data: BranchFormData) => void | Promise<void>;
  /**
   * Show the Branch login section (create-login toggle on by default). Off by
   * default so quick-add callers whose handler only creates the branch never
   * offer credential fields they would silently drop.
   */
  withLogin?: boolean;
}

export function AddBranchModal({ isOpen, onClose, onAdd, withLogin = false }: AddBranchModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<BranchFormData>({
    defaultValues: emptyBranchFormData,
  });

  // Start every open from a clean form: passwords are never carried over
  // from a previous attempt or prefilled.
  useEffect(() => {
    if (isOpen) reset(emptyBranchFormData);
  }, [isOpen, reset]);

  const onFormSubmit = async (data: BranchFormData) => {
    setIsSubmitting(true);
    try {
      await onAdd(data);
      handleClose();
    } catch {
      // The API layer already toasts the error; keep the form (and the login
      // details typed into it) so the user can fix e.g. a duplicate email.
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
      title="Add New Branch"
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
            {isSubmitting ? 'Adding…' : 'Add Branch'}
          </button>
        </>
      }
    >
      <BranchForm control={control} errors={errors} mode="add" showLogin={withLogin} />
    </Modal>
  );
}
