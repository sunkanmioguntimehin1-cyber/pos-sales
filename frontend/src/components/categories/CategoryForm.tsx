'use client';
import { Control, Controller } from 'react-hook-form';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

export interface CategoryFormData {
  name: string;
  description: string;
}

export const emptyCategoryFormData: CategoryFormData = {
  name: '',
  description: '',
};

const inputCls = "input w-full";
const inputErrorCls = "input w-full border-[var(--danger)]";

interface CategoryFormProps {
  control: Control<CategoryFormData>;
  errors: {
    name?: { message?: string };
    description?: { message?: string };
  };
}

/**
 * Only fields the backend stores (name, description). The old emoji picker
 * and status select were never sent, so choosing them changed nothing.
 */
export function CategoryForm({ control, errors }: CategoryFormProps) {
  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Category details" />
      <div>
        <label className={formLabelCls}>Category Name *</label>
        <Controller
          name="name"
          control={control}
          render={({ field }) => (
            <>
              <input
                {...field}
                type="text"
                className={errors.name ? inputErrorCls : inputCls}
                placeholder="Enter category name"
              />
              {errors.name && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.name.message}</span>}
            </>
          )}
        />
      </div>

      <div>
        <label className={formLabelCls}>Description</label>
        <Controller
          name="description"
          control={control}
          render={({ field }) => (
            <textarea
              {...field}
              className="input h-20 w-full resize-none py-2"
              placeholder="Brief description of this category"
            />
          )}
        />
      </div>
    </div>
  );
}
