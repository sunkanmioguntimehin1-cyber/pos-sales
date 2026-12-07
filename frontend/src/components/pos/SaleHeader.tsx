'use client';
import type { KeyboardEvent, RefObject } from 'react';
import {
  IconSearch, IconX, IconScan, IconFilter, IconChevronDown,
} from '@/components/ui/Icons';
import { LocationSwitcher } from './LocationSwitcher';

export interface SaleCategoryOption {
  id: string;
  name: string;
}

interface SaleHeaderProps {
  search: string;
  onSearchChange: (value: string) => void;
  onSearchKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  cartLocked: boolean;
  categoryOptions: SaleCategoryOption[];
  activeCategory: string;
  onCategoryChange: (id: string) => void;
}

const fieldLabelCls =
  'text-[10px] font-bold uppercase tracking-widest text-subtle';

const categorySelectCls =
  'h-9 w-full appearance-none rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] pl-8 pr-8 text-[13px] font-semibold text-[var(--text)] outline-none transition-all focus:border-[var(--primary)] focus:shadow-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Catalogue toolbar: one field handles both typing and hardware barcode
 * scanners (they behave like a keyboard and finish with Enter). Below it,
 * the selling location (which shelf stock comes from) and the category
 * filter sit side by side, each with its label above the field.
 */
export function SaleHeader({
  search,
  onSearchChange,
  onSearchKeyDown,
  searchRef,
  cartLocked,
  categoryOptions,
  activeCategory,
  onCategoryChange,
}: SaleHeaderProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="relative w-full min-w-0">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle">
          <IconSearch size={17} />
        </span>
        <input
          ref={searchRef}
          className="h-12 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--card)] pl-10 pr-24 text-[14px] text-[var(--text)] outline-none transition-all placeholder:text-subtle focus:border-[var(--primary)] focus:shadow-[var(--ring)]"
          placeholder="Scan barcode or search products…"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={onSearchKeyDown}
          aria-label="Search products or scan a barcode"
          autoComplete="off"
          spellCheck={false}
        />
        {search ? (
          <button
            type="button"
            onClick={() => onSearchChange('')}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-subtle transition-colors hover:bg-[var(--input-bg)] hover:text-[var(--text)]"
          >
            <IconX size={14} />
          </button>
        ) : (
          <span className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 items-center gap-1.5 text-[11px] font-medium text-subtle sm:flex">
            <IconScan size={13} />
            Scan + Enter
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabelCls}>Selling from</span>
          <LocationSwitcher locked={cartLocked} />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="pos-category" className={fieldLabelCls}>
            Category
          </label>
          <div className="relative min-w-0 w-full">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle">
              <IconFilter size={14} />
            </span>
            <select
              id="pos-category"
              className={categorySelectCls}
              value={activeCategory}
              onChange={(event) => onCategoryChange(event.target.value)}
              aria-label="Filter products by category"
              disabled={categoryOptions.length <= 1}
              title="Filter products by category"
            >
              {categoryOptions.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-subtle">
              <IconChevronDown size={13} />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
