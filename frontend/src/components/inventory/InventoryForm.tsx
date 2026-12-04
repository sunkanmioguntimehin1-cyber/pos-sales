'use client';
import { Control, FieldErrors, Controller } from 'react-hook-form';
import { InventoryFormData } from './types';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all";
const inputErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--danger)] transition-all";
const labelCls = formLabelCls;

interface InventoryFormProps {
  control: Control<InventoryFormData>;
  errors: FieldErrors<InventoryFormData>;
  /** Hide the Cost Price field for roles without `products:cost` (e.g. Mid Admin). */
  canViewCost?: boolean;
}

export function InventoryForm({ control, errors, canViewCost = true }: InventoryFormProps) {
  return (
    <>
      <SectionBar title="Product details" className="mb-4" />
      <div className="mb-4">
        <label className={labelCls}>Product Code *</label>
        <Controller
          name="productCodeType"
          control={control}
          render={({ field: codeTypeField }) => (
            <div className="space-y-2">
              <div className="flex gap-1 p-[3px] bg-[var(--surface-2)] rounded-lg border border-[var(--border-strong)] w-fit">
                <button
                  type="button"
                  onClick={() => codeTypeField.onChange('auto')}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
                    codeTypeField.value === 'auto'
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-muted hover:text-[var(--text)]'
                  }`}
                >
                  Auto-generate
                </button>
                <button
                  type="button"
                  onClick={() => codeTypeField.onChange('manual')}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
                    codeTypeField.value === 'manual'
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-muted hover:text-[var(--text)]'
                  }`}
                >
                  Manual
                </button>
              </div>
              {codeTypeField.value === 'manual' && (
                <Controller
                  name="productCode"
                  control={control}
                  render={({ field }) => (
                    <>
                      <input
                        {...field}
                        type="text"
                        className={errors.productCode ? inputErrorCls : inputCls}
                        placeholder="Enter product code"
                      />
                      {errors.productCode && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.productCode.message}</span>}
                    </>
                  )}
                />
              )}
            </div>
          )}
        />
      </div>

      <div className={`grid ${canViewCost ? 'grid-cols-3' : 'grid-cols-2'} gap-3 mb-4`}>
        <div>
          <label className={labelCls}>Name *</label>
          <Controller
            name="name"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="text"
                  className={errors.name ? inputErrorCls : inputCls}
                  placeholder="Product name"
                />
                {errors.name && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.name.message}</span>}
              </>
            )}
          />
        </div>
        <div>
          <label className={labelCls}>Selling Price *</label>
          <Controller
            name="price"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="0"
                  step="0.01"
                  className={errors.price ? inputErrorCls : inputCls}
                  placeholder="0.00"
                />
                {errors.price && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.price.message}</span>}
              </>
            )}
          />
        </div>
        {canViewCost && (
          <div>
            <label className={labelCls}>Cost Price</label>
            <Controller
              name="costPrice"
              control={control}
              render={({ field }) => (
                <input
                  {...field}
                  type="number"
                  min="0"
                  step="0.01"
                  className={inputCls}
                  placeholder="0.00"
                />
              )}
            />
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 mb-4">
        <div>
          <label className={labelCls}>On Hand *</label>
          <Controller
            name="onHand"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="0"
                  className={errors.onHand ? inputErrorCls : inputCls}
                  placeholder="0"
                />
                {errors.onHand && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.onHand.message}</span>}
              </>
            )}
          />
        </div>
        <div>
          <label className={labelCls}>Reorder Point *</label>
          <Controller
            name="reorder"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="0"
                  className={errors.reorder ? inputErrorCls : inputCls}
                  placeholder="0"
                />
                {errors.reorder && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.reorder.message}</span>}
              </>
            )}
          />
        </div>
      </div>
    </>
  );
}
