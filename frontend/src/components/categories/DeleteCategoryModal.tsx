'use client';
import { Modal } from '@/components/ui/Modal';
import { IconTrash } from '@/components/ui/Icons';

interface CategoryDisplay {
  id: string;
  name: string;
  description?: string;
  color?: string;
  productCount: number;
  isActive: boolean;
  createdAt: string;
}

interface DeleteCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  onConfirm: () => void;
}

export function DeleteCategoryModal({ isOpen, onClose, category, onConfirm }: DeleteCategoryModalProps) {
  const handleClose = () => {
    onClose();
  };

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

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
            className="h-9 px-4 bg-[var(--danger)] hover:bg-red-600 text-white rounded-lg text-[13px] font-semibold transition-all"
          >
            Delete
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
          This will permanently delete <span className="text-[var(--text)] font-medium">{category?.name}</span>.
          {category && category.productCount > 0 && (
            <span className="block mt-2 text-[var(--warning)] text-[12px]">
              Warning: This category has {category.productCount} product{category.productCount > 1 ? 's' : ''} associated with it.
            </span>
          )}
          <span className="block mt-2">This action cannot be undone.</span>
        </p>
      </div>
    </Modal>
  );
}
