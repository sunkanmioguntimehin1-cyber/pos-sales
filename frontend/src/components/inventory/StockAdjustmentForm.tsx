'use client';
import { useForm, Controller } from 'react-hook-form';
import { IconAlertTriangle } from '@/components/ui/Icons';
import { StockAdjustmentFormData, InventoryItem, ADJUSTMENT_TYPE_OPTIONS } from './types';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

interface StockAdjustmentFormProps {
  onSubmit: (data: StockAdjustmentFormData) => Promise<void> | void;
  inventory: InventoryItem[];
  /** Name of the location adjustments will be applied to. */
  locationName?: string;
}

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";
const selectErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--danger)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";
const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all";
const inputErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--danger)] transition-all";

export function StockAdjustmentForm({ onSubmit, inventory, locationName }: StockAdjustmentFormProps) {
  const {
    control,
    handleSubmit,
    reset,
    setError,
    watch,
    formState: { errors },
  } = useForm<StockAdjustmentFormData>({
    defaultValues: {
      productId: '',
      type: '',
      quantity: '',
      note: '',
      minQuantity: '',
    },
  });

  // The location's current target for the product in the dropdown, so the
  // field can show what the new minimum level would replace.
  const selectedProductId = watch('productId');
  const currentMinLevel = inventory.find((item) => item.id === selectedProductId)?.reorder;

  const validateForm = (data: StockAdjustmentFormData): boolean => {
    let hasErrors = false;

    if (!data.productId) {
      setError('productId', { type: 'manual', message: 'Please select a product' });
      hasErrors = true;
    }
    if (!data.type) {
      setError('type', { type: 'manual', message: 'Please select adjustment type' });
      hasErrors = true;
    }
    // Whole units only: parseInt would silently turn "2.5" into 2.
    if (!/^\d+$/.test(data.quantity.trim()) || parseInt(data.quantity, 10) <= 0) {
      setError('quantity', { type: 'manual', message: 'Quantity must be a positive whole number' });
      hasErrors = true;
    }
    if (data.minQuantity !== undefined && data.minQuantity !== '' && !/^\d+$/.test(data.minQuantity.trim())) {
      setError('minQuantity', { type: 'manual', message: 'Minimum level must be a whole number, 0 or more' });
      hasErrors = true;
    }

    return !hasErrors;
  };

  const onFormSubmit = async (data: StockAdjustmentFormData) => {
    if (!validateForm(data)) return;

    try {
      // An empty min level just means the target is being left alone.
      await onSubmit({
        ...data,
        minQuantity: data.minQuantity?.trim() ? data.minQuantity : undefined,
      });
    } catch {
      // The panel stays open on failure (the error is toasted by the API
      // interceptor / screen); keep the entered values so it can be resent.
      // Resetting unconditionally, as before, wiped them on failure too.
      return;
    }
    reset({
      productId: '',
      type: '',
      quantity: '',
      note: '',
      minQuantity: '',
    });
  };

  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl p-4 h-fit">
      <SectionBar
        title="Stock adjustment"
        className="mb-2"
        action={<IconAlertTriangle size={13} className="text-[var(--warning)]" />}
      />
      <div className="text-[11px] text-subtle mb-3.5">
        Applied to <span className="font-semibold text-[var(--text)]">{locationName ?? 'head office'}</span>.
      </div>
      <form id="stock-adjustment-form" onSubmit={handleSubmit(onFormSubmit)} className="flex flex-col gap-3">
        <div>
          <label className={formLabelCls}>Product *</label>
          <Controller
            name="productId"
            control={control}
            render={({ field }) => (
              <>
                <select
                  {...field}
                  className={errors.productId ? selectErrorCls : selectCls}
                >
                  <option value="">Select product…</option>
                  {inventory.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.productCode}) — {item.onHand} on hand
                    </option>
                  ))}
                </select>
                {errors.productId && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.productId.message}</span>}
              </>
            )}
          />
        </div>

        <div>
          <label className={formLabelCls}>Type *</label>
          <Controller
            name="type"
            control={control}
            render={({ field }) => (
              <>
                <select
                  {...field}
                  className={errors.type ? selectErrorCls : selectCls}
                >
                  <option value="">Select type…</option>
                  {ADJUSTMENT_TYPE_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                {errors.type && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.type.message}</span>}
              </>
            )}
          />
        </div>

        <div>
          <label className={formLabelCls}>Quantity *</label>
          <Controller
            name="quantity"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="1"
                  className={errors.quantity ? inputErrorCls : inputCls}
                  placeholder="Enter quantity"
                />
                {errors.quantity && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.quantity.message}</span>}
              </>
            )}
          />
        </div>

        <div>
          <label className={formLabelCls}>Reason / Note</label>
          <Controller
            name="note"
            control={control}
            render={({ field }) => (
              <input
                {...field}
                type="text"
                className={inputCls}
                placeholder="e.g. Received PO-2024-012"
              />
            )}
          />
        </div>

        <div>
          <label className={formLabelCls}>
            Minimum Level (optional) — for {locationName ?? 'this location'}
          </label>
          <Controller
            name="minQuantity"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="0"
                  className={errors.minQuantity ? inputErrorCls : inputCls}
                  placeholder={currentMinLevel !== undefined ? `Set new target (currently ${currentMinLevel})` : 'Leave blank to keep current target'}
                />
                {errors.minQuantity && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.minQuantity.message}</span>}
              </>
            )}
          />
          <span className="text-[11px] text-subtle mt-1 block">
            0 turns the low-stock warning off for this product at this location.
          </span>
        </div>

        <button type="submit" className="w-full h-9 flex items-center justify-center bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white font-semibold rounded-lg text-[13px] shadow-sm transition-all">
          Apply Adjustment
        </button>
      </form>

      <CriticalAlerts inventory={inventory} />
    </div>
  );
}

function CriticalAlerts({ inventory }: { inventory: InventoryItem[] }) {
  const criticalItems = inventory.filter(p => p.status === 'critical' || p.status === 'out');

  if (criticalItems.length === 0) return null;

  return (
    <div className="mt-4 pt-4 border-t border-[var(--border)]">
      <SectionBar title="Critical alerts" className="mb-2.5" />
      {criticalItems.map(item => (
        <div key={item.id} className="p-2.5 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] rounded-lg mb-1.5">
          <div className="text-xs font-semibold text-[var(--text)]">{item.name}</div>
          <div className="text-[11px] text-[var(--danger)] mt-0.5">{item.onHand === 0 ? 'Out of stock' : `${item.onHand} units left`}</div>
        </div>
      ))}
    </div>
  );
}
