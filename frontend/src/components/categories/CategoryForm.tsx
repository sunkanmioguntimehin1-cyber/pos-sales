'use client';
import { Control, Controller, useWatch } from 'react-hook-form';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';

export interface CategoryFormData {
  name: string;
  description: string;
  color: string;
  /** '' = top-level category; otherwise the parent category id. */
  parentId: string;
  requiresSize: boolean;
  /** Only meaningful when requiresSize; saved as 'none' otherwise. */
  sizeProfile: 'ring' | 'custom';
  /** Products may record main/side stones (inherited from parent if on there). */
  hasStones: boolean;
}

export const emptyCategoryFormData: CategoryFormData = {
  name: '',
  description: '',
  color: '',
  parentId: '',
  requiresSize: false,
  sizeProfile: 'ring',
  hasStones: false,
};

const inputCls = "input w-full";
const inputErrorCls = "input w-full border-[var(--danger)]";
const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

interface CategoryFormProps {
  control: Control<CategoryFormData>;
  errors: {
    name?: { message?: string };
    description?: { message?: string };
  };
  /** Top-level categories this one may sit under (two levels max). */
  parentOptions: { id: string; name: string; requiresSize?: boolean; sizeProfile?: string; hasStones?: boolean }[];
  /** True when editing a category that already has subcategories. */
  parentLocked?: boolean;
}

export function CategoryForm({ control, errors, parentOptions, parentLocked = false }: CategoryFormProps) {
  const requiresSize = useWatch({ control, name: 'requiresSize' });
  const parentId = useWatch({ control, name: 'parentId' });
  const parent = parentOptions.find(p => p.id === parentId);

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
                placeholder="e.g. Jewellery, or Rings under Jewellery"
              />
              {errors.name && <span className="text-[11px] text-[var(--danger)] mt-1">{errors.name.message}</span>}
            </>
          )}
        />
      </div>

      <div>
        <label className={formLabelCls}>Parent Category</label>
        <Controller
          name="parentId"
          control={control}
          render={({ field }) => (
            <select {...field} disabled={parentLocked} className={`${selectCls} ${parentLocked ? 'opacity-50 cursor-not-allowed' : ''}`}>
              <option value="">None — this is a top-level category</option>
              {parentOptions.map(p => (
                <option key={p.id} value={p.id}>Under {p.name}</option>
              ))}
            </select>
          )}
        />
        <span className="text-[11px] text-subtle mt-1 block">
          {parentLocked
            ? 'This category has subcategories, so it must stay top-level. Move or delete its subcategories first.'
            : parentId
              ? 'This will be a subcategory — products can be added under it. Categories go two levels deep at most.'
              : 'No parent = a top-level (parent) category. Parent categories only group subcategories — products cannot be added directly under one, so add a subcategory under it afterwards. Pick a parent here to make this a subcategory instead (e.g. Rings under Jewellery).'}
        </span>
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

      <div>
        <label className={formLabelCls}>Colour</label>
        <Controller
          name="color"
          control={control}
          render={({ field }) => (
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={field.value || '#64748b'}
                onChange={e => field.onChange(e.target.value)}
                className="w-10 h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] cursor-pointer p-1"
                aria-label="Category colour"
              />
              <span className="text-[12px] text-muted font-mono">{field.value || 'No colour set'}</span>
              {field.value && (
                <button
                  type="button"
                  onClick={() => field.onChange('')}
                  className="h-8 px-2.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
                >
                  Clear
                </button>
              )}
            </div>
          )}
        />
      </div>

      <SectionBar title="Sizes" />
      {parent?.requiresSize && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          <span className="font-semibold">{parent.name} already requires {parent.sizeProfile === 'ring' ? 'ring' : 'custom'} sizes.</span>{' '}
          Products in this subcategory inherit that rule even if the box below is off.
          Tick the box only to use a different size type for this subcategory.
        </div>
      )}
      <Controller
        name="requiresSize"
        control={control}
        render={({ field }) => (
          <label className="flex items-start gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-3 cursor-pointer">
            <input
              type="checkbox"
              checked={field.value}
              onChange={e => field.onChange(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[var(--primary)] cursor-pointer"
            />
            <span>
              <span className="block text-[13px] font-semibold text-[var(--text)]">Products in this category need a size</span>
              <span className="block text-[11px] text-subtle mt-0.5">
                Stock is counted per size (e.g. 3 × size 7) instead of one total. Leave off for products sold as single units.
              </span>
            </span>
          </label>
        )}
      />

      {requiresSize && (
        <div>
          <label className={formLabelCls}>Which sizes?</label>
          <Controller
            name="sizeProfile"
            control={control}
            render={({ field }) => (
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Size type">
                {([
                  { id: 'ring', title: 'Ring sizes (female/male)', hint: 'Female 5–10, male 7–15' },
                  { id: 'custom', title: 'Custom sizes (shoes, clothes…)', hint: 'You type each size, e.g. UK 9 or XL' },
                ] as const).map(option => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={field.value === option.id}
                    onClick={() => field.onChange(option.id)}
                    className={`text-left rounded-lg border px-3 py-2.5 transition-all ${
                      field.value === option.id
                        ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                        : 'border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--primary)]'
                    }`}
                  >
                    <span className="block text-[12px] font-semibold text-[var(--text)]">{option.title}</span>
                    <span className="block text-[11px] text-subtle mt-0.5">{option.hint}</span>
                  </button>
                ))}
              </div>
            )}
          />
        </div>
      )}

      <SectionBar title="Stones" />
      {parent?.hasStones && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          <span className="font-semibold">{parent.name} already has stones enabled.</span>{' '}
          Products in this subcategory inherit that rule even if the box below is off.
        </div>
      )}
      <Controller
        name="hasStones"
        control={control}
        render={({ field }) => (
          <label className="flex items-start gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-3 cursor-pointer">
            <input
              type="checkbox"
              checked={field.value}
              onChange={e => field.onChange(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[var(--primary)] cursor-pointer"
            />
            <span>
              <span className="block text-[13px] font-semibold text-[var(--text)]">Products in this category have stones</span>
              <span className="block text-[11px] text-subtle mt-0.5">
                Each product can record a main stone and/or side stones (diamond, cubic zirconia,
                moissanite or other, with carat/clarity details). For example, Jewellery › Rings
                enables ring sizes above and stones here. Stones stay optional per product — a
                plain band can have none. Leave off for products with no stones.
              </span>
            </span>
          </label>
        )}
      />
    </div>
  );
}
