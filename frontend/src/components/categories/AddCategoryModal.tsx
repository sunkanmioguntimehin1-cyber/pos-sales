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
  /**
   * Just-created top-level category. Products cannot be added under a
   * parent, so instead of closing we prompt for its first subcategory
   * (encouraged, not forced — "Done" closes as before).
   */
  const [createdParent, setCreatedParent] = useState<{
    id: string; name: string; requiresSize: boolean; sizeProfile: 'ring' | 'custom'; hasStones: boolean;
  } | null>(null);
  const [showSubcategoryPrompt, setShowSubcategoryPrompt] = useState(false);
  const {
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<CategoryFormData>({ defaultValues: emptyCategoryFormData });

  const parentOptions = topLevelCategories(categories);
  // The just-created parent may not be in the refetched list yet; make
  // sure the subcategory form can still show it as the chosen parent.
  const parentOptionsWithCreated = createdParent &&
    !parentOptions.some(p => p.id === createdParent.id)
    ? [...parentOptions, {
        id: createdParent.id,
        name: createdParent.name,
        requiresSize: createdParent.requiresSize,
        sizeProfile: createdParent.requiresSize ? createdParent.sizeProfile : 'none',
        hasStones: createdParent.hasStones,
      } as unknown as CategoryDisplay]
    : parentOptions;
  const initialParent = initialParentId ? categories.find(c => c.id === initialParentId) : undefined;

  useEffect(() => {
    if (isOpen) {
      setCreatedParent(null);
      setShowSubcategoryPrompt(false);
      // A subcategory usually follows its parent's size rule; pre-fill it
      // (still editable) so Rings under sized Jewellery needs no re-ticking.
      reset({
        ...emptyCategoryFormData,
        parentId: initialParent?.id ?? '',
        requiresSize: initialParent?.requiresSize ?? false,
        sizeProfile: initialParent?.sizeProfile === 'custom' ? 'custom' : 'ring',
        hasStones: initialParent?.hasStones ?? false,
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
      const created = await onAdd({
        name: formData.name.trim(),
        description: formData.description.trim(),
        color: formData.color,
        parentId: formData.parentId || null,
        requiresSize: formData.requiresSize,
        sizeProfile: formData.requiresSize ? formData.sizeProfile : 'none',
        hasStones: formData.hasStones,
      }) as { id?: string } | undefined;
      if (!formData.parentId && created?.id) {
        // New parent category: prompt for a subcategory under it,
        // because no product can be added until one exists.
        setCreatedParent({
          id: created.id,
          name: formData.name.trim(),
          requiresSize: formData.requiresSize,
          sizeProfile: formData.sizeProfile,
          hasStones: formData.hasStones,
        });
        setShowSubcategoryPrompt(true);
        return;
      }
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
    setCreatedParent(null);
    setShowSubcategoryPrompt(false);
    onClose();
  };

  /** From the prompt: reopen the form as a subcategory of the new parent. */
  const handleAddSubcategoryNow = () => {
    if (!createdParent) return;
    reset({
      ...emptyCategoryFormData,
      parentId: createdParent.id,
      requiresSize: createdParent.requiresSize,
      sizeProfile: createdParent.sizeProfile,
      hasStones: createdParent.hasStones,
    });
    setSubmitError(null);
    setShowSubcategoryPrompt(false);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={
        showSubcategoryPrompt && createdParent
          ? `${createdParent.name} created`
          : initialParent
            ? `Add Subcategory under ${initialParent.name}`
            : createdParent
              ? `Add Subcategory under ${createdParent.name}`
              : 'Add New Category'
      }
      width="md"
      footer={
        showSubcategoryPrompt ? (
          <>
            <button
              onClick={handleClose}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Done for now
            </button>
            <button
              onClick={handleAddSubcategoryNow}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              Add a subcategory
            </button>
          </>
        ) : (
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
        )
      }
    >
      {submitError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
          {submitError}
        </div>
      )}
      {showSubcategoryPrompt && createdParent ? (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-3 text-[13px] text-[var(--text)]">
          <span className="font-semibold">“{createdParent.name}” is a parent category.</span>{' '}
          Products are added under a subcategory, not directly under a parent — so add at least one
          subcategory under {createdParent.name} (for example {createdParent.name} › …) before adding
          products to it. You can also do this later from Categories.
        </div>
      ) : (
        <CategoryForm control={control} errors={errors} parentOptions={parentOptionsWithCreated} />
      )}
    </Modal>
  );
}
