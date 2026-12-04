/**
 * Pagination contract shared by the list endpoints (products, customers,
 * staff, orders). The backend accepts `?page=&limit=` (default limit 100)
 * and answers with the usual array key plus a `pagination` block. Existing
 * callers keep receiving a plain array; paged callers get the metadata too.
 */
export interface PaginationParams {
  page?: number;
  limit?: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export interface PagedResult<T> {
  items: T[];
  pagination: PaginationMeta;
}

/** Appends page/limit to a query under construction, when provided. */
export function appendPagination(searchParams: URLSearchParams, params?: PaginationParams): void {
  if (params?.page !== undefined) searchParams.set('page', String(params.page));
  if (params?.limit !== undefined) searchParams.set('limit', String(params.limit));
}

/**
 * Normalises a list response into items + metadata. Falls back to a
 * single-page meta derived from the array itself so screens still render
 * sensibly against a backend that has not shipped pagination yet.
 */
export function toPagedResult<T>(
  items: T[] | undefined,
  pagination: PaginationMeta | undefined,
  params?: PaginationParams,
): PagedResult<T> {
  const list = items ?? [];
  const limit = pagination?.limit ?? params?.limit ?? (list.length || 100);
  const total = pagination?.total ?? list.length;
  return {
    items: list,
    pagination: {
      page: pagination?.page ?? params?.page ?? 1,
      limit,
      total,
      pages: pagination?.pages ?? Math.max(1, Math.ceil(total / Math.max(1, limit))),
    },
  };
}
