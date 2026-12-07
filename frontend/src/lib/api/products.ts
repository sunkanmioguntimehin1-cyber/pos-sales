import api from './axios';
import { appendPagination, toPagedResult, type PaginationMeta, type PaginationParams, type PagedResult } from './pagination';

export type SizeProfile = 'none' | 'ring' | 'custom';

/** Stone types a main/side stone can be; '' = slot off / not chosen yet. */
export type StoneType = 'diamond' | 'cubic-zirconia' | 'moissanite' | 'other';

export interface ProductStone {
  enabled: boolean;
  /** Valid StoneType when enabled; '' when disabled. */
  type: StoneType | '';
  /** Free text: carat / clarity / colour / count; names an 'other' stone. */
  details: string;
}

/** Main/side stones, recorded only in categories with hasStones on. */
export interface ProductStones {
  mainStone: ProductStone;
  sideStone: ProductStone;
}

export const STONE_TYPE_OPTIONS: { id: StoneType; label: string }[] = [
  { id: 'diamond', label: 'Diamond' },
  { id: 'cubic-zirconia', label: 'Cubic Zirconia' },
  { id: 'moissanite', label: 'Moissanite' },
  { id: 'other', label: 'Other' },
];

export function stoneTypeLabel(type: StoneType | '' | undefined): string {
  return STONE_TYPE_OPTIONS.find(o => o.id === type)?.label ?? '';
}

/** Fresh both-slots-off value (factory, so callers never share a mutable). */
export function emptyProductStones(): ProductStones {
  return {
    mainStone: { enabled: false, type: '', details: '' },
    sideStone: { enabled: false, type: '', details: '' },
  };
}

/** Defensive normalisation for stored/legacy payloads missing stones. */
export function normalizeProductStones(raw: Partial<ProductStones> | undefined | null): ProductStones {
  const stones = emptyProductStones();
  for (const key of ['mainStone', 'sideStone'] as const) {
    const slot = raw?.[key];
    if (slot?.enabled && STONE_TYPE_OPTIONS.some(o => o.id === slot.type)) {
      stones[key] = { enabled: true, type: slot.type, details: slot.details ?? '' };
    }
  }
  return stones;
}

export interface EnabledStone {
  key: 'mainStone' | 'sideStone';
  /** 'Main stone' / 'Side stone'. */
  label: string;
  typeLabel: string;
  details: string;
}

/** Enabled slots only, for list chips / view panel / CSV. */
export function enabledStones(stones: Partial<ProductStones> | undefined | null): EnabledStone[] {
  const normalized = normalizeProductStones(stones);
  return ([
    ['mainStone', 'Main stone'],
    ['sideStone', 'Side stone'],
  ] as const)
    .filter(([key]) => normalized[key].enabled)
    .map(([key, label]) => ({
      key,
      label,
      typeLabel: stoneTypeLabel(normalized[key].type),
      details: normalized[key].details,
    }));
}

export interface PopulatedCategory {
  _id: string;
  id: string;
  name: string;
  color: string;
  parentId?: string | null;
  requiresSize?: boolean;
  sizeProfile?: SizeProfile;
  hasStones?: boolean;
}

export interface ProductSizeStock {
  size: string;
  quantity: number;
}

export type ProductSex = '' | 'female' | 'male';

export interface Product {
  id: string;
  _id?: string;
  name: string;
  sku?: string;
  barcode?: string;
  description?: string;
  size?: string;
  sex?: ProductSex;
  /**
   * Per-size quantities. Unscoped: company-wide sum per size (cache).
   * With `?branchId=`: that location's quantity per size. Edit forms seed
   * head-office targets from the stock breakdown, not from this cache.
   */
  sizeStocks?: ProductSizeStock[];
  /** Main/side stones; both disabled when the category has no stones. */
  stones?: ProductStones;
  colour?: string;
  price: number;
  costPrice?: number;
  /** Informational per-unit costs on top of costPrice (form + view panel only). */
  overheadCost?: number;
  operatingCost?: number;
  /**
   * The backend populates the category *into* categoryId
   * (`.populate('categoryId', 'name color')`), so this arrives as an object on
   * any product that has a category and as a raw id string otherwise.
   */
  categoryId?: string | PopulatedCategory | null;
  /**
   * Full product photo (≤1200px data URL, or https URL once hosted).
   * Present on detail/create/update responses. In list responses it is
   * omitted when `imageThumb` exists, and only kept as the fallback for
   * legacy products uploaded before thumbnails — render lists with
   * `productThumbSrc()` (lib/utils/productImage), detail with
   * `productFullSrc()`.
   */
  image?: string;
  /** Small (≈320px) photo for list/POS payloads; absent on legacy uploads. */
  imageThumb?: string;
  /**
   * Total held across all locations, except when the request was scoped with
   * `?branchId=`, in which case it is that location's quantity. Read
   * `totalStock` for the company-wide figure either way.
   */
  stock: number;
  /** Company-wide total, always present. Equals `stock` unless location-scoped. */
  totalStock: number;
  /**
   * The stock level a product should be reordered at — low enough to flag
   * "reorder now" without emptying the shelf. This is the selected location's
   * per-branch target when the request was scoped with `?branchId=`, and the
   * fallback company-wide default otherwise.
   */
  minQuantity?: number;
  /** The HQ-wide default target, used when a branch has never set its own. */
  lowStockThreshold: number;
  isActive: boolean;
  /** Whether this product attracts the store's tax rate at checkout. */
  taxable?: boolean;
  createdAt: string;
}

/** One row of a product's per-location stock breakdown. */
export interface ProductStockLevel {
  id: string;
  branchId: string;
  branchName: string;
  branchType: 'head_office' | 'branch';
  /** Size label for sized products; ''/absent for unsized stock rows. */
  size?: string;
  quantity: number;
  /** That location's reorder target; `lowStockThreshold` when never set. */
  minQuantity?: number;
  updatedAt: string;
}

export interface ProductStockBreakdown {
  stockLevels: ProductStockLevel[];
  total: number;
}

export interface CreateProductData {
  name: string;
  sku?: string;
  barcode?: string;
  description?: string;
  size?: string;
  sex?: ProductSex;
  /**
   * Per-size quantities. On create: opening head-office qty per size.
   * On update: head-office target qty per size (server logs the delta).
   * Send [] + sex '' for a product in a category that does not use sizes.
   */
  sizeStocks?: ProductSizeStock[];
  /**
   * Main/side stones. Send enabled slots only for a category with
   * stones enabled (the backend rejects them elsewhere, like sizes);
   * send both disabled to clear. Each slot is optional.
   */
  stones?: ProductStones;
  colour?: string;
  price: number;
  costPrice?: number;
  overheadCost?: number;
  operatingCost?: number;
  /**
   * Required on create and must be a subcategory id (parent ›
   * subcategory): parent categories cannot hold products, and the
   * backend rejects a missing or top-level categoryId with 400.
   * Updates use Partial<CreateProductData>; the resulting category
   * must likewise be a subcategory.
   */
  categoryId: string;
  /**
   * Optimised photo data URL (see lib/utils/productImage — the form
   * resizes/compresses before upload) or an https URL. The server rejects
   * other types and data URLs over 500 KB decoded. On update, omit to keep
   * the stored photo, send `null` to remove it (thumbnail goes too).
   */
  image?: string | null;
  /** Thumbnail companion (≤320px, server cap 64 KB); send with `image`. */
  imageThumb?: string | null;
  stock?: number;
  lowStockThreshold?: number;
  isActive?: boolean;
  taxable?: boolean;
}

/**
 * Why units are being added to a branch (Inventory → Add Stock). Mirrors the
 * backend's accepted reasons; each maps server-side onto an existing
 * Movement Log type (`receive`, or `correction` for found stock).
 */
export type StockReceiveReason = 'supplier_delivery' | 'opening_stock' | 'correction';

export interface Category {
  id: string;
  name: string;
  description?: string;
  color?: string;
  /** Null = top-level category. Two levels max: a child's parent is top-level. */
  parentId: string | null;
  /** Products in this category must carry per-size stock (sizeStocks). */
  requiresSize: boolean;
  /** 'ring' = female 5-10 / male 7-15; 'custom' = free-form size labels. */
  sizeProfile: SizeProfile;
  /**
   * Products in this category may record main/side stones (e.g.
   * Jewellery › Rings). Inherited parent → child like requiresSize;
   * stones stay optional per product.
   */
  hasStones: boolean;
}

export interface CreateCategoryData {
  name: string;
  description?: string;
  color?: string;
  parentId?: string | null;
  requiresSize?: boolean;
  sizeProfile?: SizeProfile;
  hasStones?: boolean;
}

export type UpdateCategoryData = Partial<CreateCategoryData>;

/** Defensive normalisation: older/flat categories arrive as top-level, no sizes. */
function normalizeCategory(raw: Partial<Category> & { id: string; name: string; parentId?: unknown }): Category {
  const parent = raw.parentId as string | { id?: string; _id?: string } | null | undefined;
  const parentId = !parent ? null : typeof parent === 'object' ? (parent.id ?? parent._id ?? null) : parent;
  const requiresSize = raw.requiresSize === true;
  const sizeProfile: SizeProfile = !requiresSize
    ? 'none'
    : raw.sizeProfile === 'ring' || raw.sizeProfile === 'custom' ? raw.sizeProfile : 'custom';
  const hasStones = raw.hasStones === true;
  return { ...raw, parentId, requiresSize, sizeProfile, hasStones } as Category;
}

/** Top-level categories (incl. orphans whose parent is missing), name-sorted. */
export function topLevelCategories(categories: Category[]): Category[] {
  const ids = new Set(categories.map(c => c.id));
  return categories
    .filter(c => !c.parentId || !ids.has(c.parentId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function childCategories(categories: Category[], parentId: string): Category[] {
  return categories
    .filter(c => c.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Flattened tree rows: each parent followed by its children (depth 1). */
export function categoryTreeRows(categories: Category[]): { category: Category; depth: 0 | 1 }[] {
  const rows: { category: Category; depth: 0 | 1 }[] = [];
  for (const parent of topLevelCategories(categories)) {
    rows.push({ category: parent, depth: 0 });
    for (const child of childCategories(categories, parent.id)) {
      rows.push({ category: child, depth: 1 });
    }
  }
  return rows;
}

/** "Jewellery › Rings" for a child, plain name for a parent, undefined if unknown. */
export function categoryPathLabel(categories: Category[], categoryId: string | null | undefined): string | undefined {
  if (!categoryId) return undefined;
  const category = categories.find(c => c.id === categoryId);
  if (!category) return undefined;
  const parent = category.parentId ? categories.find(c => c.id === category.parentId) : undefined;
  return parent ? `${parent.name} › ${category.name}` : category.name;
}

export interface EffectiveSizeRequirement {
  requiresSize: boolean;
  sizeProfile: SizeProfile;
  /** True when the requirement comes from the parent category. */
  inherited: boolean;
}

/**
 * A subcategory inherits its parent's size requirement when it does not
 * declare its own (mirrors the backend); its own declaration wins.
 */
export function effectiveSizeRequirement(
  categories: Category[],
  category: Category | undefined,
): EffectiveSizeRequirement {
  if (!category) return { requiresSize: false, sizeProfile: 'none', inherited: false };
  if (category.requiresSize) {
    return { requiresSize: true, sizeProfile: category.sizeProfile === 'ring' ? 'ring' : 'custom', inherited: false };
  }
  const parent = category.parentId ? categories.find(c => c.id === category.parentId) : undefined;
  if (parent?.requiresSize) {
    return { requiresSize: true, sizeProfile: parent.sizeProfile === 'ring' ? 'ring' : 'custom', inherited: true };
  }
  return { requiresSize: false, sizeProfile: 'none', inherited: false };
}

export function sizeProfileLabel(category: Pick<Category, 'requiresSize' | 'sizeProfile'>): string | null {
  if (!category.requiresSize) return null;
  return category.sizeProfile === 'ring' ? 'Ring sizes' : 'Custom sizes';
}

export interface EffectiveStoneRequirement {
  hasStones: boolean;
  /** True when the stone rule comes from the parent category. */
  inherited: boolean;
}

/**
 * A subcategory inherits its parent's stone rule when it does not
 * declare its own (mirrors the backend, and requiresSize exactly —
 * plain boolean, so a child cannot opt out of a parent's rule).
 */
export function effectiveStoneRequirement(
  categories: Category[],
  category: Category | undefined,
): EffectiveStoneRequirement {
  if (!category) return { hasStones: false, inherited: false };
  if (category.hasStones) return { hasStones: true, inherited: false };
  const parent = category.parentId ? categories.find(c => c.id === category.parentId) : undefined;
  if (parent?.hasStones) return { hasStones: true, inherited: true };
  return { hasStones: false, inherited: false };
}

/** A product is sized when it carries per-size stock rows. */
export function isSizedProduct(product: Pick<Product, 'sizeStocks'>): boolean {
  return Array.isArray(product.sizeStocks) && product.sizeStocks.length > 0;
}

/** Reads the category name off a product regardless of whether it is populated. */
export function getProductCategoryName(product: Pick<Product, 'categoryId'>): string | undefined {
  const { categoryId } = product;
  if (categoryId && typeof categoryId === 'object') return categoryId.name;
  return undefined;
}

/** Reads the category id off a product regardless of whether it is populated. */
export function getProductCategoryId(product: Pick<Product, 'categoryId'>): string | undefined {
  const { categoryId } = product;
  if (!categoryId) return undefined;
  return typeof categoryId === 'object' ? categoryId.id : categoryId;
}

export type ProductListParams = {
  category?: string; search?: string; isActive?: boolean; branchId?: string;
  /**
   * Opt in to product photos (POS grid / Products list); omitted by
   * default. The server ships `imageThumb` only, keeping `image` solely
   * as the fallback for legacy products that have no thumbnail yet.
   */
  withImage?: boolean;
} & PaginationParams;

function productsQuery(params?: ProductListParams): string {
  const searchParams = new URLSearchParams();
  if (params?.category) searchParams.set('category', params.category);
  if (params?.search) searchParams.set('search', params.search);
  if (params?.isActive !== undefined) searchParams.set('isActive', String(params.isActive));
  // Scopes the returned `stock` to one location. The POS passes the branch
  // its terminal is set to, so a product reads as unavailable at a branch
  // that has never been sent any units.
  if (params?.branchId) searchParams.set('branchId', params.branchId);
  if (params?.withImage) searchParams.set('withImage', '1');
  appendPagination(searchParams, params);
  const query = searchParams.toString();
  return `/api/products${query ? `?${query}` : ''}`;
}

export const productsApi = {
  getAll: (params?: ProductListParams) =>
    api.get<{ products: Product[]; pagination?: PaginationMeta }>(productsQuery(params)).then(res => res.data.products),

  /** Same list, with the pagination metadata the pager UI needs. */
  getAllPaged: (params?: ProductListParams): Promise<PagedResult<Product>> =>
    api.get<{ products: Product[]; pagination?: PaginationMeta }>(productsQuery(params))
      .then(res => toPagedResult(res.data.products, res.data.pagination, params)),
  
  getById: (productId: string) => 
    api.get<{ product: Product }>(`/api/products/${productId}`).then(res => res.data.product),

  /**
   * Exact-barcode catalogue lookup, used by the Add/Edit product forms to
   * catch a duplicate barcode before submitting. The list endpoint's
   * `search` is a substring/regex match over name/SKU/barcode, so results
   * are filtered to an exact barcode match here. This is a courtesy check
   * only — the backend unique index + 409 remains the real enforcement.
   */
  findByBarcode: (barcode: string): Promise<Product | null> =>
    productsApi
      .getAll({ search: barcode.trim(), limit: 1000 })
      .then((products) => products.find((p) => p.barcode === barcode.trim()) ?? null),
  
  create: (data: CreateProductData) => 
    api.post<{ product: Product }>('/api/products', data).then(res => res.data.product),
  
  update: (productId: string, data: Partial<CreateProductData>) => 
    api.put<{ product: Product }>(`/api/products/${productId}`, data).then(res => res.data.product),
  
  delete: (productId: string) => 
    api.delete<{ message: string }>(`/api/products/${productId}`).then(res => res.data),
  
  /**
   * `branchId` defaults server-side to the head office when omitted.
   * `options.reason` (Add Stock only, positive adjustments) and
   * `options.note` land on the Movement Log entry; the backend validates
   * both and maps the reason onto its log type/ref.
   */
  adjustStock: (
    productId: string,
    adjustment: number,
    type?: 'set' | 'adjust',
    branchId?: string,
    options?: { reason?: StockReceiveReason; note?: string },
  ) =>
    api.post<{ product: Product }>(
      `/api/products/${productId}/stock`,
      { adjustment, type, branchId, reason: options?.reason, note: options?.note }
    ).then(res => res.data.product),

  /**
   * Sets the per-branch reorder target (`minQuantity`) for a product. `0` is a
   * deliberate "never flag this" and is kept as-is by the backend.
   */
  setStockTarget: (productId: string, branchId: string, minQuantity: number) =>
    api.put<{ product: Product }>(
      `/api/products/${productId}/stock/${branchId}`,
      { minQuantity }
    ).then(res => res.data.product),
  
  /** Where this product's stock is held, by location. */
  getStock: (productId: string) =>
    api.get<ProductStockBreakdown>(`/api/products/${productId}/stock`).then(res => res.data),
  
  getCategories: () =>
    api.get<{ categories: Category[] }>('/api/products/categories')
      .then(res => (res.data.categories ?? []).map(normalizeCategory)),

  createCategory: (data: CreateCategoryData) =>
    api.post<{ category: Category }>('/api/products/categories', data)
      .then(res => normalizeCategory(res.data.category)),

  updateCategory: (categoryId: string, data: UpdateCategoryData) =>
    api.put<{ category: Category }>(`/api/products/categories/${categoryId}`, data)
      .then(res => normalizeCategory(res.data.category)),
  
  deleteCategory: (categoryId: string) => 
    api.delete<{ message: string }>(`/api/products/categories/${categoryId}`).then(res => res.data),
};
