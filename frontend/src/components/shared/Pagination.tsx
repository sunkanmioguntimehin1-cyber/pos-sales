'use client';
import type { PaginationMeta } from '@/lib/api/pagination';

interface PaginationProps {
  pagination: PaginationMeta;
  /** Number of rows actually rendered (after any client-side filtering). */
  showing: number;
  noun: string;
  onPageChange: (page: number) => void;
  isFetching?: boolean;
}

const btnCls =
  'h-7 min-w-[32px] px-2 flex items-center justify-center rounded-md text-xs font-semibold transition-all bg-[var(--input-bg)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] disabled:opacity-40 disabled:cursor-not-allowed';

/** Working prev/next pager driven by the API's pagination metadata. */
export function Pagination({ pagination, showing, noun, onPageChange, isFetching }: PaginationProps) {
  const { page, limit, total, pages } = pagination;
  const from = total === 0 ? 0 : (page - 1) * limit + 1;
  const to = Math.min(total, (page - 1) * limit + showing);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-2)]">
      <span className="text-xs text-subtle">
        {total === 0
          ? `No ${noun}`
          : `Showing ${from}–${to} of ${total} ${noun}`}
        {pages > 1 ? ` · Page ${page} of ${pages}` : ''}
        {isFetching ? ' · Loading…' : ''}
      </span>
      {pages > 1 && (
        <div className="flex gap-1">
          <button
            type="button"
            className={btnCls}
            disabled={page <= 1 || isFetching}
            onClick={() => onPageChange(page - 1)}
          >
            ← Prev
          </button>
          <span className="h-7 min-w-[32px] px-2 flex items-center justify-center rounded-md text-xs font-semibold bg-[var(--primary)] text-white">
            {page}
          </span>
          <button
            type="button"
            className={btnCls}
            disabled={page >= pages || isFetching}
            onClick={() => onPageChange(page + 1)}
          >
            Next →
          </button>
        </div>
      )}
    </div>
  );
}
