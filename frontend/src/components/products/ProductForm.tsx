'use client';
import { useState, useRef, useEffect, DragEvent, ChangeEvent } from 'react';
import { Control, FieldErrors, Controller, useWatch } from 'react-hook-form';
import { IconX, IconUpload } from '@/components/ui/Icons';
import { Barcode } from '@/components/ui/Barcode';
import { barcodeFormatError } from '@/lib/utils/barcode';
import { useCategories, useStore } from '@/lib/hooks';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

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

const FEMALE_SIZES = [5, 6, 7, 8, 9, 10] as const;
const MALE_SIZES = [7, 8, 9, 10, 11, 12, 13, 14, 15] as const;

type SizeCategory = 'none' | 'female' | 'male' | 'custom';

function parseSize(value: string): { category: SizeCategory; presets: string[]; custom: string } {
  const raw = (value || '').trim();
  if (!raw) return { category: 'none', presets: [], custom: '' };

  const female = raw.match(/^Female\s+(.+)$/i);
  if (female) {
    const nums = female[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const valid = nums.filter((n) => FEMALE_SIZES.includes(Number(n) as (typeof FEMALE_SIZES)[number]));
    if (valid.length > 0 && valid.length === nums.length) {
      const unique = Array.from(new Set(valid.map((n) => String(Number(n)))));
      return { category: 'female', presets: unique, custom: '' };
    }
  }

  const male = raw.match(/^Male\s+(.+)$/i);
  if (male) {
    const nums = male[1].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const valid = nums.filter((n) => MALE_SIZES.includes(Number(n) as (typeof MALE_SIZES)[number]));
    if (valid.length > 0 && valid.length === nums.length) {
      const unique = Array.from(new Set(valid.map((n) => String(Number(n)))));
      return { category: 'male', presets: unique, custom: '' };
    }
  }

  return { category: 'custom', presets: [], custom: raw };
}

function formatPresetSize(category: 'female' | 'male', presets: string[]): string {
  if (presets.length === 0) return '';
  const label = category === 'female' ? 'Female' : 'Male';
  const ordered = Array.from(new Set(presets.map(Number)))
    .sort((a, b) => a - b)
    .map(String);
  return `${label} ${ordered.join(', ')}`;
}

function SizeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const parsed = parseSize(value);
  const [category, setCategory] = useState<SizeCategory>(parsed.category);
  const [femaleSizes, setFemaleSizes] = useState<string[]>(parsed.category === 'female' ? parsed.presets : []);
  const [maleSizes, setMaleSizes] = useState<string[]>(parsed.category === 'male' ? parsed.presets : []);
  const [customSize, setCustomSize] = useState(parsed.category === 'custom' ? parsed.custom : '');
  const lastEmittedRef = useRef(value);

  // Sync when the form value changes externally (e.g. Edit modal loads/resets).
  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    const next = parseSize(value);
    setCategory(next.category);
    if (next.category === 'female') setFemaleSizes(next.presets);
    if (next.category === 'male') setMaleSizes(next.presets);
    setCustomSize(next.category === 'custom' ? next.custom : '');
    if (next.category === 'none') {
      // Keep previous picks in local state; only the active value is cleared.
    }
  }, [value]);

  const emit = (v: string) => {
    lastEmittedRef.current = v;
    onChange(v);
  };

  const toggleSize = (kind: 'female' | 'male', size: string) => {
    if (kind === 'female') {
      const next = femaleSizes.includes(size)
        ? femaleSizes.filter((s) => s !== size)
        : [...femaleSizes, size];
      setFemaleSizes(next);
      emit(formatPresetSize('female', next));
      return;
    }

    const next = maleSizes.includes(size)
      ? maleSizes.filter((s) => s !== size)
      : [...maleSizes, size];
    setMaleSizes(next);
    emit(formatPresetSize('male', next));
  };

  const handleCategoryChange = (next: SizeCategory) => {
    setCategory(next);
    if (next === 'none') {
      setCustomSize('');
      emit('');
    } else if (next === 'female') {
      emit(formatPresetSize('female', femaleSizes));
    } else if (next === 'male') {
      emit(formatPresetSize('male', maleSizes));
    } else {
      // Switch to custom: keep any existing custom text, but don't force the
      // category back to "none" when the value is empty.
      emit(customSize);
    }
  };

  const renderSizeOptions = (kind: 'female' | 'male', options: readonly number[], selected: string[]) => (
    <div>
      <div className="flex flex-wrap gap-2">
        {options.map((n) => {
          const size = String(n);
          const checked = selected.includes(size);
          return (
            <button
              key={size}
              type="button"
              onClick={() => toggleSize(kind, size)}
              className={`min-w-[46px] h-9 px-2.5 rounded-lg border text-[12px] font-semibold transition-all inline-flex items-center gap-1.5 ${
                checked
                  ? 'bg-[var(--primary)] border-[var(--primary)] text-white'
                  : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:border-[var(--primary)]'
              }`}
              aria-pressed={checked}
              aria-label={`${kind === 'female' ? 'Female' : 'Male'} size ${size}`}
            >
              <span className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border text-[9px] leading-none ${
                checked ? 'border-white/70 bg-white/20 text-white' : 'border-[var(--border-strong)] bg-transparent text-transparent'
              }`}>
                ✓
              </span>
              {size}
            </button>
          );
        })}
      </div>
      <span className="text-[11px] text-subtle mt-1 block">
        {selected.length > 0 ? `Selected: ${selected.slice().sort((a, b) => Number(a) - Number(b)).join(', ')}` : 'Select one or more sizes.'}
      </span>
    </div>
  );

  return (
    <div className="space-y-2">
      <select
        className={selectCls}
        value={category}
        onChange={(e) => handleCategoryChange(e.target.value as SizeCategory)}
        aria-label="Size type"
      >
        <option value="none">No size</option>
        <option value="female">Female (5-10)</option>
        <option value="male">Male (7-15)</option>
        <option value="custom">Custom / Not listed</option>
      </select>

      {category === 'female' && renderSizeOptions('female', FEMALE_SIZES, femaleSizes)}
      {category === 'male' && renderSizeOptions('male', MALE_SIZES, maleSizes)}

      {category === 'custom' && (
        <input
          type="text"
          className={inputCls}
          value={customSize}
          onChange={(e) => {
            const v = e.target.value;
            setCustomSize(v);
            emit(v);
          }}
          placeholder="Enter size (if not listed)"
          aria-label="Custom size"
        />
      )}
    </div>
  );
}

interface ProductFormProps {
  control: Control<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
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

export function ProductForm({ control, errors, imagePreview, setImagePreview, isEdit = false, showTax = false, canViewCost = true, barcode, onBarcodeChange, onRegenerateBarcode, barcodeError, barcodeNotice }: ProductFormProps) {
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

      <div className="grid grid-cols-2 gap-3 mb-4">
        <div>
          <label className={labelCls}>Size</label>
          <Controller
            name="size"
            control={control}
            render={({ field }) => (
              <SizeInput value={field.value ?? ''} onChange={field.onChange} />
            )}
          />
          <span className="text-[11px] text-subtle mt-1 block">Choose female/male range, or use custom if not listed.</span>
        </div>
        <div>
          <label className={labelCls}>Colour</label>
          <Controller
            name="colour"
            control={control}
            render={({ field }) => (
              <input {...field} type="text" className={inputCls} placeholder="e.g. Black, Red (optional)" />
            )}
          />
        </div>
      </div>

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
