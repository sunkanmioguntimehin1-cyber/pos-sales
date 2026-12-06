'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { CategoryForm, CategoryFormData, emptyCategoryFormData } from './CategoryForm';
import { CategoryDisplay, categoryApiError } from './types';
import { topLevelCategories, type CreateCategoryData } from '@/lib/api/products';

interface AddCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Must reject on failure so the modal stays open with the server error. */
  onAdd: (data: CreateCategoryData) => Promise<unknown>;
  categories: CategoryDisplay[];
  /** Pre-select this parent (adding a subcategory under it). */
  initialParentId?: string | null;
}

export function AddCategoryModal({ isOpen, onClose, onAdd, categories, initialParentId = null }: AddCategoryModalProps) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<CategoryFormData>({ defaultValues: emptyCategoryFormData });

  const parentOptions = topLevelCategories(categories);
  const initialParent = initialParentId ? categories.find(c => c.id === initialParentId) : undefined;

  useEffect(() => {
    if (isOpen) {
      // A subcategory usually follows its parent's size rule; pre-fill it
      // (still editable) so Rings under sized Jewellery needs no re-ticking.
      reset({
        ...emptyCategoryFormData,
        parentId: initialParent?.id ?? '',
        requiresSize: initialParent?.requiresSize ?? false,
        sizeProfile: initialParent?.sizeProfile === 'custom' ? 'custom' : 'ring',
      });
      setSubmitError(null);
    }
    // Only re-seed when the modal opens for a (possibly different) parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialParentId]);

  const validateForm = (data: CategoryFormData): boolean => {
    if (!data.name.trim()) {
      setError('name', { type: 'manual', message: 'Category name is required' });
      return false;
    }
    // Names only clash among siblings: "Rings" can exist under two parents.
    const siblingClash = categories.some(c =>
      (c.parentId ?? '') === data.parentId &&
      c.name.trim().toLowerCase() === data.name.trim().toLowerCase(),
    );
    if (siblingClash) {
      setError('name', {
        type: 'manual',
        message: data.parentId ? 'A subcategory with this name already exists under that parent' : 'A top-level category with this name already exists',
      });
      return false;
    }
    return true;
  };

  const onSubmit = async (formData: CategoryFormData) => {
    if (!validateForm(formData) || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      await onAdd({
        name: formData.name.trim(),
        description: formData.description.trim(),
        color: formData.color,
        parentId: formData.parentId || null,
        requiresSize: formData.requiresSize,
        sizeProfile: formData.requiresSize ? formData.sizeProfile : 'none',
      });
      handleClose();
    } catch (error) {
      setSubmitError(categoryApiError(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    reset(emptyCategoryFormData);
    setSubmitError(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={initialParent ? `Add Subcategory under ${initialParent.name}` : 'Add New Category'}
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
            onClick={handleSubmit(onSubmit)}
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Adding…' : 'Add Category'}
          </button>
        </>
      }
    >
      {submitError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
          {submitError}
        </div>
      )}
      <CategoryForm control={control} errors={errors} parentOptions={parentOptions} />
    </Modal>
  );
}
