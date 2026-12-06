'use client';
import { useState, useRef, useEffect, DragEvent, ChangeEvent } from 'react';
import { Control, FieldErrors, Controller, UseFormSetValue, useWatch } from 'react-hook-form';
import { IconX, IconUpload } from '@/components/ui/Icons';
import { Barcode } from '@/components/ui/Barcode';
import { barcodeFormatError } from '@/lib/utils/barcode';
import { useCategories, useStore } from '@/lib/hooks';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

export interface ProductSizeStock {
  size: string;
  quantity: number;
}

export type ProductSex = '' | 'female' | 'male';

/**
 * Mirrors the product schema. "Low/out of stock" is derived from `stock` vs
 * `lowStockThreshold` at render time, so only the real `isActive` flag is
 * editable here alongside the stored attributes (description, size, colour).
 */
export interface ProductFormData {
  productCodeType: 'auto' | 'manual';
  productCode: string;
  name: string;
  /** Category *id* — the backend filters and stores categoryId. */
  category: string;
  description: string;
  size: string;
  sex: ProductSex;
  sizeStocks: ProductSizeStock[];
  colour: string;
  sellingPrice: string;
  cost: string;
  overheadCost: string;
  operatingCost: string;
  stock: string;
  status: string;
  /** Whether this product attracts the store's tax rate. */
  taxable: boolean;
  image: File | null;
}

export const emptyFormData: ProductFormData = {
  productCodeType: 'auto',
  productCode: '',
  name: '',
  category: '',
  description: '',
  size: '',
  sex: '',
  sizeStocks: [],
  colour: '',
  sellingPrice: '',
  cost: '',
  overheadCost: '',
  operatingCost: '',
  stock: '',
  status: 'active',
  taxable: true,
  image: null,
};


const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all";
const inputErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--danger)] transition-all";
const labelCls = formLabelCls;
const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

const FEMALE_SIZES = ['5', '6', '7', '8', '9', '10'] as const;
const MALE_SIZES = ['7', '8', '9', '10', '11', '12', '13', '14', '15'] as const;

type SizeTab = 'female' | 'male' | 'custom';

function getSizesForSex(sex: ProductSex): readonly string[] {
  if (sex === 'female') return FEMALE_SIZES;
  if (sex === 'male') return MALE_SIZES;
  return [];
}

function normalizeSizeStocksForSex(sex: ProductSex, sizeStocks: ProductSizeStock[] | undefined): ProductSizeStock[] {
  const allowed = new Set(getSizesForSex(sex));
  const map = new Map<string, number>();
  for (const entry of sizeStocks || []) {
    const size = String(entry?.size ?? '').trim();
    const qty = Number(entry?.quantity);
    if (!allowed.has(size) || !Number.isFinite(qty) || qty < 0) continue;
    map.set(size, Math.floor(qty));
  }
  return Array.from(allowed)
    .filter((size) => map.has(size))
    .map((size) => ({ size, quantity: map.get(size) ?? 0 }));
}

function sizeStocksTotal(sizeStocks: ProductSizeStock[] | undefined): number {
  return (sizeStocks || []).reduce((sum, entry) => sum + (Number(entry.quantity) || 0), 0);
}

function formatSizeLabel(sex: ProductSex, sizeStocks: ProductSizeStock[] | undefined, fallbackSize: string): string {
  if (sex === 'female' || sex === 'male') {
    const sizes = normalizeSizeStocksForSex(sex, sizeStocks).map((entry) => entry.size);
    if (sizes.length === 0) return '';
    return `${sex === 'female' ? 'Female' : 'Male'} ${sizes.join(', ')}`;
  }
  return (fallbackSize || '').trim();
}

export function parseLegacySize(value: string): { sex: ProductSex; sizeStocks: ProductSizeStock[]; size: string } {
  const raw = (value || '').trim();
  if (!raw) return { sex: '', sizeStocks: [], size: '' };

  const female = raw.match(/^Female\s+(.+)$/i);
  if (female) {
    const nums = female[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const valid = nums.filter((n) => (FEMALE_SIZES as readonly string[]).includes(String(Number(n))));
    if (valid.length > 0 && valid.length === nums.length) {
      return {
        sex: 'female',
        sizeStocks: Array.from(new Set(valid.map((n) => String(Number(n))))).map((size) => ({ size, quantity: 0 })),
        size: formatSizeLabel('female', Array.from(new Set(valid.map((n) => String(Number(n))))).map((size) => ({ size, quantity: 0 })), ''),
      };
    }
  }

  const male = raw.match(/^Male\s+(.+)$/i);
  if (male) {
    const nums = male[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const valid = nums.filter((n) => (MALE_SIZES as readonly string[]).includes(String(Number(n))));
    if (valid.length > 0 && valid.length === nums.length) {
      return {
        sex: 'male',
        sizeStocks: Array.from(new Set(valid.map((n) => String(Number(n))))).map((size) => ({ size, quantity: 0 })),
        size: formatSizeLabel('male', Array.from(new Set(valid.map((n) => String(Number(n))))).map((size) => ({ size, quantity: 0 })), ''),
      };
    }
  }

  return { sex: '', sizeStocks: [], size: raw };
}

function SizeQuantitySection({
  control,
  setValue,
  errors,
}: {
  control: Control<ProductFormData>;
  setValue: UseFormSetValue<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
}) {
  const sex = useWatch({ control, name: 'sex' }) || '';
  const sizeStocks = useWatch({ control, name: 'sizeStocks' }) || [];
  const customSize = useWatch({ control, name: 'size' }) || '';
  const activeTab: SizeTab = sex === 'female' ? 'female' : sex === 'male' ? 'male' : 'custom';

  const syncDerivedFields = (nextSex: ProductSex, nextSizeStocks: ProductSizeStock[], nextCustomSize = '') => {
    setValue('sex', nextSex, { shouldDirty: true, shouldValidate: true });
    setValue('sizeStocks', nextSizeStocks, { shouldDirty: true, shouldValidate: true });

    if (nextSex === 'female' || nextSex === 'male') {
      const normalized = normalizeSizeStocksForSex(nextSex, nextSizeStocks);
      setValue('size', formatSizeLabel(nextSex, normalized, ''), { shouldDirty: true, shouldValidate: true });
      setValue('stock', String(sizeStocksTotal(normalized)), { shouldDirty: true, shouldValidate: true });
      return;
    }

    setValue('size', nextCustomSize, { shouldDirty: true, shouldValidate: true });
  };

  const handleTabChange = (tab: SizeTab) => {
    if (tab === 'custom') {
      syncDerivedFields('', [], typeof customSize === 'string' ? customSize : '');
      return;
    }

    const nextStocks = normalizeSizeStocksForSex(tab, sizeStocks);
    syncDerivedFields(tab, nextStocks, '');
  };

  const toggleSize = (size: string) => {
    if (sex !== 'female' && sex !== 'male') return;
    const current = normalizeSizeStocksForSex(sex, sizeStocks);
    const exists = current.find((entry) => entry.size === size);
    const next = exists
      ? current.filter((entry) => entry.size !== size)
      : [...current, { size, quantity: 0 }].sort((a, b) => Number(a.size) - Number(b.size));
    syncDerivedFields(sex, next, '');
  };

  const updateSizeQuantity = (size: string, quantityValue: string) => {
    if (sex !== 'female' && sex !== 'male') return;
    const quantity = quantityValue === '' ? 0 : Math.max(0, Math.floor(Number(quantityValue) || 0));
    const current = normalizeSizeStocksForSex(sex, sizeStocks);
    const next = current.map((entry) => (entry.size === size ? { ...entry, quantity } : entry));
    syncDerivedFields(sex, next, '');
  };

  const activeSizes = sex === 'female' ? FEMALE_SIZES : sex === 'male' ? MALE_SIZES : [];
  const normalized = normalizeSizeStocksForSex(sex as ProductSex, sizeStocks);
  const total = sizeStocksTotal(normalized);

  return (
    <div className="mb-4">
      <SectionBar title="Sizes & stock" className="mb-4" />
      <div className="flex gap-1 p-[3px] bg-[var(--surface-2)] rounded-lg border border-[var(--border-strong)] w-fit mb-3">
        {([
          { id: 'female', label: 'Female' },
          { id: 'male', label: 'Male' },
          { id: 'custom', label: 'Custom / Not listed' },
        ] as const).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => handleTabChange(tab.id)}
            className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
              activeTab === tab.id
                ? 'bg-[var(--primary)] text-white'
                : 'text-muted hover:text-[var(--text)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {(sex === 'female' || sex === 'male') && (
        <div className="space-y-2">
          <div className="text-[11px] text-subtle">Select sizes and enter quantity for each selected size.</div>
          <div className="space-y-2">
            {activeSizes.map((size) => {
              const entry = normalized.find((s) => s.size === size);
              const checked = Boolean(entry);
              return (
                <div key={size} className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${checked ? 'border-[var(--primary)] bg-[var(--primary)]/5' : 'border-[var(--border-strong)] bg-[var(--surface-2)]'}`}>
                  <button
                    type="button"
                    onClick={() => toggleSize(size)}
                    className="inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--text)] min-w-[90px]"
                    aria-pressed={checked}
                    aria-label={`${sex === 'female' ? 'Female' : 'Male'} size ${size}`}
                  >
                    <span className={`inline-flex items-center justify-center w-4 h-4 rounded-[4px] border text-[10px] leading-none ${
                      checked ? 'border-[var(--primary)] bg-[var(--primary)] text-white' : 'border-[var(--border-strong)] bg-transparent text-transparent'
                    }`}>
                      ✓
                    </span>
                    Size {size}
                  </button>

                  <div className="ml-auto flex items-center gap-2">
                    <span className="text-[11px] text-subtle">Qty</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      disabled={!checked}
                      value={checked ? String(entry?.quantity ?? 0) : ''}
                      onChange={(e) => updateSizeQuantity(size, e.target.value)}
                      className={`${inputCls} w-28 ${!checked ? 'opacity-50 cursor-not-allowed' : ''}`}
                      placeholder="0"
                      aria-label={`Quantity for size ${size}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 mt-2">
            <div>
              <div className="text-[12px] font-semibold text-[var(--text)]">Total quantity</div>
              <div className="text-[11px] text-subtle">Auto-calculated from selected size quantities.</div>
            </div>
            <div className="text-[18px] font-bold text-[var(--text)] tabular-nums">{total}</div>
          </div>
        </div>
      )}

      {activeTab === 'custom' && (
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Size (custom)</label>
            <Controller
              name="size"
              control={control}
              render={({ field }) => (
                <input
                  {...field}
                  type="text"
                  className={inputCls}
                  placeholder="Enter size (if not captured)"
                  onChange={(e) => {
                    field.onChange(e.target.value);
                    setValue('sex', '', { shouldDirty: true });
                    setValue('sizeStocks', [], { shouldDirty: true });
                  }}
                />
              )}
            />
            <span className="text-[11px] text-subtle mt-1 block">Use this when size is not in Female/Male ranges.</span>
          </div>

          <div>
            <label className={labelCls}>Stock *</label>
            <Controller
              name="stock"
              control={control}
              render={({ field }) => (
                <>
                  <input
                    {...field}
                    type="number"
                    min="0"
                    className={errors.stock ? inputErrorCls : inputCls}
                    placeholder="0"
                  />
                  {errors.stock && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.stock.message}</span>}
                </>
              )}
            />
          </div>
        </div>
      )}

      {/* Keep stock registered/validated for female/male modes (auto-calculated). */}
      {activeTab !== 'custom' && (
        <Controller
          name="stock"
          control={control}
          render={({ field }) => <input {...field} type="hidden" />}
        />
      )}
    </div>
  );
}

interface ProductFormProps {
  control: Control<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
  setValue: UseFormSetValue<ProductFormData>;
  imagePreview: string | null;
  setImagePreview: React.Dispatch<React.SetStateAction<string | null>>;
  isEdit?: boolean;
  /** Show the per-product tax toggle + tax reference (Add Product flow only). */
  showTax?: boolean;
  /**
   * Whether the signed-in user may view/edit cost, overhead and operating
   * costs. Roles without `products:cost` (e.g. Mid Admin) get these fields
   * hidden so products can still be created without exposing margins.
   */
  canViewCost?: boolean;
  /**
   * Barcode value owned by the parent modal: Add generates an EAN-13 on
   * open, Edit seeds the stored value. Pass `undefined` to hide the field.
   */
  barcode?: string;
  /** Called when the user types/scans a manufacturer barcode instead. */
  onBarcodeChange?: (barcode: string) => void;
  /** Called by the Regenerate button (Add form; Edit when replacing). */
  onRegenerateBarcode?: () => void;
  /** Submit-time barcode error from the parent (e.g. duplicate barcode). */
  barcodeError?: string | null;
  /** Informational note from the parent (e.g. auto-regenerated after a clash). */
  barcodeNotice?: string | null;
}

export function ProductForm({ control, errors, setValue, imagePreview, setImagePreview, isEdit = false, showTax = false, canViewCost = true, barcode, onBarcodeChange, onRegenerateBarcode, barcodeError, barcodeNotice }: ProductFormProps) {
  // Categories live in the database; the previous hardcoded name list meant the
  // submitted value could never be a valid categoryId.
  const { data: categories = [] } = useCategories();
  const { data: store } = useStore();
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Live tax preview for the Add form: the price stays exactly as typed; we
  // only show the tax amount and the tax-inclusive total for reference.
  const taxRate = store?.settings?.tax?.rate ?? 8.25;
  const taxIncluded = store?.settings?.tax?.includedInPrice ?? false;
  const sellingPriceValue = useWatch({ control, name: 'sellingPrice' });
  const taxableValue = useWatch({ control, name: 'taxable' });
  const priceNum = parseFloat(sellingPriceValue || '') || 0;
  // When prices are tax-inclusive the tax is the portion already inside the
  // price; otherwise it is charged on top of it.
  const taxAmount = taxIncluded
    ? priceNum * (taxRate / (100 + taxRate))
    : priceNum * (taxRate / 100);
  const taxInclusiveTotal = taxIncluded ? priceNum : priceNum + taxAmount;
  const showTaxReference = showTax && taxableValue !== false && priceNum > 0;

  const handleDrag = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleFile = (file: File) => {
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => setImagePreview(e.target?.result as string);
      reader.readAsDataURL(file);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>, onChange: (file: File | null) => void) => {
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
      onChange(e.target.files[0]);
    }
  };

  const removeImage = (onChange: (file: File | null) => void) => {
    onChange(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <>
      <SectionBar title="Product details" className="mb-4" />
      <div className="mb-4">
        <label className={labelCls}>Product Image</label>
        <Controller
          name="image"
          control={control}
          render={({ field }) =>
            imagePreview ? (
              <div className="relative w-full h-40 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg overflow-hidden">
                <img src={imagePreview} alt="Preview" className="w-full h-full object-cover" />
                <button
                  type="button"
                  onClick={() => removeImage(field.onChange)}
                  className="absolute top-2 right-2 w-7 h-7 flex items-center justify-center rounded-lg bg-[var(--overlay)] text-white hover:bg-[var(--overlay)] transition-all"
                >
                  <IconX size={14} />
                </button>
                {isEdit && (
                  <div className="absolute bottom-2 left-2 text-[10px] text-muted bg-[var(--overlay)] px-2 py-1 rounded">
                    New image selected
                  </div>
                )}
              </div>
            ) : (
              <div
                className={`relative w-full h-40 border-2 border-dashed rounded-lg transition-all cursor-pointer ${dragActive ? 'border-[var(--primary)] bg-[var(--primary)]/5' : 'border-[var(--border-strong)] hover:border-[var(--border-strong)]'}`}
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleFileInput(e, field.onChange)}
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <IconUpload size={24} className="text-subtle mb-2" />
                  <span className="text-[13px] text-muted">Drag & drop or click to upload</span>
                  <span className="text-[11px] text-subtle mt-1">PNG, JPG, GIF up to 5MB</span>
                </div>
              </div>
            )
          }
        />
      </div>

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

      <div className="mb-4">
        <div>
          <label className={labelCls}>Product Name</label>
          <Controller
            name="name"
            control={control}
            render={({ field }) => (
              <input
                {...field}
                type="text"
                className={inputCls}
                placeholder="Enter product name (optional)"
              />
            )}
          />
        </div>
      </div>

      <div className="mb-4">
        <div>
          <label className={labelCls}>Category</label>
          <Controller
            name="category"
            control={control}
            render={({ field }) => (
              <select {...field} className={selectCls}>
                <option value="">Uncategorised</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          />
        </div>
      </div>

      {barcode !== undefined && (
        <div className="mb-4">
          <label className={labelCls}>Barcode *</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={barcode}
              onChange={(e) => onBarcodeChange?.(e.target.value)}
              readOnly={!onBarcodeChange}
              autoComplete="off"
              spellCheck={false}
              className={`${barcodeError || (barcode.trim() && barcodeFormatError(barcode)) ? inputErrorCls : inputCls} font-mono tracking-wider`}
              placeholder="Scan or type the manufacturer barcode"
              aria-label="Barcode"
            />
            {onRegenerateBarcode && (
              <button
                type="button"
                onClick={onRegenerateBarcode}
                className="h-9 px-3 shrink-0 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
              >
                Regenerate
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 bg-white border border-[var(--border-strong)] rounded-lg p-2 mt-2 min-h-[64px]">
            {barcode.trim() && !barcodeFormatError(barcode) ? (
              <Barcode value={barcode.trim()} height={40} width={1.5} displayValue />
            ) : (
              <span className="text-[11px] text-subtle px-1">Enter a valid barcode to preview it</span>
            )}
            <span className="text-[10px] text-subtle">
              {isEdit
                ? 'Changing this replaces the stored barcode — labels printed with the old code will no longer scan to this product.'
                : 'Auto-generated scannable EAN-13. Or scan/type the manufacturer barcode instead.'}
            </span>
          </div>
          {(barcodeError || (barcode.trim() && barcodeFormatError(barcode))) && (
            <span className="text-[11px] text-[var(--danger)] mt-1 block">
              {barcodeError || barcodeFormatError(barcode)}
            </span>
          )}
          {barcodeNotice && (
            <span className="text-[11px] text-[var(--success)] mt-1 block">{barcodeNotice}</span>
          )}
        </div>
      )}

      <div className="mb-4">
        <label className={labelCls}>Description / Material</label>
        <Controller
          name="description"
          control={control}
          render={({ field }) => (
            <textarea
              {...field}
              rows={2}
              className="w-full px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all resize-none"
              placeholder="Material, notes or description (optional)"
            />
          )}
        />
      </div>

      <div className="mb-4">
        <label className={labelCls}>Colour</label>
        <Controller
          name="colour"
          control={control}
          render={({ field }) => (
            <input {...field} type="text" className={inputCls} placeholder="e.g. Black, Red (optional)" />
          )}
        />
      </div>

      <SizeQuantitySection control={control} setValue={setValue} errors={errors} />

      <SectionBar title="Pricing & tax" className="mb-4" />
      <div className={canViewCost ? "grid grid-cols-2 gap-3 mb-4" : "mb-4"}>
        <div>
          <label className={labelCls}>Selling Price *</label>
          <Controller
            name="sellingPrice"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  step="0.01"
                  min="0"
                  className={errors.sellingPrice ? inputErrorCls : inputCls}
                  placeholder="0.00"
                />
                {errors.sellingPrice && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.sellingPrice.message}</span>}
                {showTaxReference && (
                  <span className="text-[10px] text-subtle mt-1 block leading-tight">
                    {taxIncluded
                      ? `Includes ${taxRate.toFixed(2)}% tax (₦${taxAmount.toFixed(2)})`
                      : `Tax ${taxRate.toFixed(2)}%: ₦${taxAmount.toFixed(2)} · Total: ₦${taxInclusiveTotal.toFixed(2)}`}
                  </span>
                )}
              </>
            )}
          />
        </div>
        {canViewCost && (
          <div>
            <label className={labelCls}>Cost *</label>
            <Controller
              name="cost"
              control={control}
              render={({ field }) => (
                <>
                  <input
                    {...field}
                    type="number"
                    step="0.01"
                    min="0"
                    className={errors.cost ? inputErrorCls : inputCls}
                    placeholder="0.00"
                  />
                  {errors.cost && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.cost.message}</span>}
                </>
              )}
            />
          </div>
        )}
      </div>

      {canViewCost && (
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div>
            <label className={labelCls}>Overhead Cost</label>
            <Controller
              name="overheadCost"
              control={control}
              render={({ field }) => (
                <>
                  <input
                    {...field}
                    type="number"
                    step="0.01"
                    min="0"
                    className={inputCls}
                    placeholder="0.00 (optional)"
                  />
                  {errors.overheadCost && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.overheadCost.message}</span>}
                </>
              )}
            />
          </div>
          <div>
            <label className={labelCls}>Operating Cost</label>
            <Controller
              name="operatingCost"
              control={control}
              render={({ field }) => (
                <>
                  <input
                    {...field}
                    type="number"
                    step="0.01"
                    min="0"
                    className={inputCls}
                    placeholder="0.00 (optional)"
                  />
                  {errors.operatingCost && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.operatingCost.message}</span>}
                </>
              )}
            />
          </div>
        </div>
      )}

      {showTax && (
        <div className="mb-4">
          <label className={labelCls}>Apply Tax ({taxRate.toFixed(2)}%)</label>
          <Controller
            name="taxable"
            control={control}
            render={({ field }) => (
              <div
                className="flex gap-1 p-[3px] bg-[var(--surface-2)] rounded-lg border border-[var(--border-strong)] w-fit"
                role="radiogroup"
                aria-label="Apply tax"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={field.value !== false}
                  onClick={() => field.onChange(true)}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
                    field.value !== false
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-muted hover:text-[var(--text)]'
                  }`}
                >
                  Yes
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={field.value === false}
                  onClick={() => field.onChange(false)}
                  className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
                    field.value === false
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-muted hover:text-[var(--text)]'
                  }`}
                >
                  No
                </button>
              </div>
            )}
          />
          <span className="text-[11px] text-subtle mt-1 block">
            {taxIncluded
              ? `The selling price above already includes ${taxRate.toFixed(2)}% tax.`
              : `Tax is added on top of the selling price at checkout.`}
          </span>
        </div>
      )}

      <SectionBar title="Stock & status" className="mb-4" />
      <div className="grid grid-cols-2 gap-3 mb-4">
        <div>
          <label className={labelCls}>Opening Stock (Head Office) *</label>
          <Controller
            name="stock"
            control={control}
            render={({ field }) => (
              <>
                <input
                  {...field}
                  type="number"
                  min="0"
                  className={errors.stock ? inputErrorCls : inputCls}
                  placeholder="0"
                />
                {/* The backend books a new product's stock into the head
                    office; branches get theirs from a transfer. */}
                <span className="text-[11px] text-subtle mt-1 block">
                  Received at head office. Send stock to branches from Transfers.
                </span>
                {errors.stock && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.stock.message}</span>}
              </>
            )}
          />
        </div>
        <div>
          <label className={labelCls}>Status</label>
          <Controller
            name="status"
            control={control}
            render={({ field }) => (
              <select {...field} className={selectCls}>
                {/* Low/out of stock is derived from stock vs threshold, not stored. */}
                <option value="active">Active</option>
                <option value="inactive">Inactive (hidden from POS)</option>
              </select>
            )}
          />
        </div>
      </div>

    </>
  );
}
