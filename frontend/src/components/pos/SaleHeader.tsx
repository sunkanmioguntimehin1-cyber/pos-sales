'use client';
import type { KeyboardEvent, RefObject } from 'react';
import { IconSearch, IconX, IconScan } from '@/components/ui/Icons';
import { LocationSwitcher } from './LocationSwitcher';

interface SaleHeaderProps {
  search: string;
  onSearchChange: (value: string) => void;
  onSearchKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  cartLocked: boolean;
}

/**
 * Catalogue toolbar: one field handles both typing and hardware barcode
 * scanners (they behave like a keyboard and finish with Enter), with the
 * selling location beside it.
 */
export function SaleHeader({
  search,
  onSearchChange,
  onSearchKeyDown,
  searchRef,
  cartLocked,
}: SaleHeaderProps) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <div className="relative min-w-0 flex-1">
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

      <div className="flex flex-shrink-0 items-center justify-end">
        <LocationSwitcher locked={cartLocked} />
      </div>
    </div>
  );
}
