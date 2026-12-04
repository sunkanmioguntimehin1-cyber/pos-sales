/**
 * Shared `?page=&limit=` parsing for list endpoints.
 *
 * Defaults are page 1 / limit 100 so an unpaged caller gets a bounded first
 * page instead of the whole collection, and the response carries a
 * `pagination` block alongside the existing array key. Values must be plain
 * positive integers: `page=0`, `limit=0`, `limit=1001`, `page=2.5` and
 * `page=abc` are client errors (400), not silently clamped — a caller asking
 * for page 0 has a bug that clamping would hide.
 */
export function parsePagination(query) {
  const { page: rawPage, limit: rawLimit } = query ?? {};

  let page = 1;
  let limit = 100;

  if (rawPage !== undefined) {
    if (!/^\d+$/.test(String(rawPage)) || Number(rawPage) < 1) {
      return { error: 'page must be a positive integer' };
    }
    page = Number(rawPage);
  }

  if (rawLimit !== undefined) {
    if (!/^\d+$/.test(String(rawLimit)) || Number(rawLimit) < 1 || Number(rawLimit) > 1000) {
      return { error: 'limit must be an integer between 1 and 1000' };
    }
    limit = Number(rawLimit);
  }

  return { page, limit, skip: (page - 1) * limit };
}

/** The `pagination` block list responses carry next to their array key. */
export function paginationMeta({ page, limit }, total) {
  return {
    page,
    limit,
    total,
    // 0 when there is nothing to page through, rather than a phantom page 1.
    pages: Math.ceil(total / limit),
  };
}
