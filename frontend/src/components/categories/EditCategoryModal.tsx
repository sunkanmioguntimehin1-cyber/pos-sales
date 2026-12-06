'use client';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { CategoryForm, CategoryFormData, emptyCategoryFormData } from './CategoryForm';
import { CategoryDisplay, categoryApiError } from './types';
import { topLevelCategories, type UpdateCategoryData } from '@/lib/api/products';

interface EditCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  /** Must reject on failure so the modal stays open with the server error. */
  onUpdate: (id: string, data: UpdateCategoryData) => Promise<unknown>;
  categories: CategoryDisplay[];
}

export function EditCategoryModal({ isOpen, onClose, category, onUpdate, categories }: EditCategoryModalProps) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const {
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<CategoryFormData>({ defaultValues: emptyCategoryFormData });

  useEffect(() => {
    if (category && isOpen) {
      reset({
        name: category.name,
        description: category.description || '',
        color: category.color || '',
        parentId: category.parentId ?? '',
        requiresSize: category.requiresSize,
        sizeProfile: category.sizeProfile === 'custom' ? 'custom' : 'ring',
        hasStones: category.hasStones,
      });
      setSubmitError(null);
    }
  }, [category, isOpen, reset]);

  // Two levels max: a category with subcategories cannot move under a parent,
  // and a category can never be its own parent.
  const parentLocked = (category?.childCount ?? 0) > 0;
  const parentOptions = topLevelCategories(categories).filter(c => c.id !== category?.id);

  const validateForm = (data: CategoryFormData): boolean => {
    if (!data.name.trim()) {
      setError('name', { type: 'manual', message: 'Category name is required' });
      return false;
    }
    const siblingClash = categories.some(c =>
      c.id !== category?.id &&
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

  const onFormSubmit = async (formData: CategoryFormData) => {
    if (!validateForm(formData) || !category || isSubmitting) return;
    setSubmitError(null);
    setIsSubmitting(true);
    try {
      await onUpdate(category.id, {
        name: formData.name.trim(),
        description: formData.description.trim(),
        color: formData.color,
        parentId: formData.parentId || null,
        requiresSize: formData.requiresSize,
        sizeProfile: formData.requiresSize ? formData.sizeProfile : 'none',
        hasStones: formData.hasStones,
      });
      handleClose();
    } catch (error) {
      // e.g. turning sizes off while sized products exist — server rejects,
      // form stays open with the reason.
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
      title="Edit Category"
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
            onClick={handleSubmit(onFormSubmit)}
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Saving…' : 'Save Changes'}
          </button>
        </>
      }
    >
      {category && (
        <>
          {submitError && (
            <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
              {submitError}
            </div>
          )}
          <CategoryForm
            control={control}
            errors={errors}
            parentOptions={parentOptions}
            parentLocked={parentLocked}
          />
        </>
      )}
    </Modal>
  );
}
