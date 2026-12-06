'use client';
import { useEffect, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconTrash } from '@/components/ui/Icons';
import { CategoryDisplay, categoryApiError } from './types';

interface DeleteCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  /** Must reject on failure so the modal stays open with the server error. */
  onConfirm: () => Promise<unknown>;
}

export function DeleteCategoryModal({ isOpen, onClose, category, onConfirm }: DeleteCategoryModalProps) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (isOpen) setSubmitError(null);
  }, [isOpen, category?.id]);

  const handleClose = () => {
    setSubmitError(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (isDeleting) return;
    setSubmitError(null);
    setIsDeleting(true);
    try {
      await onConfirm();
      handleClose();
    } catch (error) {
      // The server blocks deleting a category that still has subcategories
      // or products; surface its reason here and stay open.
      setSubmitError(categoryApiError(error));
    } finally {
      setIsDeleting(false);
    }
  };

  const blockedReasons: string[] = [];
  if (category && category.childCount > 0) {
    blockedReasons.push(`${category.childCount} subcategor${category.childCount > 1 ? 'ies' : 'y'}`);
  }
  if (category && category.productCount > 0) {
    blockedReasons.push(`${category.productCount} product${category.productCount > 1 ? 's' : ''} directly in it`);
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Delete Category"
      width="sm"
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
            disabled={isDeleting}
            className="h-9 px-4 bg-[var(--danger)] hover:bg-red-600 text-white rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isDeleting ? 'Deleting…' : 'Delete'}
          </button>
        </>
      }
    >
      <div className="text-center py-4">
        <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-[var(--danger-soft)] flex items-center justify-center">
          <IconTrash size={24} className="text-[var(--danger)]" />
        </div>
        <p className="text-[var(--text)] text-[15px] font-semibold mb-2">Are you sure?</p>
        <p className="text-muted text-[13px]">
          This will permanently delete{' '}
          <span className="text-[var(--text)] font-medium">
            {category?.parentName ? `${category.parentName} › ${category.name}` : category?.name}
          </span>.
          {blockedReasons.length > 0 && (
            <span className="block mt-2 text-[var(--warning)] text-[12px]">
              This category still has {blockedReasons.join(' and ')}. It cannot be deleted until
              those are moved or deleted first.
            </span>
          )}
          <span className="block mt-2">This action cannot be undone.</span>
        </p>
        {submitError && (
          <div className="mt-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)] text-left">
            {submitError}
          </div>
        )}
      </div>
    </Modal>
  );
}
