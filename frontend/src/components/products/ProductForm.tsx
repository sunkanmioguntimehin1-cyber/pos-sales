'use client';
import { useState, useRef, DragEvent, ChangeEvent } from 'react';
import { Control, FieldErrors, Controller, UseFormSetValue, UseFormClearErrors, useWatch } from 'react-hook-form';
import { IconX, IconUpload } from '@/components/ui/Icons';
import { Barcode } from '@/components/ui/Barcode';
import { barcodeFormatError } from '@/lib/utils/barcode';
import {
  processProductImage, formatBytes, dataUrlBytes,
  PRODUCT_IMAGE_ACCEPT, PRODUCT_IMAGE_SERVER_MAX_BYTES,
} from '@/lib/utils/productImage';
import { useCategories, useStore } from '@/lib/hooks';
import {
  topLevelCategories, childCategories, effectiveSizeRequirement, effectiveStoneRequirement,
  STONE_TYPE_OPTIONS, emptyProductStones,
  type Category, type SizeProfile, type ProductStones, type StoneType,
} from '@/lib/api/products';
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
  /** Main/side stones; only shown/saved for stone categories. */
  stones: ProductStones;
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
  stones: emptyProductStones(),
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
  const labels = cleanSizeStocks(sizeStocks).map((entry) => entry.size);
  if (labels.length > 0) return labels.join(', ');
  return (fallbackSize || '').trim();
}

/** Trimmed, de-duplicated (case-insensitive) size rows with whole quantities. */
export function cleanSizeStocks(sizeStocks: ProductSizeStock[] | undefined): ProductSizeStock[] {
  const seen = new Set<string>();
  const rows: ProductSizeStock[] = [];
  for (const entry of sizeStocks || []) {
    const size = String(entry?.size ?? '').trim();
    if (!size || seen.has(size.toLowerCase())) continue;
    seen.add(size.toLowerCase());
    rows.push({ size, quantity: Math.max(0, Math.floor(Number(entry.quantity) || 0)) });
  }
  return rows;
}

/** Legacy `size` string derived from the size rows ('' when not sized). */
export function deriveSizeLabel(sex: ProductSex, sizeStocks: ProductSizeStock[] | undefined): string {
  return formatSizeLabel(sex, sizeStocks, '');
}

/**
 * Size validation for the Add/Edit modals, driven by the chosen category:
 * a requires-size category must end up with at least one size row (ring
 * also needs female/male); custom labels must be present and unique.
 */
export function sizeSelectionError(
  requirement: { requiresSize: boolean; sizeProfile: SizeProfile } | undefined,
  data: Pick<ProductFormData, 'sex' | 'sizeStocks'>,
): string | null {
  if (!requirement?.requiresSize) return null;
  const rows = data.sizeStocks || [];
  if (requirement.sizeProfile === 'ring') {
    if (data.sex !== 'female' && data.sex !== 'male') return 'Choose Female or Male for this ring category.';
    if (normalizeSizeStocksForSex(data.sex, rows).length === 0) return 'Select at least one ring size.';
    return null;
  }
  const labels = rows.map(r => String(r.size ?? '').trim()).filter(Boolean);
  if (labels.length === 0) return 'Add at least one size (e.g. UK 9 or XL) with its quantity.';
  if (rows.some(r => !String(r.size ?? '').trim())) return 'Every size row needs a size label — fill it in or remove the row.';
  if (new Set(labels.map(l => l.toLowerCase())).size !== labels.length) return 'Each size can only appear once — merge the duplicate rows.';
  return null;
}

/** Payload shape: disabled slots stored clean, details trimmed. */
export function cleanStones(stones: ProductStones | undefined): ProductStones {
  const cleaned = emptyProductStones();
  for (const key of ['mainStone', 'sideStone'] as const) {
    const slot = stones?.[key];
    if (slot?.enabled) {
      cleaned[key] = { enabled: true, type: slot.type, details: (slot.details ?? '').trim() };
    }
  }
  return cleaned;
}

/**
 * Stone validation for the Add/Edit modals: in a stone category each
 * slot is optional, but a slot that is on must have its type chosen.
 */
export function stoneSelectionError(
  hasStones: boolean,
  data: Pick<ProductFormData, 'stones'>,
): string | null {
  if (!hasStones) return null;
  for (const [key, label] of [['mainStone', 'main stone'], ['sideStone', 'side stone']] as const) {
    const slot = data.stones?.[key];
    if (slot?.enabled && !STONE_TYPE_OPTIONS.some(o => o.id === slot.type)) {
      return `Choose the ${label} type (Diamond, Cubic Zirconia, Moissanite or Other), or turn the ${label} off.`;
    }
  }
  return null;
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
  clearErrors,
  errors,
  category,
  sized,
  profile,
  inherited,
  legacy,
  isEdit,
  wasSized,
  headOfficeStock,
}: {
  control: Control<ProductFormData>;
  setValue: UseFormSetValue<ProductFormData>;
  clearErrors?: UseFormClearErrors<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
  category: Category | undefined;
  /** Effective sized mode: category rule (incl. inheritance) or legacy. */
  sized: boolean;
  profile: 'ring' | 'custom' | null;
  inherited: boolean;
  /** Sized product kept per-size in its unchanged non-size category. */
  legacy: boolean;
  isEdit: boolean;
  /** The stored product already has size stock (edit only). */
  wasSized: boolean;
  /** Current head-office unsized quantity (edit conversion check). */
  headOfficeStock?: number;
}) {
  const sex = useWatch({ control, name: 'sex' }) || '';
  const sizeStocks = useWatch({ control, name: 'sizeStocks' }) || [];

  // A category that does not use sizes hides sex/size entirely; the plain
  // stock field in "Stock & status" below is the only quantity. Warn when
  // this edit would strip sizes off a sized product — the server rejects
  // that, and the modal surfaces its error with the form still open.
  if (!sized) {
    if (isEdit && wasSized) {
      return (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          <span className="font-semibold">This product currently has stock counted by size.</span>{' '}
          {category
            ? <>“{category.name}” does not use sizes, so saving would remove its sizes — the server will reject this. Move the size stock first, or pick a category that needs a size.</>
            : <>With no category, saving would remove its sizes — the server will reject this. Pick a category that needs a size, or move the size stock first.</>}
        </div>
      );
    }
    return null;
  }

  const isRing = profile === 'ring';
  const qtyHeading = isEdit ? 'Head-office quantity per size' : 'Opening quantity at head office, per size';
  const qtyHint = isEdit
    ? 'These are the head-office quantities. Changing them adjusts head-office stock (the change is logged); stock already sent to branches is untouched.'
    : 'Opening stock received at head office. Send sizes to branches from Transfers.';

  const syncRing = (nextSex: ProductSex, nextSizeStocks: ProductSizeStock[]) => {
    clearErrors?.('sizeStocks');
    const normalized = normalizeSizeStocksForSex(nextSex, nextSizeStocks);
    setValue('sex', nextSex, { shouldDirty: true, shouldValidate: true });
    setValue('sizeStocks', normalized, { shouldDirty: true, shouldValidate: true });
    setValue('size', formatSizeLabel(nextSex, normalized, ''), { shouldDirty: true });
    setValue('stock', String(sizeStocksTotal(normalized)), { shouldDirty: true });
  };

  const syncCustom = (rows: ProductSizeStock[]) => {
    clearErrors?.('sizeStocks');
    setValue('sex', '', { shouldDirty: true });
    setValue('sizeStocks', rows, { shouldDirty: true, shouldValidate: true });
    setValue('size', formatSizeLabel('', rows, ''), { shouldDirty: true });
    setValue('stock', String(sizeStocksTotal(cleanSizeStocks(rows))), { shouldDirty: true });
  };

  const toggleSize = (size: string) => {
    if (sex !== 'female' && sex !== 'male') return;
    const current = normalizeSizeStocksForSex(sex, sizeStocks);
    const exists = current.find((entry) => entry.size === size);
    const next = exists
      ? current.filter((entry) => entry.size !== size)
      : [...current, { size, quantity: 0 }].sort((a, b) => Number(a.size) - Number(b.size));
    syncRing(sex, next);
  };

  const updateSizeQuantity = (size: string, quantityValue: string) => {
    if (sex !== 'female' && sex !== 'male') return;
    const quantity = quantityValue === '' ? 0 : Math.max(0, Math.floor(Number(quantityValue) || 0));
    const current = normalizeSizeStocksForSex(sex, sizeStocks);
    syncRing(sex, current.map((entry) => (entry.size === size ? { ...entry, quantity } : entry)));
  };

  const activeSizes = sex === 'female' ? FEMALE_SIZES : sex === 'male' ? MALE_SIZES : [];
  const normalized = normalizeSizeStocksForSex(sex as ProductSex, sizeStocks);
  const total = isRing ? sizeStocksTotal(normalized) : sizeStocksTotal(cleanSizeStocks(sizeStocks));
  const sizeError = (errors as { sizeStocks?: { message?: string } }).sizeStocks?.message;

  return (
    <div className="mb-4">
      <SectionBar title="Sizes & stock" className="mb-4" />
      <div className="text-[12px] font-semibold text-[var(--text)]">{qtyHeading}</div>
      <div className="text-[11px] text-subtle mb-3">{qtyHint}</div>
      {inherited && category?.parentId && (
        <div className="text-[11px] text-subtle -mt-2 mb-3">Size rule inherited from the parent category.</div>
      )}
      {legacy && (
        <div className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          This product was already stocked per size before its category required sizes, so it stays per-size
          while the category is unchanged. Moving it to another non-size category is only allowed once its
          sized stock reaches zero everywhere.
        </div>
      )}
      {isEdit && !wasSized && (
        <div className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          Converting this product to per-size stock: the size quantities must add up to its current
          head-office quantity{headOfficeStock !== undefined ? <> (<span className="font-semibold">{headOfficeStock}</span>)</> : ''},
          and all of its stock must be at head office. Adjust or transfer stock first if not.
        </div>
      )}
      {isEdit && wasSized && (
        <div className="text-[11px] text-subtle -mt-1 mb-3">Removing a size is only allowed once that size holds no stock anywhere.</div>
      )}

      {isRing ? (
        <>
          <div className="flex gap-1 p-[3px] bg-[var(--surface-2)] rounded-lg border border-[var(--border-strong)] w-fit mb-3" role="radiogroup" aria-label="Ring sex">
            {([
              { id: 'female', label: 'Female (5–10)' },
              { id: 'male', label: 'Male (7–15)' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="radio"
                aria-checked={sex === tab.id}
                onClick={() => syncRing(tab.id, sizeStocks)}
                className={`px-3 py-1.5 rounded-md text-[11px] font-semibold transition-all ${
                  sex === tab.id ? 'bg-[var(--primary)] text-white' : 'text-muted hover:text-[var(--text)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {(sex === 'female' || sex === 'male') && (
            <div className="text-[11px] text-subtle mb-2">Switching Female/Male keeps quantities for sizes in both ranges.</div>
          )}
          {sex !== 'female' && sex !== 'male' ? (
            <div className="text-[12px] text-muted rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2.5">
              Choose Female or Male, then tick the ring sizes you stock and enter the quantity for each.
            </div>
          ) : (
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
                      <span className="text-[11px] text-subtle">{isEdit ? 'Head-office qty' : 'Opening qty'}</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        disabled={!checked}
                        value={checked ? String(entry?.quantity ?? 0) : ''}
                        onChange={(e) => updateSizeQuantity(size, e.target.value)}
                        className={`${inputCls} w-28 ${!checked ? 'opacity-50 cursor-not-allowed' : ''}`}
                        placeholder="0"
                        aria-label={`${isEdit ? 'Head-office' : 'Opening'} quantity for size ${size}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="space-y-2">
          {(sizeStocks.length > 0 ? sizeStocks : [{ size: '', quantity: 0 }]).map((row, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                type="text"
                value={row.size}
                onChange={(e) => {
                  const rows = (sizeStocks.length > 0 ? sizeStocks : [{ size: '', quantity: 0 }])
                    .map((r, i) => (i === index ? { ...r, size: e.target.value } : r));
                  syncCustom(rows);
                }}
                className={`${inputCls} flex-1`}
                placeholder="Size, e.g. UK 9, XL, 42"
                aria-label={`Size label ${index + 1}`}
              />
              <span className="text-[11px] text-subtle whitespace-nowrap">{isEdit ? 'Head-office qty' : 'Opening qty'}</span>
              <input
                type="number"
                min="0"
                step="1"
                value={String(row.quantity ?? 0)}
                onChange={(e) => {
                  const quantity = e.target.value === '' ? 0 : Math.max(0, Math.floor(Number(e.target.value) || 0));
                  const rows = (sizeStocks.length > 0 ? sizeStocks : [{ size: '', quantity: 0 }])
                    .map((r, i) => (i === index ? { ...r, quantity } : r));
                  syncCustom(rows);
                }}
                className={`${inputCls} w-24`}
                placeholder="0"
                aria-label={`Quantity for ${row.size || `size row ${index + 1}`}`}
              />
              <button
                type="button"
                onClick={() => syncCustom(sizeStocks.filter((_, i) => i !== index))}
                disabled={sizeStocks.length <= 1}
                className="w-8 h-9 shrink-0 flex items-center justify-center rounded-lg bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--danger)] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label={`Remove size ${row.size || index + 1}`}
                title="Remove this size"
              >
                <IconX size={13} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => syncCustom([...(sizeStocks.length > 0 ? sizeStocks : [{ size: '', quantity: 0 }]), { size: '', quantity: 0 }])}
            className="h-8 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
          >
            + Add another size
          </button>
        </div>
      )}

      {sizeError && <span className="text-[11px] text-[var(--danger)] mt-2 block">{sizeError}</span>}

      <div className="flex items-center justify-between rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 mt-3">
        <div>
          <div className="text-[12px] font-semibold text-[var(--text)]">
            {isEdit ? 'Head-office total (all sizes)' : 'Opening total (all sizes)'}
          </div>
          <div className="text-[11px] text-subtle">Auto-calculated from the size quantities above.</div>
        </div>
        <div className="text-[18px] font-bold text-[var(--text)] tabular-nums">{total}</div>
      </div>

      {/* Stock is derived from size quantities; keep it registered. */}
      <Controller name="stock" control={control} render={({ field }) => <input {...field} type="hidden" />} />
    </div>
  );
}

/**
 * Main/side stone pickers, shown only when the chosen subcategory
 * enables stones (own flag or inherited). Each slot toggles
 * independently; both off is a valid product (plain band).
 */
function StonesSection({
  control,
  setValue,
  clearErrors,
  errors,
  hasStones,
  inherited,
  categoryName,
}: {
  control: Control<ProductFormData>;
  setValue: UseFormSetValue<ProductFormData>;
  clearErrors?: UseFormClearErrors<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
  /** Effective stone rule for the chosen subcategory. */
  hasStones: boolean;
  inherited: boolean;
  categoryName?: string;
}) {
  const stones = useWatch({ control, name: 'stones' }) || emptyProductStones();
  const anyEnabled = stones.mainStone?.enabled || stones.sideStone?.enabled;

  if (!hasStones) {
    // Stored stones in a category that no longer enables them (legacy):
    // saving clears them, so say so instead of dropping them silently.
    if (anyEnabled) {
      return (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          <span className="font-semibold">This product has stones recorded.</span>{' '}
          {categoryName ? <>“{categoryName}” does not have stones enabled, so saving will clear its main/side stones.</> : <>Saving will clear its main/side stones.</>}{' '}
          Pick a category with stones enabled to keep them.
        </div>
      );
    }
    return null;
  }

  const updateSlot = (key: 'mainStone' | 'sideStone', patch: Partial<ProductStones['mainStone']>) => {
    clearErrors?.('stones');
    setValue('stones', {
      ...stones,
      [key]: { ...emptyProductStones()[key], ...stones[key], ...patch },
    }, { shouldDirty: true, shouldValidate: true });
  };

  const stoneError = (errors as { stones?: { message?: string } }).stones?.message;

  return (
    <div className="mb-4">
      <SectionBar title="Stones" className="mb-4" />
      <div className="text-[11px] text-subtle mb-3">
        Turn on the stones this product has — main, side, both, or neither (plain band).
        {inherited ? ' Stone rule inherited from the parent category.' : ''}
      </div>
      <div className="space-y-2">
        {([
          { key: 'mainStone', label: 'Main stone', hint: 'The centre stone', detailsPlaceholder: 'Details, e.g. 0.50ct, VS1, D colour (optional)' },
          { key: 'sideStone', label: 'Side stone', hint: 'Shoulder / pavé stones', detailsPlaceholder: 'Details, e.g. 12 × 0.02ct pavé (optional)' },
        ] as const).map(({ key, label, hint, detailsPlaceholder }) => {
          const slot = stones[key] || { enabled: false, type: '' as const, details: '' };
          return (
            <div key={key} className={`rounded-lg border px-3 py-3 ${slot.enabled ? 'border-[var(--primary)] bg-[var(--primary)]/5' : 'border-[var(--border-strong)] bg-[var(--surface-2)]'}`}>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={slot.enabled}
                  onChange={e => updateSlot(key, { enabled: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-[var(--primary)] cursor-pointer"
                />
                <span>
                  <span className="block text-[13px] font-semibold text-[var(--text)]">{label}</span>
                  <span className="block text-[11px] text-subtle mt-0.5">{hint}</span>
                </span>
              </label>
              {slot.enabled && (
                <div className="grid grid-cols-2 gap-3 mt-3">
                  <div>
                    <label className={labelCls}>{label} type *</label>
                    <select
                      value={slot.type}
                      onChange={e => updateSlot(key, { type: e.target.value as StoneType | '' })}
                      className={selectCls}
                      aria-label={`${label} type`}
                    >
                      <option value="" disabled>Select stone type…</option>
                      {STONE_TYPE_OPTIONS.map(option => (
                        <option key={option.id} value={option.id}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>Details</label>
                    <input
                      type="text"
                      value={slot.details}
                      onChange={e => updateSlot(key, { details: e.target.value })}
                      className={inputCls}
                      placeholder={slot.type === 'other' ? 'Name the stone, e.g. Sapphire, 1.2ct' : detailsPlaceholder}
                      aria-label={`${label} details`}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {stoneError && <span className="text-[11px] text-[var(--danger)] mt-2 block">{stoneError}</span>}
    </div>
  );
}

interface ProductFormProps {
  control: Control<ProductFormData>;
  errors: FieldErrors<ProductFormData>;
  setValue: UseFormSetValue<ProductFormData>;
  clearErrors?: UseFormClearErrors<ProductFormData>;
  imagePreview: string | null;
  setImagePreview: React.Dispatch<React.SetStateAction<string | null>>;
  /**
   * Receives the optimised thumbnail data URL generated alongside a newly
   * picked photo (null when the photo is removed). The parent submits it
   * as `imageThumb`; lists/POS ship it instead of the full image.
   */
  setImageThumbPreview: React.Dispatch<React.SetStateAction<string | null>>;
  /** Reports photo-optimisation progress so the parent can block submit. */
  onImageProcessingChange?: (processing: boolean) => void;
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
  /** Edit only: the stored product already has size stock. */
  wasSized?: boolean;
  /** Edit only: company-wide stock total before this edit, for reference. */
  totalStock?: number;
  /** Edit only: the product's stored category id (legacy sized handling). */
  originalCategoryId?: string;
  /** Edit only: current head-office unsized quantity, for conversion. */
  headOfficeStock?: number;
  /**
   * 'select' (Edit): pick a subcategory here — parents are group
   * headings only, never selectable. 'fixed' (Add): the category was
   * already chosen parent › subcategory in step 1 of the Add flow, so
   * it is shown read-only; there is exactly one source of truth.
   */
  categoryMode?: 'select' | 'fixed';
}

export function ProductForm({ control, errors, setValue, clearErrors, imagePreview, setImagePreview, setImageThumbPreview, onImageProcessingChange, isEdit = false, showTax = false, canViewCost = true, barcode, onBarcodeChange, onRegenerateBarcode, barcodeError, barcodeNotice, wasSized = false, totalStock, originalCategoryId, headOfficeStock, categoryMode = 'select' }: ProductFormProps) {
  // Categories live in the database; the previous hardcoded name list meant the
  // submitted value could never be a valid categoryId.
  const { data: categories = [] } = useCategories();
  const { data: store } = useStore();
  const [dragActive, setDragActive] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  /** Visible note when a category change reshaped the size/stock fields. */
  const [categoryNotice, setCategoryNotice] = useState<string | null>(null);
  /** Photo optimisation state: progress, result size note, rejection reason. */
  const [imageProcessing, setImageProcessingState] = useState(false);
  const setImageProcessing = (processing: boolean) => {
    setImageProcessingState(processing);
    onImageProcessingChange?.(processing);
  };
  const [imageInfo, setImageInfo] = useState<string | null>(null);
  /** Guards against a slow optimisation landing after a newer pick/remove. */
  const imagePickToken = useRef(0);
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

  const categoryId = useWatch({ control, name: 'category' }) || '';
  const sexValue = useWatch({ control, name: 'sex' }) || '';
  const sizeStocksValue = useWatch({ control, name: 'sizeStocks' }) || [];
  const selectedCategory = categories.find(c => c.id === categoryId);
  const effective = effectiveSizeRequirement(categories, selectedCategory);
  const effectiveStones = effectiveStoneRequirement(categories, selectedCategory);
  const stonesValue = useWatch({ control, name: 'stones' }) || emptyProductStones();
  // A sized product in an unchanged non-size category (sized before
  // categories drove sizing) stays per-size; only moving category can
  // convert it back, guarded server-side by zero sized stock.
  const legacySized = isEdit && wasSized && !effective.requiresSize &&
    categoryId === (originalCategoryId ?? '');
  const isSizedCategory = effective.requiresSize || legacySized;
  const sizeProfile: 'ring' | 'custom' | null = effective.requiresSize
    ? (effective.sizeProfile === 'ring' ? 'ring' : 'custom')
    : legacySized ? (sexValue ? 'ring' : 'custom') : null;

  /**
   * Switching category re-shapes the size fields to the new category's rule,
   * preserving quantities where they still fit: ring<->custom keeps rows,
   * sized->non-sized folds the size total into the plain stock field.
   */
  const handleCategoryChange = (nextId: string) => {
    clearErrors?.('sizeStocks');
    clearErrors?.('stones');
    clearErrors?.('category');
    setCategoryNotice(null);
    const next = categories.find(c => c.id === nextId);
    const nextEffective = effectiveSizeRequirement(categories, next);
    const hadSizes = cleanSizeStocks(sizeStocksValue).length > 0;
    // Stones follow the new category too: moving to a category without
    // stones clears recorded stones, announced like size clearing.
    // (Back to a legacy sized product's original category keeps
    // everything; the Stones warning covers that state instead.)
    const backToLegacyOriginal = isEdit && wasSized &&
      nextId === (originalCategoryId ?? '') && !nextEffective.requiresSize;
    let stoneNotice: string | null = null;
    if (!backToLegacyOriginal && !effectiveStoneRequirement(categories, next).hasStones &&
      (stonesValue.mainStone?.enabled || stonesValue.sideStone?.enabled)) {
      setValue('stones', emptyProductStones(), { shouldDirty: true });
      stoneNotice = `“${next?.name ?? 'This subcategory'}” does not have stones enabled, so the main/side stones were cleared.`;
    }
    let noticeShown = false;
    const notice = (text: string) => {
      noticeShown = true;
      setCategoryNotice(stoneNotice ? `${text} ${stoneNotice}` : text);
    };
    const flushStoneNotice = () => {
      if (stoneNotice && !noticeShown) setCategoryNotice(stoneNotice);
    };
    if (!nextEffective.requiresSize) {
      // Back to the original category of a legacy sized product: keep sizes.
      if (isEdit && wasSized && nextId === (originalCategoryId ?? '')) return;
      const folded = sizeStocksTotal(cleanSizeStocks(sizeStocksValue));
      if (folded > 0) setValue('stock', String(folded), { shouldDirty: true });
      setValue('sex', '', { shouldDirty: true });
      setValue('sizeStocks', [], { shouldDirty: true });
      setValue('size', '', { shouldDirty: true });
      if (hadSizes) {
        notice(
          `“${next?.name ?? 'This subcategory'}” does not use sizes, so the size rows were cleared` +
          (folded > 0 ? ` and their total (${folded}) was put in the plain stock field — check it before saving.` : '. Enter the plain stock quantity below.'),
        );
      }
      flushStoneNotice();
      return;
    }
    if (nextEffective.sizeProfile === 'custom') {
      const wasRing = sexValue === 'female' || sexValue === 'male';
      setValue('sex', '', { shouldDirty: true });
      const rows = cleanSizeStocks(sizeStocksValue);
      setValue('sizeStocks', rows.length > 0 ? rows : [{ size: '', quantity: 0 }], { shouldDirty: true });
      setValue('size', formatSizeLabel('', rows, ''), { shouldDirty: true });
      if (wasRing && rows.length > 0) {
        notice('Switched from ring sizes to custom sizes: your size rows were kept as custom labels and Female/Male was cleared.');
      } else if (!hadSizes) {
        notice(`“${next?.name ?? 'This subcategory'}” needs sizes — add at least one size with its quantity below. The plain stock figure does not carry over.`);
      }
      flushStoneNotice();
      return;
    }
    // Ring: keep female/male if already chosen (rows normalise to its range);
    // otherwise leave sex blank so the user picks before sizes appear.
    if (sexValue === 'female' || sexValue === 'male') {
      const before = cleanSizeStocks(sizeStocksValue);
      const normalized = normalizeSizeStocksForSex(sexValue, sizeStocksValue);
      setValue('sizeStocks', normalized, { shouldDirty: true });
      setValue('size', formatSizeLabel(sexValue, normalized, ''), { shouldDirty: true });
      setValue('stock', String(sizeStocksTotal(normalized)), { shouldDirty: true });
      const dropped = before.filter(r => !normalized.some(n => n.size === r.size));
      if (dropped.length > 0) {
        notice(`Ring sizes only: ${dropped.map(r => `“${r.size}”`).join(', ')} ${dropped.length === 1 ? 'was' : 'were'} removed because ${dropped.length === 1 ? 'it is' : 'they are'} not a ${sexValue} ring size.`);
      }
    } else if (hadSizes) {
      const kept = cleanSizeStocks(sizeStocksValue)
        .filter(r => /^\d+$/.test(r.size) && Number(r.size) >= 5 && Number(r.size) <= 15);
      const dropped = cleanSizeStocks(sizeStocksValue).filter(r => !kept.includes(r));
      setValue('sizeStocks', kept, { shouldDirty: true });
      notice(
        'This subcategory uses ring sizes. Choose Female or Male below' +
        (kept.length > 0 ? ` — sizes ${kept.map(r => r.size).join(', ')} were kept (any outside the chosen range will be removed)` : '') +
        (dropped.length > 0 ? `; ${dropped.map(r => `“${r.size}”`).join(', ')} ${dropped.length === 1 ? 'is' : 'are'} not a ring size and ${dropped.length === 1 ? 'was' : 'were'} removed` : '') +
        '.',
      );
    } else {
      notice(`“${next?.name ?? 'This subcategory'}” needs ring sizes — choose Female or Male and tick sizes below. The plain stock figure does not carry over.`);
    }
      flushStoneNotice();
  };

  const handleDrag = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>, onFile: (file: File | null) => void) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file, onFile);
  };

  /**
   * Every picked photo is resized/compressed in the browser before it can
   * be saved (≤1200px main image + ≤320px thumbnail — see
   * lib/utils/productImage). The raw phone photo never leaves the device.
   * A rejected file (non-image, oversized, undecodable) shows why and
   * leaves any previous photo untouched.
   */
  const handleFile = async (file: File, onChange: (file: File | null) => void) => {
    const token = ++imagePickToken.current;
    setImageError(null);
    setImageProcessing(true);
    try {
      const processed = await processProductImage(file);
      if (imagePickToken.current !== token) return;
      setImagePreview(processed.dataUrl);
      setImageThumbPreview(processed.thumbDataUrl);
      onChange(file);
      setImageInfo(
        `Optimised for storage: ${formatBytes(processed.originalBytes)} → ` +
        `${formatBytes(processed.bytes)} (${processed.width}×${processed.height} ` +
        `${processed.format.toUpperCase()}), plus a ${formatBytes(processed.thumbBytes)} ` +
        'thumbnail for lists and the POS grid.',
      );
    } catch (error) {
      if (imagePickToken.current !== token) return;
      setImageError(error instanceof Error ? error.message : 'That image could not be used.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } finally {
      if (imagePickToken.current === token) setImageProcessing(false);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>, onChange: (file: File | null) => void) => {
    const file = e.target.files?.[0];
    if (file) void handleFile(file, onChange);
    // Allow picking the same file again after removing or a rejected attempt.
    e.target.value = '';
  };

  const removeImage = (onChange: (file: File | null) => void) => {
    imagePickToken.current += 1;
    setImageProcessing(false);
    setImageInfo(null);
    setImageError(null);
    onChange(null);
    setImagePreview(null);
    setImageThumbPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Size note for a photo that was already stored (Edit): the preview is
  // the thumbnail when one exists, or the legacy full image when it does
  // not — either way, say what is stored and flag a pre-compression photo
  // worth replacing. Unchanged photos are not re-sent on save, so a large
  // legacy image keeps working until it is replaced.
  const storedImageBytes = imageInfo ? null : dataUrlBytes(imagePreview);
  const storedImageNote = imageInfo
    ?? (imagePreview && /^https:\/\//i.test(imagePreview)
      ? 'Linked image hosted outside the shop database.'
      : storedImageBytes !== null && storedImageBytes > PRODUCT_IMAGE_SERVER_MAX_BYTES
        ? `Current stored photo is about ${formatBytes(storedImageBytes)} (uploaded before ` +
          'automatic resizing). It keeps working as-is; remove and re-upload it to shrink it.'
        : storedImageBytes !== null
          ? `Photo preview is about ${formatBytes(storedImageBytes)}` +
            (isEdit ? ' (thumbnail where one is stored; the full photo is kept as saved).' : '.')
          : null);

  return (
    <>
      <SectionBar title="Product details" className="mb-4" />
      <div className="mb-4">
        <label className={labelCls}>Product Image</label>
        <Controller
          name="image"
          control={control}
          render={({ field }) => (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              {imagePreview ? (
                <div className="relative aspect-[4/3] w-full max-w-[220px] shrink-0 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] p-1.5">
                  <img
                    src={imagePreview}
                    alt="Product preview"
                    className="h-full w-full rounded-lg object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => removeImage(field.onChange)}
                    className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--overlay)] text-white transition-all hover:bg-[var(--overlay)]"
                    aria-label="Remove product image"
                  >
                    <IconX size={14} />
                  </button>
                  {imageInfo && (
                    <div className="absolute bottom-3 left-3 rounded bg-[var(--overlay)] px-2 py-1 text-[10px] font-semibold text-white">
                      New image selected
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDragOver={handleDrag}
                  onDrop={(e) => handleDrop(e, field.onChange)}
                  disabled={imageProcessing}
                  className={`relative aspect-[4/3] w-full max-w-[220px] shrink-0 cursor-pointer rounded-xl border-2 border-dashed transition-all disabled:cursor-wait disabled:opacity-60 ${
                    dragActive
                      ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                      : 'border-[var(--border-strong)] hover:border-[var(--primary)]'
                  }`}
                >
                  <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-3 text-center">
                    <IconUpload size={22} className="text-subtle" />
                    <span className="text-[12px] font-semibold text-[var(--text)]">
                      {imageProcessing ? 'Optimising photo…' : 'Upload image'}
                    </span>
                    <span className="text-[11px] text-subtle">
                      {imageProcessing ? 'Resizing for the catalogue' : 'Click or drag & drop'}
                    </span>
                  </span>
                </button>
              )}

              <div className="min-w-0 flex-1">
                <p className="text-[12px] text-muted">
                  {imagePreview
                    ? 'Shown on the product, in the catalogue and at the register.'
                    : 'Choose a clear photo of the product. It will be shown in the catalogue and at the register.'}
                </p>
                <p className="mt-1 text-[11px] text-subtle">JPG, PNG or WebP up to 15MB · resized automatically</p>
                {imagePreview && (
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={imageProcessing}
                      className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--text)] transition-all hover:border-[var(--primary)] disabled:cursor-wait disabled:opacity-60"
                    >
                      Replace image
                    </button>
                    <button
                      type="button"
                      onClick={() => removeImage(field.onChange)}
                      className="h-8 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 text-[12px] font-semibold text-[var(--danger)] transition-all hover:bg-[var(--danger)] hover:text-white"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept={PRODUCT_IMAGE_ACCEPT}
                className="hidden"
                onChange={(e) => handleFileInput(e, field.onChange)}
              />
            </div>
          )}
        />
        {imageProcessing && (
          <span className="text-[11px] text-muted mt-2 block">Optimising photo…</span>
        )}
        {imageError && (
          <span className="text-[11px] text-[var(--danger)] mt-2 block">{imageError}</span>
        )}
        {!imageProcessing && storedImageNote && (
          <span className="text-[11px] text-subtle mt-2 block">{storedImageNote}</span>
        )}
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
          <label className={labelCls}>Category *</label>
          {categoryMode === 'fixed' ? (
            <>
              {/* Chosen parent › subcategory in step 1 of Add Product;
                  read-only here so the form shape cannot drift from it. */}
              <Controller
                name="category"
                control={control}
                render={({ field }) => <input {...field} type="hidden" />}
              />
              <div className="h-9 px-3 flex items-center bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] font-semibold">
                {selectedCategory
                  ? `${categories.find(c => c.id === selectedCategory.parentId)?.name ?? ''} › ${selectedCategory.name}`
                  : 'No subcategory selected'}
              </div>
              <span className="text-[11px] text-subtle mt-1 block">
                {effective.requiresSize
                  ? `Products in ${selectedCategory?.name} need a size${effective.inherited ? ' (rule inherited from its parent category)' : ''} — stock is counted per size below.`
                  : 'This subcategory does not use sizes — stock is one plain quantity below.'}
                {effectiveStones.hasStones
                  ? ` It has stones enabled${effectiveStones.inherited ? ' (inherited from its parent category)' : ''} — record main/side stones below.`
                  : ''}{' '}
                Use “Change category” above to pick a different subcategory.
              </span>
            </>
          ) : (
            <>
              <Controller
                name="category"
                control={control}
                render={({ field }) => (
                  <select
                    {...field}
                    className={errors.category ? inputErrorCls : selectCls}
                    aria-label="Subcategory (parent categories cannot hold products)"
                    onChange={(e) => { field.onChange(e.target.value); handleCategoryChange(e.target.value); }}
                  >
                    <option value="" disabled>Select a subcategory…</option>
                    {/* Legacy product sitting in a parent category: show
                        where it is, disabled, until a subcategory is picked. */}
                    {selectedCategory && !selectedCategory.parentId && (
                      <option value={selectedCategory.id} disabled>
                        {selectedCategory.name} (parent category — choose a subcategory)
                      </option>
                    )}
                    {topLevelCategories(categories).map(parent => {
                      const children = childCategories(categories, parent.id);
                      if (children.length === 0) {
                        return (
                          <optgroup key={parent.id} label={`${parent.name} — add a subcategory first`}>
                            <option value="" disabled>No subcategories under {parent.name} yet</option>
                          </optgroup>
                        );
                      }
                      return (
                        <optgroup key={parent.id} label={parent.name}>
                          {children.map(child => (
                            <option key={child.id} value={child.id}>
                              {parent.name} › {child.name}{effectiveSizeRequirement(categories, child).requiresSize ? ' — needs a size' : ''}{effectiveStoneRequirement(categories, child).hasStones ? ' — has stones' : ''}
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                  </select>
                )}
              />
              <span className="text-[11px] text-subtle mt-1 block">
                Products live in a subcategory — parent categories only group them and cannot be selected.
              </span>
              {selectedCategory && effective.requiresSize && (
                <span className="text-[11px] text-subtle mt-1 block">
                  Products in {selectedCategory.name} need a size{effective.inherited ? ' (rule inherited from its parent category)' : ''} — stock is counted per size below.
                </span>
              )}
              {selectedCategory && effectiveStones.hasStones && (
                <span className="text-[11px] text-subtle mt-1 block">
                  Products in {selectedCategory.name} can have stones{effectiveStones.inherited ? ' (rule inherited from its parent category)' : ''} — record main/side stones below.
                </span>
              )}
              {errors.category && <span className="text-[11px] text-[var(--danger)] mt-1 block">{errors.category.message}</span>}
              {categoryNotice && (
                <div className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
                  {categoryNotice}
                </div>
              )}
            </>
          )}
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

      <SizeQuantitySection
        control={control}
        setValue={setValue}
        clearErrors={clearErrors}
        errors={errors}
        category={selectedCategory}
        sized={isSizedCategory}
        profile={sizeProfile}
        inherited={effective.inherited}
        legacy={legacySized}
        isEdit={isEdit}
        wasSized={wasSized}
        headOfficeStock={headOfficeStock}
      />

      <StonesSection
        control={control}
        setValue={setValue}
        clearErrors={clearErrors}
        errors={errors}
        hasStones={effectiveStones.hasStones}
        inherited={effectiveStones.inherited}
        categoryName={selectedCategory?.name}
      />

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
        {isSizedCategory ? (
          <div>
            <label className={labelCls}>{isEdit ? 'Total Stock (all locations)' : 'Opening Stock'}</label>
            <div className="h-9 px-3 flex items-center bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] font-bold tabular-nums">
              {isEdit
                ? (totalStock ?? sizeStocksTotal(cleanSizeStocks(sizeStocksValue)))
                : sizeStocksTotal(cleanSizeStocks(sizeStocksValue))}
            </div>
            <span className="text-[11px] text-subtle mt-1 block">
              {isEdit
                ? 'Counted per size above (head-office quantities); branches hold the rest.'
                : 'Sum of the opening size quantities above, received at head office.'}
            </span>
          </div>
        ) : (
          <div>
            <label className={labelCls}>{isEdit ? 'Head-Office Quantity *' : 'Opening Stock (Head Office) *'}</label>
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
                  <span className="text-[11px] text-subtle mt-1 block">
                    {isEdit
                      ? 'Head-office quantity only — branch stock is untouched. Send stock to branches from Transfers.'
                      : 'Received at head office. Send stock to branches from Transfers.'}
                  </span>
                  {errors.stock && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.stock.message}</span>}
                </>
              )}
            />
          </div>
        )}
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
