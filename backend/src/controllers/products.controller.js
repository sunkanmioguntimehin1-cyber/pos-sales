import ExcelJS from 'exceljs';
import { Product } from '../models/product.model.js';
import { Category } from '../models/category.model.js';
import { Stock } from '../models/stock.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { generateBarcode, isEan13 } from '../utils/barcode.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { parseInteger, parseNonNegativeInteger } from '../utils/quantity.js';
import {
  getHeadOfficeId, getProductStockLevels, setLocationStock, adjustLocationStock,
  getLocationStock, InsufficientStockError, reconcileProductStock, reconcileProductTotals,
  normalizeStockSize, productIsSized,
} from '../services/stock.service.js';
import { recordMovements, getMovements as getStockMovements } from '../services/stockLog.service.js';
import { logActivity } from '../services/activity.service.js';
import {
  resolveStoredProductImage, PRODUCT_IMAGE_THUMB_MAX_BYTES,
} from '../services/imageStorage.service.js';

/** Cost fields are visible/editable only with `products:cost`. */
const COST_FIELDS = ['costPrice', 'overheadCost', 'operatingCost'];

/** Category fields the product payloads carry so clients can render size/stone UI. */
const CATEGORY_POPULATE = 'name color parentId requiresSize sizeProfile hasStones';

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

/**
 * Normalises a supplied SKU/barcode: trims, and treats blank as absent.
 * Absent matters — the unique indexes on these fields are sparse, so a
 * missing value never collides, but an empty string is a value and every
 * product saved with '' would collide with the next.
 */
function normalizeCode(value) {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Barcode format rule for a supplied (not generated) barcode:
 *  - 4–64 characters of letters, digits, dot, underscore or hyphen — this
 *    deliberately accepts internal codes (e.g. "PRD-AB12", Code 39 style)
 *    and does not force EAN on a shop that labels its own shelves;
 *  - BUT a value that looks like an EAN-13 (exactly 13 digits) must carry
 *    a valid EAN-13 check digit, because a 13-digit number with a bad
 *    checksum is almost certainly a mistyped/scanned-wrong real barcode,
 *    and accepting it would make the product unscannable at the till.
 * Returns an error string, or null when acceptable/absent.
 */
function barcodeFormatError(barcode) {
  if (barcode === undefined) return null;
  if (barcode.length < 4 || barcode.length > 64 || !/^[A-Za-z0-9._-]+$/.test(barcode)) {
    return 'Barcode must be 4-64 characters using only letters, digits, dot, underscore or hyphen';
  }
  if (/^\d{13}$/.test(barcode) && !isEan13(barcode)) {
    return 'Barcode looks like an EAN-13 but its check digit is invalid';
  }
  return null;
}

/** SKU format: same charset family as barcodes, internal codes welcome. */
function skuFormatError(sku) {
  if (sku === undefined) return null;
  if (sku.length > 64 || !/^[A-Za-z0-9._\/-]+$/.test(sku)) {
    return 'SKU must be at most 64 characters using only letters, digits, dot, underscore, slash or hyphen';
  }
  return null;
}

/**
 * Friendly duplicate check for barcode/SKU, run before the write so the
 * caller gets a clear 409 naming the clash instead of a raw duplicate-key
 * 500. The unique sparse indexes remain the real enforcement (this check
 * cannot see a concurrent insert); catchDuplicateCodeError below maps
 * that race to the same 409.
 */
async function findCodeClash({ sku, barcode }, excludeProductId) {
  const clauses = [];
  if (sku !== undefined) clauses.push({ sku });
  if (barcode !== undefined) clauses.push({ barcode });
  if (clauses.length === 0) return null;

  const clash = await Product.findOne({
    $or: clauses,
    ...(excludeProductId ? { _id: { $ne: excludeProductId } } : {}),
  }).select('name sku barcode').lean();
  if (!clash) return null;

  const field = barcode !== undefined && clash.barcode === barcode ? 'barcode' : 'sku';
  const value = field === 'barcode' ? barcode : sku;
  return `A product with ${field} "${value}" already exists (${clash.name})`;
}

/** Maps a Mongo duplicate-key error on sku/barcode to a friendly message. */
function duplicateCodeMessage(error) {
  if (error?.code !== 11000) return null;
  const field = Object.keys(error.keyPattern || error.keyValue || {})[0];
  if (field !== 'sku' && field !== 'barcode') return null;
  const value = error.keyValue?.[field];
  return `A product with ${field}${value ? ` "${value}"` : ''} already exists`;
}

/**
 * Ring sizes, mirroring the product form's constants exactly (integers
 * only — the form offers no half sizes, so the API accepts none either).
 */
const RING_SIZES = {
  female: ['5', '6', '7', '8', '9', '10'],
  male: ['7', '8', '9', '10', '11', '12', '13', '14', '15'],
};

function normalizeSex(value) {
  const sex = String(value ?? '').trim().toLowerCase();
  if (!sex) return '';
  if (sex === 'female' || sex === 'male') return sex;
  return null;
}

/**
 * Validates a sizeStocks payload against a size profile.
 *  - ring: sex female|male required, sizes integers in that sex's range
 *    (canonicalised, so "07" is size "7");
 *  - custom: any non-empty labels (S/M/L, "UK 9", ...), sex must be ''.
 * Returns { value, total, sex } or { error }. An empty array is a valid
 * shape here; callers decide whether at least one size is required.
 */
function normalizeSizeStocks({ profile, sex, sizeStocks }) {
  if (!Array.isArray(sizeStocks)) {
    return { error: 'sizeStocks must be an array' };
  }

  const normalizedSex = normalizeSex(sex);
  if (normalizedSex === null) {
    return { error: 'Sex must be female or male' };
  }

  if (profile === 'ring') {
    if (!normalizedSex) {
      return { error: 'Select Female or Male for ring sizes' };
    }
  } else if (normalizedSex) {
    return { error: 'Sex only applies to ring-size products' };
  }

  const allowed = profile === 'ring' ? new Set(RING_SIZES[normalizedSex]) : null;
  const seen = new Set();
  const cleaned = [];

  for (const entry of sizeStocks) {
    let size = String(entry?.size ?? '').trim();
    const quantity = parseNonNegativeInteger(entry?.quantity);
    if (!size) return { error: 'Each size entry must include a size' };
    if (size.length > 32) return { error: `Size "${size}" is too long (32 characters max)` };
    if (allowed) {
      // Canonical integer form: "7.0" and "07" are size 7, "7.5" is not
      // a size this shop stocks.
      if (!/^\d+$/.test(size) || !allowed.has(String(Number(size)))) {
        return {
          error: `Size "${size}" is not valid for ${normalizedSex} ring products ` +
            `(allowed: ${RING_SIZES[normalizedSex].join(', ')})`,
        };
      }
      size = String(Number(size));
    }
    if (quantity === null) {
      return { error: `Quantity for size ${size} must be a non-negative integer` };
    }
    const dedupeKey = size.toLowerCase();
    if (seen.has(dedupeKey)) return { error: `Duplicate size entry: ${size}` };
    seen.add(dedupeKey);
    cleaned.push({ size, quantity });
  }

  if (profile === 'ring') {
    cleaned.sort((a, b) => Number(a.size) - Number(b.size));
  }
  const total = cleaned.reduce((sum, entry) => sum + entry.quantity, 0);
  return { value: cleaned, total, sex: profile === 'ring' ? normalizedSex : '' };
}

/** Legacy display label kept in Product.size for lists/receipts. */
function formatSizeLabel(sex, sizeStocks, fallbackSize) {
  if (Array.isArray(sizeStocks) && sizeStocks.length > 0) {
    const sizes = sizeStocks.map((entry) => String(entry.size).trim()).filter(Boolean);
    if (sizes.length === 0) return '';
    const normalizedSex = normalizeSex(sex);
    if (normalizedSex) {
      return `${normalizedSex === 'female' ? 'Female' : 'Male'} ${sizes.join(', ')}`;
    }
    return sizes.join(', ');
  }
  return typeof fallbackSize === 'string' ? fallbackSize.trim() : (fallbackSize ?? '');
}

/**
 * A category's effective size requirement. A subcategory inherits its
 * parent's requirement when it does not declare its own, so "Rings
 * (requires ring sizes) → Wedding bands" sizes its products without
 * repeating the setting on every child. A child declaring its own
 * requirement wins over the parent's.
 */
function effectiveSizeProfile(category, parentCategory) {
  if (category?.requiresSize) {
    return {
      requiresSize: true,
      sizeProfile: category.sizeProfile === 'ring' ? 'ring' : 'custom',
    };
  }
  if (parentCategory?.requiresSize) {
    return {
      requiresSize: true,
      sizeProfile: parentCategory.sizeProfile === 'ring' ? 'ring' : 'custom',
    };
  }
  return { requiresSize: false, sizeProfile: 'none' };
}

/**
 * A category's effective stone rule, mirroring effectiveSizeProfile's
 * inheritance exactly: the subcategory's own hasStones wins by being
 * true, otherwise the parent's is inherited. A plain boolean (no
 * tri-state), so a subcategory cannot opt out of a parent's rule —
 * same as requiresSize.
 */
function effectiveHasStones(category, parentCategory) {
  return Boolean(category?.hasStones || parentCategory?.hasStones);
}

const STONE_TYPES = ['diamond', 'cubic-zirconia', 'moissanite', 'other'];
const STONE_SLOTS = [
  ['mainStone', 'Main stone'],
  ['sideStone', 'Side stone'],
];

function emptyStones() {
  return {
    mainStone: { enabled: false, type: '', details: '' },
    sideStone: { enabled: false, type: '', details: '' },
  };
}

/** True when a (stored or supplied) stones value has an enabled slot. */
function stonesHaveEnabled(stones) {
  return STONE_SLOTS.some(([key]) => stones?.[key]?.enabled === true);
}

/**
 * Tolerant shape for responses: products stored before stones existed
 * (or with a partial value) still serialise both slots, disabled.
 */
function presentStones(stones) {
  const presented = emptyStones();
  for (const [key] of STONE_SLOTS) {
    const slot = stones?.[key];
    if (slot?.enabled === true && STONE_TYPES.includes(slot.type)) {
      presented[key] = {
        enabled: true,
        type: slot.type,
        details: typeof slot.details === 'string' ? slot.details : '',
      };
    }
  }
  return presented;
}

/**
 * Validates a stones payload for a stone-enabled category. Each slot
 * toggles independently and both may stay off (a plain band in Rings
 * is valid); an enabled slot requires a valid type, details are
 * optional free text (carat/clarity/colour/count, and where an
 * 'other' stone is named). A disabled slot is stored clean —
 * type/details supplied alongside enabled:false are stripped, so
 * toggling a stone off in the form never leaves stale data behind.
 * Returns { value } or { error }.
 */
function normalizeStones(stones) {
  if (stones === undefined || stones === null) return { value: emptyStones() };
  if (typeof stones !== 'object' || Array.isArray(stones)) {
    return { error: 'stones must be an object with mainStone and sideStone' };
  }
  for (const key of Object.keys(stones)) {
    if (!STONE_SLOTS.some(([slot]) => slot === key)) {
      return { error: `stones.${key} is not a stone slot — use mainStone and sideStone` };
    }
  }

  const value = emptyStones();
  for (const [key, label] of STONE_SLOTS) {
    const slot = stones[key];
    if (slot === undefined || slot === null) continue;
    if (typeof slot !== 'object' || Array.isArray(slot)) {
      return { error: `${label} must be an object with enabled, type and details` };
    }
    const enabled = slot.enabled === undefined ? false : parseBooleanField(slot.enabled);
    if (enabled === null) return { error: `${label} enabled must be true or false` };
    if (!enabled) continue; // stored disabled, no type/details

    const type = String(slot.type ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
    if (!STONE_TYPES.includes(type)) {
      return {
        error: `${label} is on — choose its type (Diamond, Cubic Zirconia, Moissanite or Other)`,
      };
    }
    if (slot.details !== undefined && slot.details !== null && typeof slot.details !== 'string') {
      return { error: `${label} details must be text` };
    }
    const details = String(slot.details ?? '').trim();
    if (details.length > 200) {
      return { error: `${label} details are too long (200 characters max)` };
    }
    value[key] = { enabled: true, type, details };
  }
  return { value };
}

/**
 * Stone validation against the category rule, mirroring size handling:
 * a non-stone category rejects enabled stones outright (like non-empty
 * sizeStocks / a sex on a non-ring product) rather than silently
 * stripping data the caller meant to save; an all-disabled payload is
 * accepted and stored empty. Returns { value } or { error }.
 */
function validateStonesForCategory(stones, categoryHasStones) {
  const normalized = normalizeStones(stones);
  if (normalized.error) return normalized;
  if (!categoryHasStones && stonesHaveEnabled(normalized.value)) {
    return {
      error: 'This category does not have stones — turn the stones off, ' +
        'or choose a category with stones enabled to record them.',
    };
  }
  return normalized;
}

/** Shown whenever a product would end up in a top-level category. */
const PARENT_CATEGORY_ERROR =
  'Select a subcategory — parent categories cannot be assigned to products';

/** Shown when a product would end up with no category at all. */
const NO_CATEGORY_ERROR =
  'Select a subcategory — every product needs a parent category and a subcategory under it';

/**
 * Loads a category (and its parent) for product validation.
 * Returns { category, parent, effective } or { error } (400-worthy:
 * the id came from the request body, so a missing category is a bad
 * request, not a missing resource).
 *
 * Products live in subcategories only: a top-level (parent) category is
 * a grouping heading, never assignable. That holds on create, on an
 * update that moves a product, and on an update that leaves a legacy
 * product sitting in a parent category — the save is rejected until a
 * subcategory is chosen, so legacy rows are fixed on first edit rather
 * than silently grandfathered. Reading, listing, POS sale and stock
 * adjustment of such legacy products are unaffected. A subcategory
 * whose parent row is missing (deleted outside the API) counts as
 * top-level here, matching how the frontend tree renders orphans.
 */
async function loadCategoryForProduct(categoryId) {
  if (!OBJECT_ID_RE.test(String(categoryId))) {
    return { error: 'Invalid categoryId' };
  }
  const category = await Category.findById(categoryId).lean();
  if (!category) return { error: 'Selected category does not exist' };
  const parent = category.parentId
    ? await Category.findById(category.parentId).lean()
    : null;
  if (!parent) return { error: PARENT_CATEGORY_ERROR };
  if (parent.parentId) {
    return { error: 'Select a subcategory directly under a parent category — categories are two levels max' };
  }
  return {
    category,
    parent,
    effective: effectiveSizeProfile(category, parent),
    hasStones: effectiveHasStones(category, parent),
  };
}

/** Sizes this product is known in: cache order first, then stray rows. */
function knownSizes(product, stockRows = []) {
  const sizes = [];
  for (const entry of product?.sizeStocks || []) {
    const size = normalizeStockSize(entry?.size);
    if (size && !sizes.includes(size)) sizes.push(size);
  }
  for (const row of stockRows) {
    const size = normalizeStockSize(row?.size);
    if (size && !sizes.includes(size)) sizes.push(size);
  }
  return sizes;
}

/**
 * Validates a size supplied to a stock endpoint (adjust/receive/target):
 * required and known for sized products, rejected for unsized ones.
 * Returns an error string or null.
 */
async function sizeEndpointError(product, size) {
  if (!productIsSized(product)) {
    return size
      ? `Size "${size}" was supplied but this product is not stocked per size`
      : null;
  }
  if (!size) return 'Size is required — this product is stocked per size';
  const rows = await Stock.find({ productId: product._id }).select('size').lean();
  const known = knownSizes(product, rows);
  return known.includes(size)
    ? null
    : `Size "${size}" is not a size of this product (known sizes: ${known.join(', ')})`;
}

function canSeeCost(req) {
  return (req.user?.permissions || []).includes('products:cost');
}

/**
 * Serialises a product for the response, stripping cost fields when the
 * caller lacks `products:cost`. Used on detail/create/update/adjust
 * responses (which keep the full `image` + `imageThumb`); the list
 * endpoint excludes cost fields in the query itself and ships only the
 * thumbnail (see getProducts).
 */
function presentProduct(product, req) {
  const presented = product.toObject();
  presented.sizeStocks = presented.sizeStocks || [];
  presented.sex = presented.sex || '';
  presented.stones = presentStones(presented.stones);
  if (!canSeeCost(req)) {
    for (const field of COST_FIELDS) delete presented[field];
  }
  return presented;
}

/**
 * Re-scopes product documents to one branch for the response (never
 * saved): `stock` becomes the branch total, `sizeStocks` the branch's
 * per-size quantities (every known size present, 0 where the branch
 * holds none), `totalStock` stays the company-wide total, and
 * `minQuantity` the branch shelf target.
 */
async function applyBranchScope(products, branchId) {
  const rows = await Stock.find({
    productId: { $in: products.map((product) => product._id) },
    branchId,
  }).select('productId size quantity minQuantity').lean();

  const rowsByProduct = new Map();
  for (const row of rows) {
    const key = String(row.productId);
    if (!rowsByProduct.has(key)) rowsByProduct.set(key, []);
    rowsByProduct.get(key).push(row);
  }

  for (const product of products) {
    const productRows = rowsByProduct.get(String(product._id)) || [];
    product.$locals.totalStock = product.stock;
    product.stock = productRows.reduce((sum, row) => sum + (row.quantity || 0), 0);
    const target = productRows.reduce((sum, row) => sum + (row.minQuantity || 0), 0);
    product.$locals.minQuantity = target > 0 ? target : (product.lowStockThreshold ?? 0);

    const sizes = knownSizes(product, productRows);
    product.sizeStocks = sizes.map((size) => ({
      size,
      quantity: productRows
        .filter((row) => normalizeStockSize(row.size) === size)
        .reduce((sum, row) => sum + (row.quantity || 0), 0),
    }));
  }
}


/**
 * Branch-scoped callers (branch/cashier logins, who lack `pos:any-branch`)
 * read their own branch's stock units by default. Returns true when the
 * requested branch is outside the caller's read scope. An unassigned
 * caller falls back to head office, matching createOrder.
 *
 * `transfers:request` holders are the exception: seeing another branch's
 * units (read-only — this only gates reads; every stock/product write
 * stays behind `products:manage`/`stock:manage`/`stock:transfer`) is
 * exactly what asking that branch for a transfer requires.
 */
function branchScopeDenied(req, branch) {
  const permissions = req.user?.permissions || [];
  if (permissions.includes('pos:any-branch')) return false;
  if (req.user?.branchId && String(branch._id) === String(req.user.branchId)) return false;
  if (permissions.includes('transfers:request')) return false;
  if (req.user?.branchId) return true;
  return branch.type !== 'head_office';
}

function scopedBranchId(req) {
  if ((req.user?.permissions || []).includes('pos:any-branch')) return null;
  return req.user?.branchId || null;
}

/**
 * Which branch's stock units a product read should show.
 *
 * An explicit `?branchId=` wins (subject to branchScopeDenied, so a
 * branch login can look at another branch read-only to request a
 * transfer). Without one, a branch-scoped caller defaults to its own
 * branch — the branch login's Products page shows its own units, the
 * same sum as its branch dashboard `stockUnits` — while a
 * `pos:any-branch` caller keeps the company-wide figures.
 *
 * Returns `{ branch }` (branch null = company-wide) or `{ status, error }`.
 */
async function resolveReadScope(req, requestedBranchId) {
  if (requestedBranchId) {
    if (!OBJECT_ID_RE.test(String(requestedBranchId))) {
      return { status: 400, error: 'Invalid branchId' };
    }
    const branch = await Branch.findById(requestedBranchId).select('name type').lean();
    if (!branch) return { status: 404, error: 'Branch not found' };
    if (branchScopeDenied(req, branch)) {
      return { status: 403, error: 'You can only view stock for your own branch' };
    }
    return { branch };
  }

  if ((req.user?.permissions || []).includes('pos:any-branch')) return { branch: null };

  const ownBranchId = req.user?.branchId || (await getHeadOfficeId());
  if (!ownBranchId) return { branch: null };
  const branch = await Branch.findById(ownBranchId).select('name type').lean();
  return { branch: branch ?? null };
}

/** Response meta naming whose units `stock`/`sizeStocks` currently show. */
function branchScopeMeta(req, branch) {
  if (!branch) return null;
  return {
    branchId: String(branch._id),
    branchName: branch.name,
    isOwnBranch: String(branch._id) === String(req.user?.branchId ?? ''),
  };
}

export async function getProducts(req, res) {
  try {
    const { category, search, isActive, branchId } = req.query;

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const filter = {};

    if (category && category !== 'all') {
      if (!OBJECT_ID_RE.test(String(category))) {
        res.status(400).json({ error: 'Invalid category' });
        return;
      }
      // Filtering by a parent category includes its subcategories'
      // products — that is what picking the parent in a picker means.
      const children = await Category.find({ parentId: category }).select('_id').lean();
      filter.categoryId = { $in: [category, ...children.map((child) => child._id)] };
    }

    if (isActive !== undefined) {
      filter.isActive = isActive === 'true';
    }

    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { sku: { $regex: search, $options: 'i' } },
        { barcode: { $regex: search, $options: 'i' } },
      ];
    }

    // The list excludes images by default (the detail endpoint keeps the
    // full image) — screens that render thumbnails (POS grid, Products
    // list) opt in explicitly with ?withImage=1. Even then only the small
    // `imageThumb` ships: the POS asks for up to 1,000 products at once, so
    // full images there would be hundreds of megabytes. Products uploaded
    // before thumbnails existed have no imageThumb; for those only, the
    // full `image` is fetched afterwards as the fallback until the photo
    // is re-uploaded — so full images are not even read from the database
    // for products that have a thumbnail.
    // Cost fields only for `products:cost` holders.
    const withImage = req.query.withImage === '1' || req.query.withImage === 'true';
    const exclusions = ['-image', ...(withImage ? [] : ['-imageThumb']), ...(canSeeCost(req) ? [] : COST_FIELDS.map((f) => `-${f}`))];
    const [products, total] = await Promise.all([
      Product.find(filter)
        .select(exclusions.join(' '))
        .populate('categoryId', CATEGORY_POPULATE)
        .sort({ name: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Product.countDocuments(filter),
    ]);

    if (withImage) {
      const legacyIds = products.filter((p) => !p.imageThumb).map((p) => p._id);
      if (legacyIds.length > 0) {
        const legacyImages = await Product.find({ _id: { $in: legacyIds } })
          .select('image')
          .lean();
        const imageById = new Map(legacyImages.map((p) => [String(p._id), p.image]));
        for (const product of products) {
          if (!product.imageThumb && imageById.get(String(product._id))) {
            product.image = imageById.get(String(product._id));
          }
        }
      }
    }

    for (const product of products) {
      product.sizeStocks = product.sizeStocks || [];
      product.sex = product.sex || '';
      product.stones = presentStones(product.stones);
    }

    // Stock units are scoped to one location without touching the stored
    // company-wide figures: `?branchId=` picks the location (the POS till,
    // or another branch a `transfers:request` holder is eyeing for a
    // transfer request), and a branch-scoped caller with no parameter
    // defaults to its own branch. `totalStock` stays company-wide.
    const scope = await resolveReadScope(req, branchId);
    if (scope.error) {
      res.status(scope.status).json({ error: scope.error });
      return;
    }
    if (scope.branch) {
      await applyBranchScope(products, scope.branch._id);
    }

    res.json({
      products,
      pagination: paginationMeta(pagination, total),
      branchScope: branchScopeMeta(req, scope.branch),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get products error', message: 'Failed to get products' });
  }
}

export async function getProduct(req, res) {
  try {
    const { productId } = req.params;
    const { branchId } = req.query;

    const product = await Product.findById(productId).populate('categoryId', CATEGORY_POPULATE);

    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    product.sizeStocks = product.sizeStocks || [];
    product.sex = product.sex || '';
    product.stones = presentStones(product.stones);

    // Same read scope as the list: explicit branch, else the caller's own
    // branch for branch-scoped callers, else company-wide.
    const scope = await resolveReadScope(req, branchId);
    if (scope.error) {
      res.status(scope.status).json({ error: scope.error });
      return;
    }
    if (scope.branch) {
      await applyBranchScope([product], scope.branch._id);
    }

    // Detail keeps the image; cost fields still need `products:cost`, or
    // the list gating would be one click away from pointless.
    res.json({
      product: presentProduct(product, req),
      branchScope: branchScopeMeta(req, scope.branch),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get product error', message: 'Failed to get product' });
  }
}

export async function createProduct(req, res) {
  try {
    const { name, sku, barcode, description, size, sex, sizeStocks, stones, colour, price, costPrice, overheadCost, operatingCost, categoryId, image, imageThumb, stock, lowStockThreshold, isActive, taxable } = req.body;

    if (!name || price === undefined) {
      res.status(400).json({ error: 'Name and price are required' });
      return;
    }

    if (!canSeeCost(req) && COST_FIELDS.some((field) => req.body[field] !== undefined)) {
      res.status(403).json({
        error: 'Insufficient permissions — setting product costs requires products:cost',
      });
      return;
    }

    // Image gate: JPEG/PNG/WebP data URL within the decoded-size cap, or an
    // https URL (see imageStorage.service.js). The form compresses before
    // upload; this stops any other caller storing a multi-megabyte phone
    // photo inline, where every list/POS payload would pay for it.
    const storedImage = await resolveStoredProductImage(image, { field: 'image' });
    if (storedImage.error) {
      res.status(storedImage.status || 400).json({ error: storedImage.error });
      return;
    }
    const storedThumb = await resolveStoredProductImage(imageThumb, {
      field: 'imageThumb',
      maxBytes: PRODUCT_IMAGE_THUMB_MAX_BYTES,
    });
    if (storedThumb.error) {
      res.status(storedThumb.status || 400).json({ error: storedThumb.error });
      return;
    }
    if (storedThumb.value && !storedImage.value) {
      res.status(400).json({ error: 'Product imageThumb needs a product image to go with it' });
      return;
    }

    // Category-first: every product is created under a subcategory
    // (parent › subcategory), and that subcategory decides whether the
    // product is stocked per size. No category, or a parent category,
    // is rejected — the Add Product form picks the category before it
    // shows any product fields, so a create without one is a caller bug.
    const hasCategory = categoryId !== undefined && categoryId !== null && categoryId !== '';
    if (!hasCategory) {
      res.status(400).json({ error: NO_CATEGORY_ERROR });
      return;
    }
    const loaded = await loadCategoryForProduct(categoryId);
    if (loaded.error) {
      res.status(400).json({ error: loaded.error });
      return;
    }
    const effective = loaded.effective;

    let sized = null; // { value, total, sex } when stocked per size
    if (effective.requiresSize) {
      if (sizeStocks === undefined) {
        res.status(400).json({
          error: 'This category requires sizes — provide sizeStocks with at least one size',
        });
        return;
      }
      const normalized = normalizeSizeStocks({
        profile: effective.sizeProfile, sex, sizeStocks,
      });
      if (normalized.error) {
        res.status(400).json({ error: normalized.error });
        return;
      }
      if (normalized.value.length === 0) {
        res.status(400).json({
          error: 'This category requires sizes — provide at least one size in sizeStocks',
        });
        return;
      }
      sized = normalized;
    } else {
      if (Array.isArray(sizeStocks) && sizeStocks.length > 0) {
        res.status(400).json({
          error: 'This category does not require sizes — sizeStocks must be empty. ' +
            'Choose a size category to stock this product per size.',
        });
        return;
      }
      if (sizeStocks !== undefined && !Array.isArray(sizeStocks)) {
        res.status(400).json({ error: 'sizeStocks must be an array' });
        return;
      }
      const normalizedSex = normalizeSex(sex);
      if (normalizedSex === null) {
        res.status(400).json({ error: 'Sex must be female or male' });
        return;
      }
      if (normalizedSex) {
        res.status(400).json({
          error: 'Sex only applies to ring-size products — choose a ring category or clear it',
        });
        return;
      }
    }

    // Stones follow the category rule like sizes do: enabled stones
    // only in a stone category; in one, each slot is optional.
    const normalizedStones = validateStonesForCategory(stones, loaded.hasStones);
    if (normalizedStones.error) {
      res.status(400).json({ error: normalizedStones.error });
      return;
    }

    // Opening stock: for a sized product, sizeStocks quantities are the
    // opening head-office quantity per size (the stock field is derived);
    // for an unsized product, the stock field is the HQ opening quantity.
    const rawStock = sized ? sized.total : stock;
    const openingStock = rawStock === undefined ? 0 : parseNonNegativeInteger(rawStock);
    if (openingStock === null) {
      res.status(400).json({ error: 'Stock must be a non-negative integer' });
      return;
    }
    const threshold = lowStockThreshold === undefined
      ? 10
      : parseNonNegativeInteger(lowStockThreshold);
    if (threshold === null) {
      res.status(400).json({ error: 'Low stock threshold must be a non-negative integer' });
      return;
    }

    const cleanSku = normalizeCode(sku);
    const suppliedBarcode = normalizeCode(barcode);
    const formatError = skuFormatError(cleanSku) || barcodeFormatError(suppliedBarcode);
    if (formatError) {
      res.status(400).json({ error: formatError });
      return;
    }
    const clash = await findCodeClash({ sku: cleanSku, barcode: suppliedBarcode });
    if (clash) {
      res.status(409).json({ error: clash });
      return;
    }

    const headOfficeId = await getHeadOfficeId();
    const resolvedSize = formatSizeLabel(sized?.sex, sized?.value, size);

    let product = new Product({
      name,
      sku: cleanSku,
      // Every product gets a scannable barcode. The form generates one
      // client-side; anything created elsewhere (inventory, API) falls back
      // to a server-generated EAN-13 here.
      barcode: suppliedBarcode || generateBarcode(),
      description,
      size: resolvedSize,
      sex: sized ? sized.sex : '',
      sizeStocks: sized ? sized.value : [],
      stones: normalizedStones.value,
      colour,
      price,
      costPrice,
      overheadCost,
      operatingCost,
      categoryId,
      image: storedImage.value,
      imageThumb: storedThumb.value,
      // The opening quantity is the total across all locations, and the head
      // office is the only location holding it on day one. Written through the
      // service so the per-location rows and this total can never disagree.
      stock: openingStock,
      lowStockThreshold: threshold,
      // Previously dropped, so "Inactive" products were silently created active
      // and kept showing up in the POS.
      ...(isActive === undefined ? {} : { isActive: Boolean(isActive) }),
      ...(taxable === undefined ? {} : { taxable: Boolean(taxable) }),
    });

    // Save, mapping a duplicate-key race (the pre-check cannot see a
    // concurrent insert) to the same friendly 409. A server-generated
    // barcode that happens to collide is simply regenerated — the caller
    // never chose it, so they should never see that failure.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await product.save();
        break;
      } catch (error) {
        const duplicate = duplicateCodeMessage(error);
        if (duplicate && !suppliedBarcode && error.keyPattern?.barcode && attempt < 5) {
          product.barcode = generateBarcode();
          continue;
        }
        if (duplicate) {
          res.status(409).json({ error: duplicate });
          return;
        }
        throw error;
      }
    }

    try {
      // New stock is always booked into the head office — one row per
      // size for a sized product. The shelf target rides on the first
      // size row so the branch target is the threshold, not threshold ×
      // number of sizes.
      const logEntries = [];
      if (sized) {
        for (const [index, entry] of sized.value.entries()) {
          await setLocationStock(product._id, headOfficeId, entry.quantity, {
            size: entry.size,
            minQuantity: index === 0 ? threshold : 0,
          });
          logEntries.push({
            productId: product._id,
            branchId: headOfficeId,
            size: entry.size,
            type: 'receive',
            quantity: entry.quantity,
            source: 'create',
            sourceId: product._id,
            ref: product.sku || 'New product',
            note: 'Opening stock',
            staffId: req.user?.userId,
          });
        }
      } else {
        await setLocationStock(product._id, headOfficeId, openingStock, {
          size: '',
          minQuantity: threshold,
        });
        logEntries.push({
          productId: product._id,
          branchId: headOfficeId,
          size: '',
          type: 'receive',
          quantity: openingStock,
          source: 'create',
          sourceId: product._id,
          ref: product.sku || 'New product',
          note: 'Opening stock',
          staffId: req.user?.userId,
        });
      }

      // The opening quantity is a movement like any other: it enters the log so
      // the Movement Log shows where a brand-new product's stock came from. If
      // the log write fails, the product and its stock rows are removed again —
      // stock that exists without a ledger entry is exactly what the log is
      // meant to prevent, and the caller can simply retry the create.
      await recordMovements(logEntries);
      await reconcileProductTotals(product._id);
    } catch (error) {
      await Stock.deleteMany({ productId: product._id });
      await Product.findByIdAndDelete(product._id);
      throw error;
    }

    product = await Product.findById(product._id).populate('categoryId', CATEGORY_POPULATE);

    await logActivity({
      req,
      type: 'product.created',
      summary: `${req.user.name} created product "${product.name}"`,
      entityType: 'product',
      entityId: product._id,
      entityRef: product.sku || product.barcode,
      metadata: { name: product.name, sku: product.sku },
    });

    res.status(201).json({ product: presentProduct(product, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create product error', message: 'Failed to create product' });
  }
}

export async function updateProduct(req, res) {
  try {
    const { productId } = req.params;
    // Allowlist rather than spreading req.body: passing the raw body through
    // let a client overwrite immutable fields (_id, createdAt) or anything
    // else on the document. categoryId/sex/sizeStocks/stones/stock are handled
    // separately below — they interact with stock rows, not just fields.
    const MUTABLE_FIELDS = [
      'name', 'sku', 'barcode', 'description', 'size', 'colour', 'price', 'costPrice',
      'overheadCost', 'operatingCost', 'image', 'imageThumb', 'lowStockThreshold', 'isActive', 'taxable',
    ];
    const updates = {};
    for (const field of MUTABLE_FIELDS) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    if (!canSeeCost(req) && COST_FIELDS.some((field) => updates[field] !== undefined)) {
      res.status(403).json({
        error: 'Insufficient permissions — setting product costs requires products:cost',
      });
      return;
    }
    if (
      updates.lowStockThreshold !== undefined &&
      parseNonNegativeInteger(updates.lowStockThreshold) === null
    ) {
      res.status(400).json({ error: 'Low stock threshold must be a non-negative integer' });
      return;
    }

    // Existence first: writing stock for a product that does not exist would
    // leave an orphan Stock row behind the 404.
    const existing = await Product.findById(productId).lean();
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    const stockRows = await Stock.find({ productId: existing._id }).lean();
    const headOfficeId = await getHeadOfficeId();
    const wasSized = productIsSized(existing);

    // --- Image ---------------------------------------------------------
    // Same gate as create (type + decoded-size cap, or https URL), with two
    // edit-specific rules:
    //  - An image sent back unchanged is dropped from the update, never
    //    re-validated or rewritten. Legacy products holding a multi-MB
    //    pre-compression photo therefore stay editable; replacing the photo
    //    (the form compresses) is what shrinks them.
    //  - `image: null` (or '') clears the photo AND its thumbnail — the
    //    form's remove button. A new image without a new thumbnail clears
    //    the stale thumbnail so lists never show the old photo.
    // Clearing uses $unset via clearedFields (shared with sku/barcode).
    const clearedFields = [];
    const clearImageField = (field) => {
      delete updates[field];
      if (!clearedFields.includes(field)) clearedFields.push(field);
    };
    if (updates.image !== undefined) {
      if (updates.image === null || updates.image === '') {
        clearImageField('image');
        clearImageField('imageThumb');
      } else if (updates.image === existing.image) {
        delete updates.image;
      } else {
        const storedImage = await resolveStoredProductImage(updates.image, { field: 'image' });
        if (storedImage.error) {
          res.status(storedImage.status || 400).json({ error: storedImage.error });
          return;
        }
        updates.image = storedImage.value;
        if (updates.imageThumb === undefined) clearImageField('imageThumb');
      }
    }
    if (updates.imageThumb !== undefined) {
      if (clearedFields.includes('image')) {
        // Photo is being removed: the thumbnail goes with it, whatever
        // thumbnail value rode along (a $set + $unset of one field would
        // also be a MongoDB conflict).
        delete updates.imageThumb;
      } else if (updates.imageThumb === null || updates.imageThumb === '') {
        clearImageField('imageThumb');
      } else if (updates.imageThumb === existing.imageThumb && updates.image === undefined) {
        delete updates.imageThumb;
      } else {
        const storedThumb = await resolveStoredProductImage(updates.imageThumb, {
          field: 'imageThumb',
          maxBytes: PRODUCT_IMAGE_THUMB_MAX_BYTES,
        });
        if (storedThumb.error) {
          res.status(storedThumb.status || 400).json({ error: storedThumb.error });
          return;
        }
        if (!updates.image && !existing.image) {
          res.status(400).json({ error: 'Product imageThumb needs a product image to go with it' });
          return;
        }
        updates.imageThumb = storedThumb.value;
      }
    }

    // --- Category / size mode -------------------------------------------
    const categoryProvided = req.body.categoryId !== undefined;
    const targetCategoryId = categoryProvided
      ? (req.body.categoryId === null || req.body.categoryId === '' ? null : req.body.categoryId)
      : (existing.categoryId || null);
    const categoryChanged =
      String(targetCategoryId || '') !== String(existing.categoryId || '');

    // The product must end up in a subcategory: clearing the category,
    // moving to a parent category, and leaving a legacy product in a
    // parent category (or with no category) are all rejected until a
    // subcategory is chosen. Unrelated edits to such a legacy product
    // therefore cannot save either — deliberately not grandfathered, so
    // the catalogue converges on parent › subcategory. Stock endpoints
    // and sales do not pass through here and keep working meanwhile.
    if (!targetCategoryId) {
      res.status(400).json({ error: NO_CATEGORY_ERROR });
      return;
    }
    const loaded = await loadCategoryForProduct(targetCategoryId);
    if (loaded.error) {
      res.status(400).json({ error: loaded.error });
      return;
    }
    const effective = loaded.effective;

    // A sized product sitting in a non-size category (created before
    // categories drove sizing) keeps working as sized while its category
    // is unchanged; moving it to another non-size category is a
    // sized→unsized conversion and goes through the guard below.
    const legacySized = wasSized && !effective.requiresSize && !categoryChanged;
    const sizedMode = effective.requiresSize || legacySized;
    const profile = effective.requiresSize
      ? effective.sizeProfile
      : (existing.sex ? 'ring' : 'custom');

    // --- Stones -------------------------------------------------------
    // Mirrors the size rules: enabled stones are rejected in a
    // non-stone category, and moving a product with stones recorded
    // into one is blocked (409, like sized stock) until the stones
    // are explicitly turned off — never silently stripped. Sending
    // all-disabled stones is the explicit clear. Omitting stones on
    // an unchanged-category edit leaves the stored value standing,
    // even if the category rule was turned off around it (legacy).
    if (req.body.stones !== undefined) {
      const normalizedStones = validateStonesForCategory(req.body.stones, loaded.hasStones);
      if (normalizedStones.error) {
        res.status(400).json({ error: normalizedStones.error });
        return;
      }
      updates.stones = normalizedStones.value;
    } else if (categoryChanged && !loaded.hasStones && stonesHaveEnabled(existing.stones)) {
      res.status(409).json({
        error: 'Cannot move this product to a category without stones while it has ' +
          'stones recorded — turn its main/side stones off first, or choose a ' +
          'category with stones enabled',
      });
      return;
    }

    const sexProvided = req.body.sex !== undefined;
    const sizeStocksProvided = req.body.sizeStocks !== undefined;
    const stockProvided = req.body.stock !== undefined;

    // Plan the stock write; executed after the document update so the
    // stock service's size guard sees the product's new shape.
    let stockPlan = null; // { kind: 'sized'|'convert-to-sized'|'unsized', ... }

    if (sizedMode) {
      const sexChanged = sexProvided &&
        normalizeSex(req.body.sex) !== normalizeSex(existing.sex);
      if (normalizeSex(req.body.sex) === null && sexProvided) {
        res.status(400).json({ error: 'Sex must be female or male' });
        return;
      }
      const sizeStocksRequired = categoryChanged || !wasSized || sexChanged;
      if (!sizeStocksProvided && sizeStocksRequired) {
        res.status(400).json({
          error: 'This category requires sizes — provide sizeStocks with the ' +
            'head-office quantity for each size',
        });
        return;
      }
      if (!sizeStocksProvided && stockProvided) {
        res.status(400).json({
          error: 'This product is stocked per size — provide sizeStocks ' +
            '(head-office quantity per size) instead of a single stock figure',
        });
        return;
      }

      if (sizeStocksProvided) {
        // Clearing sizes on a legacy sized product converts it back to
        // unsized, guarded by the same no-stock rule as a category move.
        if (legacySized && Array.isArray(req.body.sizeStocks) && req.body.sizeStocks.length === 0) {
          const sizedUnits = stockRows
            .filter((row) => normalizeStockSize(row.size) !== '')
            .reduce((sum, row) => sum + (row.quantity || 0), 0);
          if (sizedUnits > 0) {
            res.status(409).json({
              error: `Cannot remove sizes while ${sizedUnits} unit(s) of sized stock ` +
                'exist — sell, transfer or adjust them to zero first',
            });
            return;
          }
          updates.sex = '';
          updates.sizeStocks = [];
          if (req.body.size === undefined) updates.size = '';
          stockPlan = { kind: 'unsized', fromSized: true };
        } else {
          const sexForSizes = sexProvided
            ? req.body.sex
            : (profile === 'ring' ? existing.sex : '');
          const normalized = normalizeSizeStocks({
            profile, sex: sexForSizes, sizeStocks: req.body.sizeStocks,
          });
          if (normalized.error) {
            res.status(400).json({ error: normalized.error });
            return;
          }
          if (normalized.value.length === 0) {
            res.status(400).json({
              error: 'This category requires sizes — provide at least one size in sizeStocks',
            });
            return;
          }

          if (!wasSized) {
            // Unsized → sized conversion is only safe when every unit
            // already sits unsized at head office and the new size
            // split accounts for exactly those units. Anything else
            // would invent or destroy stock, so the user reshapes
            // stock first (adjust/transfer), then converts.
            const straySized = stockRows.filter(
              (row) => normalizeStockSize(row.size) !== '' && (row.quantity || 0) > 0
            );
            const hqUnsizedRow = stockRows.find(
              (row) => normalizeStockSize(row.size) === '' &&
                String(row.branchId) === String(headOfficeId)
            );
            const branchUnits = stockRows
              .filter((row) => String(row.branchId) !== String(headOfficeId))
              .reduce((sum, row) => sum + (row.quantity || 0), 0);
            const hqQuantity = hqUnsizedRow
              ? (hqUnsizedRow.quantity || 0)
              : stockRows.length === 0
                ? (existing.stock || 0)
                : 0;
            if (straySized.length > 0 || branchUnits > 0 || hqQuantity !== normalized.total) {
              res.status(409).json({
                error: 'Cannot convert to per-size stock yet: head office holds ' +
                  `${hqQuantity} unsized unit(s), other branches hold ${branchUnits}, ` +
                  `and the size quantities sum to ${normalized.total}. Adjust/transfer ` +
                  'stock so all units are at head office and the size total matches, then retry.',
              });
              return;
            }
            stockPlan = {
              kind: 'convert-to-sized',
              sizes: normalized.value,
              hqUnsizedRow: hqUnsizedRow || null,
              hqQuantity,
            };
          } else {
            // Sized → sized: sizeStocks are head-office TARGETS per
            // size. Removing a size is only allowed once it holds no
            // stock anywhere — never silently destroy units.
            const unsizedUnits = stockRows
              .filter((row) => normalizeStockSize(row.size) === '')
              .reduce((sum, row) => sum + (row.quantity || 0), 0);
            if (unsizedUnits > 0) {
              res.status(409).json({
                error: `This product holds ${unsizedUnits} unsized unit(s) alongside its ` +
                  'sizes — adjust them into sizes before editing per-size quantities',
              });
              return;
            }
            const newSizes = new Set(normalized.value.map((entry) => entry.size));
            const removedSizes = knownSizes(existing, stockRows)
              .filter((size) => !newSizes.has(size));
            for (const removed of removedSizes) {
              const units = stockRows
                .filter((row) => normalizeStockSize(row.size) === removed)
                .reduce((sum, row) => sum + (row.quantity || 0), 0);
              if (units > 0) {
                res.status(409).json({
                  error: `Cannot remove size ${removed} while it holds ${units} unit(s) — ` +
                    'sell, transfer or adjust it to zero first',
                });
                return;
              }
            }
            stockPlan = { kind: 'sized', sizes: normalized.value, removedSizes };
          }

          updates.sex = normalized.sex;
          // Provisional cache (head-office targets); reconciliation
          // after the stock write replaces quantities with the
          // company-wide per-size sums.
          updates.sizeStocks = normalized.value;
          updates.size = formatSizeLabel(normalized.sex, normalized.value, updates.size);
        }
      }
    } else {
      // Unsized target category.
      if (sizeStocksProvided) {
        if (!Array.isArray(req.body.sizeStocks)) {
          res.status(400).json({ error: 'sizeStocks must be an array' });
          return;
        }
        if (req.body.sizeStocks.length > 0) {
          res.status(400).json({
            error: 'This category does not require sizes — sizeStocks must be empty. ' +
              'Choose a size category to stock this product per size.',
          });
          return;
        }
      }
      if (sexProvided) {
        const normalizedSex = normalizeSex(req.body.sex);
        if (normalizedSex === null) {
          res.status(400).json({ error: 'Sex must be female or male' });
          return;
        }
        if (normalizedSex) {
          res.status(400).json({
            error: 'Sex only applies to ring-size products — choose a ring category or clear it',
          });
          return;
        }
      }

      if (wasSized) {
        // Sized → unsized: only once no sized stock exists anywhere.
        const sizedUnits = stockRows
          .filter((row) => normalizeStockSize(row.size) !== '')
          .reduce((sum, row) => sum + (row.quantity || 0), 0);
        if (sizedUnits > 0) {
          res.status(409).json({
            error: `Cannot move this product to a non-size category while ${sizedUnits} ` +
              'unit(s) of sized stock exist — sell, transfer or adjust them to zero first',
          });
          return;
        }
        updates.sex = '';
        updates.sizeStocks = [];
        if (req.body.size === undefined) updates.size = '';
        stockPlan = { kind: 'unsized', fromSized: true };
      } else if (stockProvided) {
        stockPlan = { kind: 'unsized', fromSized: false };
      }
      // Normalise stray sex/sizeStocks on plain unsized edits.
      if (!wasSized && sexProvided) updates.sex = '';
      if (!wasSized && sizeStocksProvided) updates.sizeStocks = [];
    }

    // Unsized stock target (head-office absolute figure, as before).
    let requestedStock;
    if (stockPlan?.kind === 'unsized' && stockProvided) {
      requestedStock = parseNonNegativeInteger(req.body.stock);
      if (requestedStock === null) {
        res.status(400).json({ error: 'Stock must be a non-negative integer' });
        return;
      }
    }

    if (categoryProvided) {
      updates.categoryId = targetCategoryId;
    }

    if (Object.keys(updates).length === 0 && clearedFields.length === 0 && !stockPlan) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    // SKU/barcode: normalise (blank clears the code), validate format, and
    // reject a code another product already holds with a friendly 409.
    // Clearing uses $unset, not $set:'' — an empty string would collide
    // under the sparse unique index with every other cleared product.
    // (clearedFields is declared with the image handling above.)
    for (const field of ['sku', 'barcode']) {
      if (updates[field] !== undefined) {
        const clean = normalizeCode(updates[field]);
        if (clean === undefined) {
          delete updates[field];
          clearedFields.push(field);
        } else {
          updates[field] = clean;
        }
      }
    }
    const formatError = skuFormatError(updates.sku) || barcodeFormatError(updates.barcode);
    if (formatError) {
      res.status(400).json({ error: formatError });
      return;
    }
    const clash = await findCodeClash(
      { sku: updates.sku, barcode: updates.barcode },
      productId
    );
    if (clash) {
      res.status(409).json({ error: clash });
      return;
    }

    if (Object.keys(updates).length > 0 || clearedFields.length > 0) {
      try {
        await Product.findByIdAndUpdate(
          { _id: productId },
          {
            ...(Object.keys(updates).length > 0 ? { $set: updates } : {}),
            ...(clearedFields.length > 0
              ? { $unset: Object.fromEntries(clearedFields.map((field) => [field, 1])) }
              : {}),
          },
          { runValidators: true }
        );
      } catch (error) {
        const duplicate = duplicateCodeMessage(error);
        if (duplicate) {
          res.status(409).json({ error: duplicate });
          return;
        }
        throw error;
      }
    }

    if (stockPlan) {
      // Snapshot for rollback: if the movement log write fails, stock
      // and the product's size shape go back where they were rather
      // than leaving unlogged stock behind.
      const snapshot = {
        categoryId: existing.categoryId || null,
        sex: existing.sex || '',
        sizeStocks: existing.sizeStocks || [],
        size: existing.size || '',
        stones: presentStones(existing.stones),
      };
      const hqBefore = new Map(
        stockRows
          .filter((row) => String(row.branchId) === String(headOfficeId))
          .map((row) => [normalizeStockSize(row.size), row.quantity || 0])
      );

      try {
        const logEntries = [];

        if (stockPlan.kind === 'sized' || stockPlan.kind === 'convert-to-sized') {
          if (stockPlan.kind === 'sized') {
            // Removed sizes hold zero everywhere (guarded above); drop
            // their rows so the size stops being known.
            if (stockPlan.removedSizes.length > 0) {
              await Stock.deleteMany({
                productId: existing._id,
                size: { $in: stockPlan.removedSizes },
              });
            }
          } else if (stockPlan.hqUnsizedRow) {
            await Stock.deleteOne({ _id: stockPlan.hqUnsizedRow._id });
            if (stockPlan.hqQuantity > 0) {
              logEntries.push({
                productId,
                branchId: headOfficeId,
                size: '',
                type: 'correction',
                quantity: -stockPlan.hqQuantity,
                source: 'adjust',
                sourceId: productId,
                ref: 'Product edit',
                note: 'Converted unsized head-office stock to per-size rows',
                staffId: req.user?.userId,
              });
            }
          }

          for (const [index, entry] of stockPlan.sizes.entries()) {
            const before = stockPlan.kind === 'convert-to-sized'
              ? 0
              : (hqBefore.get(entry.size) ?? 0);
            await setLocationStock(productId, headOfficeId, entry.quantity, {
              size: entry.size,
              // A brand-new size row starts with no shelf target, except
              // a conversion's first row inherits the threshold so the
              // branch target survives the reshuffle.
              ...(stockPlan.kind === 'convert-to-sized' && index === 0
                ? { minQuantity: existing.lowStockThreshold ?? 0 }
                : {}),
            });
            const delta = entry.quantity - before;
            if (delta !== 0) {
              logEntries.push({
                productId,
                branchId: headOfficeId,
                size: entry.size,
                type: 'correction',
                quantity: delta,
                source: 'adjust',
                sourceId: productId,
                ref: 'Product edit',
                note: stockPlan.kind === 'convert-to-sized'
                  ? 'Converted unsized head-office stock to per-size rows'
                  : `Size ${entry.size} head-office stock set from ${before} to ${entry.quantity} via product edit`,
                staffId: req.user?.userId,
              });
            }
          }
        } else {
          // Unsized: the edit form's stock box is an absolute head-office
          // figure; other locations are untouched. After a sized→unsized
          // conversion with no stock figure, HQ starts at zero.
          if (stockPlan.fromSized) {
            await Stock.deleteMany({
              productId: existing._id,
              size: { $ne: '' },
            });
          }
          // Any pre-existing unsized HQ units (a mismatch shape) are
          // preserved unless the caller explicitly sets a new figure —
          // conversion must never silently destroy stock.
          const before = hqBefore.get('') ?? 0;
          const target = requestedStock ?? before;
          if (stockPlan.fromSized || requestedStock !== undefined) {
            await setLocationStock(productId, headOfficeId, target, { size: '' });
            const delta = target - before;
            if (delta !== 0) {
              logEntries.push({
                productId,
                branchId: headOfficeId,
                size: '',
                type: 'correction',
                quantity: delta,
                source: 'adjust',
                sourceId: productId,
                ref: 'Product edit',
                note: `Stock set from ${before} to ${target} via product edit`,
                staffId: req.user?.userId,
              });
            }
          }
        }

        await recordMovements(logEntries);
        await reconcileProductTotals(productId);
      } catch (error) {
        // Best-effort rollback of rows + size shape, then surface.
        try {
          await Stock.deleteMany({ productId: existing._id, branchId: headOfficeId });
          for (const row of stockRows.filter(
            (r) => String(r.branchId) === String(headOfficeId)
          )) {
            await Stock.create({
              productId: existing._id,
              branchId: headOfficeId,
              size: normalizeStockSize(row.size),
              quantity: row.quantity || 0,
              minQuantity: row.minQuantity ?? 0,
            });
          }
          // Removed-size zero rows at other branches are not restored:
          // they held nothing and reappear if the size is re-added.
          await Product.findByIdAndUpdate(
            { _id: productId },
            {
              $set: {
                sex: snapshot.sex,
                sizeStocks: snapshot.sizeStocks,
                size: snapshot.size,
                stones: snapshot.stones,
                ...(snapshot.categoryId ? { categoryId: snapshot.categoryId } : {}),
              },
              ...(snapshot.categoryId ? {} : { $unset: { categoryId: 1 } }),
            }
          );
          await reconcileProductTotals(productId);
        } catch (rollbackError) {
          console.error(
            `❌ Product edit rollback failed for ${productId}: ${rollbackError.message}`
          );
        }
        throw error;
      }
    }

    const product = await Product.findById(productId).populate('categoryId', CATEGORY_POPULATE);

    await logActivity({
      req,
      type: 'product.updated',
      summary: `${req.user.name} edited product "${product.name}"`,
      entityType: 'product',
      entityId: product._id,
      entityRef: product.sku || product.barcode,
      metadata: { name: product.name, sku: product.sku },
    });

    res.json({ product: presentProduct(product, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update product error', message: 'Failed to update product' });
  }
}

export async function deleteProduct(req, res) {
  try {
    const { productId } = req.params;

    const product = await Product.findById(productId);
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // Hard delete stays, but the units it removes enter the Movement Log
    // first — one correction row per location+size holding stock — so the
    // ledger can answer where they went after the product is gone. Logging
    // happens while the product still exists so entries carry its real
    // name, and a log failure aborts the delete rather than removing
    // stock silently.
    const stockRows = await Stock.find({ productId: product._id })
      .select('branchId size quantity')
      .lean();
    await recordMovements(
      stockRows
        .filter((row) => row.quantity > 0)
        .map((row) => ({
          productId: product._id,
          branchId: row.branchId,
          size: normalizeStockSize(row.size),
          type: 'correction',
          quantity: -row.quantity,
          source: 'adjust',
          sourceId: product._id,
          ref: 'Product deleted',
          note: `Removed on product deletion (${product.name})`,
          staffId: req.user?.userId,
        }))
    );

    await Product.findByIdAndDelete(product._id);

    // Per-location/size rows are the source of truth; leaving them behind
    // would resurrect the product's stock if the same id were ever reused.
    await Stock.deleteMany({ productId: product._id });

    await logActivity({
      req,
      type: 'product.deleted',
      summary: `${req.user.name} deleted product "${product.name}"`,
      entityType: 'product',
      entityId: product._id,
      entityRef: product.sku || product.barcode,
      metadata: { name: product.name, sku: product.sku },
    });

    res.json({ message: 'Product deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete product error', message: 'Failed to delete product' });
  }
}

/** Maps a product's location/size rows into the API breakdown shape. */
function toStockBreakdown(stockLevels) {
  const total = stockLevels.reduce((sum, level) => sum + level.quantity, 0);
  return {
    stockLevels: stockLevels.map((level) => ({
      id: String(level._id),
      branchId: level.branchId?._id ? String(level.branchId._id) : level.branchId,
      branchName: level.branchId?.name,
      branchType: level.branchId?.type,
      size: normalizeStockSize(level.size),
      quantity: level.quantity,
      minQuantity: level.minQuantity ?? 0,
      updatedAt: level.updatedAt,
    })),
    total,
  };
}

/** Filename-safe store slug; never empty, so the download name stays readable. */
function slugifyStoreName(name) {
  const slug = String(name || '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return slug || 'store';
}

/**
 * Excel sheet names cannot contain []:*?/\ , cannot exceed 31 characters,
 * and must be unique within a workbook. Two stores can share a display
 * name, so collisions get a numeric suffix instead of an ExcelJS throw
 * that would fail the whole export.
 */
function sheetNameForStore(store, usedNames) {
  const label = store.type === 'head_office' ? `${store.name} (HQ)` : store.name;
  const base = String(label || 'Store').replace(/[\[\]:*?/\\]/g, '-').trim() || 'Store';
  let candidate = base.slice(0, 31);
  for (let suffix = 2; usedNames.has(candidate.toLowerCase()); suffix += 1) {
    const tail = ` (${suffix})`;
    candidate = `${base.slice(0, 31 - tail.length)}${tail}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * One store's inventory list: "Product Name", "Product Code", "Size",
 * "Qty" — one row per product+size at this store (a sized product gets a
 * row per known size, 0 where the store holds none; an unsized product
 * one row with a blank Size). Qty is a real number so the sheet can be
 * summed/filtered.
 */
function addInventorySheet(workbook, sheetName, products, stockByProduct) {
  const worksheet = workbook.addWorksheet(sheetName);

  worksheet.columns = [
    { header: 'Product Name', key: 'name', width: 42 },
    { header: 'Product Code', key: 'code', width: 22 },
    { header: 'Size', key: 'size', width: 12 },
    { header: 'Qty', key: 'qty', width: 12 },
  ];

  const headerRow = worksheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF334155' },
  };
  headerRow.alignment = { vertical: 'middle' };
  headerRow.height = 20;

  const rows = [];
  for (const product of products) {
    const bySize = stockByProduct.get(String(product._id)) || new Map();
    const sizes = knownSizes(product, [...bySize.keys()].map((size) => ({ size })));
    if (sizes.length === 0) {
      const qty = [...bySize.values()].reduce((sum, value) => sum + value, 0);
      rows.push({ name: product.name, code: product.sku || product.barcode || '', size: '', qty });
    } else {
      for (const size of sizes) {
        rows.push({
          name: product.name,
          code: product.sku || product.barcode || '',
          size,
          qty: bySize.get(size) ?? 0,
        });
      }
      // Stray unsized units beside sized rows (a mismatch state the boot
      // migration logs) still belong on the count sheet.
      if ((bySize.get('') || 0) > 0) {
        rows.push({
          name: product.name,
          code: product.sku || product.barcode || '',
          size: '',
          qty: bySize.get(''),
        });
      }
    }
  }

  // Keep the header visible while scrolling a long list, and let the
  // reader filter/sort without disturbing the exported order.
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: 4 },
  };
  worksheet.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  worksheet.printTitlesRow = '1:1';

  for (const entry of rows) {
    const qty = Number(entry.qty ?? 0);
    const row = worksheet.addRow({
      name: entry.name,
      code: entry.code,
      size: entry.size,
      qty: Number.isFinite(qty) ? qty : 0,
    });
    // Codes and sizes are identifiers, not numbers: text format preserves
    // leading zeros instead of Excel reinterpreting "00123" as 123.
    row.getCell('code').numFmt = '@';
    row.getCell('size').numFmt = '@';
    row.getCell('qty').numFmt = '0';
    row.getCell('qty').alignment = { horizontal: 'right' };
  }

  return worksheet;
}

/** Groups stock rows into productId → (size → qty) for the export. */
function stockMapByProduct(stockRows) {
  const byProduct = new Map();
  for (const row of stockRows) {
    const key = String(row.productId);
    if (!byProduct.has(key)) byProduct.set(key, new Map());
    const bySize = byProduct.get(key);
    const size = normalizeStockSize(row.size);
    bySize.set(size, (bySize.get(size) || 0) + (row.quantity || 0));
  }
  return byProduct;
}

/**
 * Export the inventory list for one store/branch as an XLSX file:
 * GET /api/products/export/inventory?branchId=<branch id>
 *
 * `branchId=all` exports every store (head office first) as one sheet
 * per store in a single workbook; each sheet keeps the same four
 * columns. Quantities are that store's own branch stock per size, never
 * the company-wide total.
 */
export async function exportInventoryXlsx(req, res) {
  try {
    const { branchId } = req.query;

    if (!branchId || typeof branchId !== 'string' || branchId.trim() === '') {
      res.status(400).json({
        error: 'branchId is required — select a store to export its inventory list',
      });
      return;
    }

    // All products, sorted by name the way a person reads a list
    // (case-insensitive, numeric-aware) rather than Mongo's byte order.
    const products = await Product.find().select('name sku barcode sizeStocks').lean();
    products.sort((a, b) =>
      String(a.name).localeCompare(String(b.name), undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'POS App';
    workbook.created = new Date();

    const dateStr = new Date().toISOString().slice(0, 10);
    let fileName;

    if (branchId === 'all') {
      const branches = await Branch.find().select('name type').lean();
      if (branches.length === 0) {
        res.status(404).json({ error: 'No stores found to export' });
        return;
      }
      // Head office first, then the other stores by name.
      branches.sort((a, b) => {
        if ((a.type === 'head_office') !== (b.type === 'head_office')) {
          return a.type === 'head_office' ? -1 : 1;
        }
        return String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
      });

      const stockRows = await Stock.find({
        branchId: { $in: branches.map((branch) => branch._id) },
      }).select('productId branchId size quantity').lean();
      const stockByBranch = new Map(branches.map((branch) => [String(branch._id), []]));
      for (const row of stockRows) {
        stockByBranch.get(String(row.branchId))?.push(row);
      }

      const usedSheetNames = new Set();
      for (const branch of branches) {
        addInventorySheet(
          workbook,
          sheetNameForStore(branch, usedSheetNames),
          products,
          stockMapByProduct(stockByBranch.get(String(branch._id)) ?? [])
        );
      }
      fileName = `inventory-all-stores-${dateStr}.xlsx`;
    } else {
      // A malformed id is a client error with a plain-English reason,
      // not a CastError leaking the internal field name.
      if (!OBJECT_ID_RE.test(branchId)) {
        res.status(400).json({
          error: 'Invalid branchId — select a store from the list and try again',
        });
        return;
      }

      const branch = await Branch.findById(branchId).select('name type').lean();
      if (!branch) {
        res.status(404).json({
          error: 'Store not found — it may have been deleted. Refresh and select another store',
        });
        return;
      }

      const stockRows = await Stock.find({ branchId: branch._id })
        .select('productId size quantity')
        .lean();

      addInventorySheet(
        workbook,
        sheetNameForStore(branch, new Set()),
        products,
        stockMapByProduct(stockRows)
      );
      fileName = `inventory-${slugifyStoreName(branch.name)}-${dateStr}.xlsx`;
    }

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'no-store');

    const buffer = await workbook.xlsx.writeBuffer();
    res.send(buffer);
  } catch (error) {
    respondWithError(res, error, {
      context: 'Export inventory XLSX error',
      message: 'Failed to export inventory',
    });
  }
}

/**
 * The Movement Log: every recorded stock change, newest first.
 *
 * The source of truth for the Inventory screen's Movement Log tab and the
 * Stock History panel. Entries are one per location+size per movement, so
 * a transfer surfaces as an out row and an in row sharing a ref. Filters
 * are optional and composable (including `size`); without one it returns
 * the latest movements across the whole business.
 */
export async function getMovements(req, res) {
  try {
    const { productId, branchId, type, size, startDate, endDate, limit } = req.query;
    const movements = await getStockMovements({
      productId,
      branchId: scopedBranchId(req) || branchId,
      type,
      // Only pass size when the caller actually filtered by it: absent
      // means all sizes, '' means unsized movements.
      ...(size !== undefined ? { size } : {}),
      startDate,
      endDate,
      limit,
    });
    res.json({ movements });
  } catch (error) {
    respondWithError(res, error, { context: 'Get movements error', message: 'Failed to get movements' });
  }
}

/** Per-location, per-size breakdown of where a product's stock is held. */
export async function getProductStock(req, res) {
  try {
    const { productId } = req.params;

    const product = await Product.findById(productId).select('name sku').lean();
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const levels = await getProductStockLevels(productId);
    const ownBranchId = scopedBranchId(req);
    // `transfers:request` holders may see every location's units (that is
    // how they know where to ask); other branch-scoped callers only theirs.
    const canSeeOtherBranches = (req.user?.permissions || []).includes('transfers:request');
    const visible = ownBranchId && !canSeeOtherBranches
      ? levels.filter((level) => String(level.branchId?._id ?? level.branchId) === ownBranchId)
      : levels;
    res.json(toStockBreakdown(visible));
  } catch (error) {
    respondWithError(res, error, { context: 'Get product stock error', message: 'Failed to get product stock' });
  }
}

/**
 * Sets the minimum/target stock level for one product at one location
 * (one size row for a sized product — `size` in the body).
 *
 * A separate responsibility from moving units: a store can plan a shelf (say
 * "keep 40 phone cases at Accra Mall") before the first units ever arrive.
 * Upserts so a target can be set on a branch holding zero stock.
 */
export async function setProductStockTarget(req, res) {
  try {
    const { productId, branchId } = req.params;
    const { minQuantity } = req.body;
    const size = normalizeStockSize(req.body.size);

    if (minQuantity === undefined) {
      res.status(400).json({ error: 'minQuantity is required' });
      return;
    }
    const safe = parseNonNegativeInteger(minQuantity);
    if (safe === null) {
      res.status(400).json({ error: 'minQuantity must be a non-negative integer' });
      return;
    }

    const [product, branch] = await Promise.all([
      Product.findById(productId).select('name sku sizeStocks').lean(),
      Branch.findById(branchId).select('_id').lean(),
    ]);
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    if (!branch) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }
    const sizeError = await sizeEndpointError(product, size);
    if (sizeError) {
      res.status(400).json({ error: sizeError });
      return;
    }

    await Stock.findOneAndUpdate(
      { productId, branchId, size },
      { $set: { minQuantity: safe }, $setOnInsert: { quantity: 0 } },
      { upsert: true, new: true }
    );

    // A target-only write moves no units, but it is still a stock-row write
    // outside the stock service, so reconcile the denormalised caches from
    // the branch rows to keep Product.stock/sizeStocks honest.
    await reconcileProductStock(productId);

    res.json(toStockBreakdown(await getProductStockLevels(productId)));
  } catch (error) {
    respondWithError(res, error, { context: 'Set stock target error', message: 'Failed to set stock target' });
  }
}

/**
 * Why stock is being received (Inventory → Add Stock). Each reason maps onto
 * an existing Movement Log type — deliveries and opening stock are receives,
 * found stock is a correction — and names the log entry's ref, so the log
 * says where the units came from instead of a bare "Manual adjustment".
 */
const RECEIVE_REASONS = {
  supplier_delivery: { logType: 'receive', ref: 'Supplier delivery' },
  opening_stock: { logType: 'receive', ref: 'Opening stock' },
  correction: { logType: 'correction', ref: 'Count correction' },
};

export async function adjustStock(req, res) {
  try {
    const { productId } = req.params;
    const { type, branchId, reason, note: rawNote } = req.body;
    // `adjustment` is the established field; `quantity` is accepted as an
    // alias for receive-style callers.
    const adjustment = req.body.adjustment !== undefined
      ? req.body.adjustment
      : req.body.quantity;
    const size = normalizeStockSize(req.body.size);

    if (adjustment === undefined) {
      res.status(400).json({ error: 'Adjustment amount required' });
      return;
    }

    if (type !== undefined && type !== 'set' && type !== 'adjust') {
      res.status(400).json({ error: "type must be 'set' or 'adjust'" });
      return;
    }

    // Optional free-text note for the Movement Log (supplier name, delivery
    // ref, …). Bounded so the log stays a log, not a document store.
    let userNote;
    if (rawNote !== undefined && rawNote !== null && rawNote !== '') {
      if (typeof rawNote !== 'string' || rawNote.trim().length > 500) {
        res.status(400).json({ error: 'Note must be text of at most 500 characters' });
        return;
      }
      userNote = rawNote.trim() || undefined;
    }

    if (reason !== undefined && !Object.hasOwn(RECEIVE_REASONS, reason)) {
      res.status(400).json({
        error: `reason must be one of: ${Object.keys(RECEIVE_REASONS).join(', ')}`,
      });
      return;
    }

    // Whole units only. `set` takes an absolute level (zero is a real count);
    // `adjust` takes a signed delta, where zero would be a no-op write.
    const amount = type === 'set'
      ? parseNonNegativeInteger(adjustment)
      : parseInteger(adjustment);
    if (amount === null || (type !== 'set' && amount === 0)) {
      res.status(400).json({
        error: type === 'set'
          ? 'Adjustment must be a non-negative integer'
          : 'Adjustment must be a non-zero integer',
      });
      return;
    }

    // A receive reason only describes units coming in. Accepting one on a
    // write-off or an absolute count would let the log claim a delivery
    // that never happened.
    if (reason !== undefined && (type === 'set' || amount <= 0)) {
      res.status(400).json({ error: 'reason only applies when adding stock' });
      return;
    }

    const product = await Product.findById({ _id: productId });
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // Sized products adjust per size: the size must be named and known.
    // Unsized products reject a size rather than spawning a sized row.
    const sizeError = await sizeEndpointError(product, size);
    if (sizeError) {
      res.status(400).json({ error: sizeError });
      return;
    }

    // Defaults to the head office so every existing caller keeps working
    // without naming a location. A named location must exist — adjusting
    // stock at a phantom branch would strand units nobody can reach.
    const targetBranchId = branchId || (await getHeadOfficeId());
    if (branchId) {
      const branch = await Branch.findById(branchId).select('_id').lean();
      if (!branch) {
        res.status(404).json({ error: 'Branch not found' });
        return;
      }
    }

    // The Movement Log records the delta actually applied, so the before
    // quantity is captured for corrections and for clamping write-offs.
    const before = await getLocationStock(productId, targetBranchId, size);
    let delta = 0;

    if (type === 'set') {
      await setLocationStock(productId, targetBranchId, amount, { size });
      delta = amount - before;
    } else {
      try {
        await adjustLocationStock(productId, targetBranchId, amount, { size });
        delta = amount;
      } catch (error) {
        if (!(error instanceof InsufficientStockError)) throw error;
        // Preserves the long-standing behaviour of the stock screen: writing
        // off more than you hold lands on zero rather than erroring out. The
        // order path uses the throwing variant instead, because a sale must
        // not silently oversell.
        await setLocationStock(productId, targetBranchId, 0, { size });
        delta = -before;
      }
    }

    // A zero delta is a no-op and would only clutter the log.
    if (delta !== 0) {
      const receiveReason = reason !== undefined ? RECEIVE_REASONS[reason] : undefined;
      const logType = receiveReason
        ? receiveReason.logType
        : type === 'set' ? 'correction' : (amount > 0 ? 'receive' : 'damage');
      const defaultNote = type === 'set'
        ? `Count correction from ${before} to ${amount}${size ? ` (size ${size})` : ''}`
        : receiveReason
          ? `${receiveReason.ref} +${amount}${size ? ` (size ${size})` : ''}`
          : (amount > 0 ? `Restocked +${amount}` : `Written off ${Math.abs(amount)}`);
      try {
        await recordMovements([{
          productId,
          branchId: targetBranchId,
          size,
          type: logType,
          quantity: delta,
          source: 'adjust',
          sourceId: product._id,
          ref: receiveReason ? receiveReason.ref : 'Manual adjustment',
          // The caller's note (e.g. "Dangote truck, waybill 123") is the
          // useful detail; the generated note is only the fallback.
          note: userNote ?? defaultNote,
          staffId: req.user?.userId,
        }]);
      } catch (error) {
        // No unlogged stock writes: put the shelf back where it was.
        await setLocationStock(productId, targetBranchId, before, { size });
        throw error;
      }
    }

    const updated = await Product.findById(productId).populate('categoryId', CATEGORY_POPULATE);

    if (delta !== 0) {
      const received = type !== 'set' && amount > 0;
      await logActivity({
        req,
        branchId: targetBranchId,
        type: received ? 'stock.received' : 'stock.adjusted',
        summary: received
          ? `${req.user.name} received ${delta} x "${product.name}" into stock`
          : `${req.user.name} adjusted stock of "${product.name}" by ${delta}`,
        entityType: 'product',
        entityId: product._id,
        entityRef: product.sku || product.barcode,
        metadata: { name: product.name, delta, size: size || undefined, reason },
      });
    }

    res.json({ product: presentProduct(updated, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Adjust stock error', message: 'Failed to adjust stock' });
  }
}

// --- Categories -----------------------------------------------------------

function parseBooleanField(value) {
  if (value === true || value === 'true' || value === 1) return true;
  if (value === false || value === 'false' || value === 0) return false;
  return null;
}

/**
 * Normalises category fields from a create/update body.
 * requiresSize/sizeProfile are kept consistent as a pair:
 *  - requiresSize false forces sizeProfile 'none';
 *  - requiresSize true needs profile 'ring'|'custom' (defaults to the
 *    existing profile, else 'custom');
 *  - sending only sizeProfile 'ring'/'custom' implies requiresSize true,
 *    sending 'none' implies false.
 * Returns { fields } (only provided/derived fields) or { error }.
 */
function normalizeCategoryFields(body, existing = null) {
  const fields = {};

  if (body.name !== undefined) {
    const name = String(body.name ?? '').trim();
    if (!name) return { error: 'Name is required' };
    fields.name = name;
  }
  if (body.description !== undefined) fields.description = body.description;
  if (body.color !== undefined) fields.color = body.color;

  if (body.parentId !== undefined) {
    if (body.parentId === null || body.parentId === '') {
      fields.parentId = null;
    } else if (!OBJECT_ID_RE.test(String(body.parentId))) {
      return { error: 'Invalid parentId' };
    } else {
      fields.parentId = body.parentId;
    }
  }

  const requiresProvided = body.requiresSize !== undefined;
  const profileProvided = body.sizeProfile !== undefined;
  let profile;
  if (profileProvided) {
    profile = String(body.sizeProfile ?? '').trim().toLowerCase();
    if (!['none', 'ring', 'custom'].includes(profile)) {
      return { error: "sizeProfile must be 'none', 'ring' or 'custom'" };
    }
  }

  if (requiresProvided) {
    const requires = parseBooleanField(body.requiresSize);
    if (requires === null) return { error: 'requiresSize must be true or false' };
    fields.requiresSize = requires;
    fields.sizeProfile = !requires
      ? 'none'
      : profile && profile !== 'none'
        ? profile
        : (['ring', 'custom'].includes(existing?.sizeProfile) ? existing.sizeProfile : 'custom');
  } else if (profileProvided) {
    fields.sizeProfile = profile;
    fields.requiresSize = profile !== 'none';
  } else if (!existing) {
    fields.requiresSize = false;
    fields.sizeProfile = 'none';
  }

  // Stones are independent of sizes (Rings enables both; a pendant
  // category might enable stones only).
  if (body.hasStones !== undefined) {
    const hasStones = parseBooleanField(body.hasStones);
    if (hasStones === null) return { error: 'hasStones must be true or false' };
    fields.hasStones = hasStones;
  } else if (!existing) {
    fields.hasStones = false;
  }

  return { fields };
}

/** Parent must exist and be top-level (two levels max). Error or null. */
async function parentCategoryError(parentId, selfId) {
  if (!parentId) return null;
  if (selfId && String(parentId) === String(selfId)) {
    return 'A category cannot be its own parent';
  }
  const parent = await Category.findById(parentId).select('parentId name').lean();
  if (!parent) return 'Parent category does not exist';
  if (parent.parentId) {
    return 'Parent category is itself a subcategory — categories are two levels max';
  }
  return null;
}

export async function getCategories(req, res) {
  try {
    const categories = await Category.find().sort({ name: 1 });
    // Parent-then-children ordering: each top-level category followed by
    // its subcategories (name order within each group). Orphans whose
    // parent was deleted outside the API sort as top-level at the end.
    const byId = new Map(categories.map((category) => [String(category._id), category]));
    const topLevel = categories.filter(
      (category) => !category.parentId || !byId.has(String(category.parentId))
    );
    const childrenByParent = new Map();
    for (const category of categories) {
      if (category.parentId && byId.has(String(category.parentId))) {
        const key = String(category.parentId);
        if (!childrenByParent.has(key)) childrenByParent.set(key, []);
        childrenByParent.get(key).push(category);
      }
    }
    const ordered = [];
    for (const parent of topLevel) {
      ordered.push(parent, ...(childrenByParent.get(String(parent._id)) || []));
    }
    res.json({ categories: ordered });
  } catch (error) {
    respondWithError(res, error, { context: 'Get categories error', message: 'Failed to get categories' });
  }
}

export async function createCategory(req, res) {
  try {
    const { fields, error } = normalizeCategoryFields(req.body);
    if (error) {
      res.status(400).json({ error });
      return;
    }
    if (!fields.name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }
    const parentError = await parentCategoryError(fields.parentId, null);
    if (parentError) {
      res.status(400).json({ error: parentError });
      return;
    }

    const category = new Category({ parentId: null, ...fields });
    await category.save();

    res.status(201).json({ category });
  } catch (error) {
    respondWithError(res, error, { context: 'Create category error', message: 'Failed to create category' });
  }
}

export async function updateCategory(req, res) {
  try {
    const { categoryId } = req.params;

    const existing = await Category.findById(categoryId).lean();
    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const { fields, error } = normalizeCategoryFields(req.body, existing);
    if (error) {
      res.status(400).json({ error });
      return;
    }
    if (Object.keys(fields).length === 0) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    if (fields.parentId !== undefined) {
      const parentError = await parentCategoryError(fields.parentId, categoryId);
      if (parentError) {
        res.status(400).json({ error: parentError });
        return;
      }
      // A category with subcategories cannot itself become one (that
      // would make three levels).
      if (fields.parentId && !existing.parentId) {
        const childCount = await Category.countDocuments({ parentId: categoryId });
        if (childCount > 0) {
          res.status(409).json({
            error: 'This category has subcategories, so it cannot become a subcategory itself',
          });
          return;
        }
      }
      // Promoting a subcategory to top-level would strand its products
      // in a parent category, which products may never sit in.
      if (!fields.parentId && existing.parentId) {
        const productCount = await Product.countDocuments({ categoryId });
        if (productCount > 0) {
          res.status(409).json({
            error: `Cannot make this a top-level category while ${productCount} product(s) ` +
              'are in it — parent categories cannot hold products. Move the products to ' +
              'another subcategory first',
          });
          return;
        }
      }
    }

    // Changing the effective size requirement under existing products
    // would strand them in a shape their category forbids (unsized
    // products in a ring category, sized stock in a non-size one).
    // Block it until the products are moved/converted.
    const merged = { ...existing, ...fields };
    const [oldParent, newParent] = await Promise.all([
      existing.parentId ? Category.findById(existing.parentId).lean() : null,
      merged.parentId ? Category.findById(merged.parentId).lean() : null,
    ]);
    const beforeEffective = effectiveSizeProfile(existing, oldParent);
    const afterEffective = effectiveSizeProfile(merged, newParent);
    if (
      beforeEffective.requiresSize !== afterEffective.requiresSize ||
      beforeEffective.sizeProfile !== afterEffective.sizeProfile
    ) {
      const affectedCategoryIds = [existing._id];
      // A top-level category's own requirement is inherited by its
      // subcategories' products too — except subcategories declaring
      // their own requirement, which this change does not reach.
      if (!existing.parentId) {
        const children = await Category.find({
          parentId: existing._id,
          requiresSize: { $ne: true },
        }).select('_id').lean();
        affectedCategoryIds.push(...children.map((child) => child._id));
      }
      const productCount = await Product.countDocuments({
        categoryId: { $in: affectedCategoryIds },
      });
      if (productCount > 0) {
        res.status(409).json({
          error: `Cannot change the size requirement while ${productCount} product(s) ` +
            'use this category — move or convert those products first',
        });
        return;
      }
    }

    // Stones guard, narrower than the size one: turning stones ON
    // under existing products is safe (stones are optional per
    // product, so nothing becomes invalid), but turning them OFF
    // would strand products with stones recorded in a category that
    // forbids them. Block only that direction, and only while such
    // products exist.
    const beforeStones = effectiveHasStones(existing, oldParent);
    const afterStones = effectiveHasStones(merged, newParent);
    if (beforeStones && !afterStones) {
      const affectedCategoryIds = [existing._id];
      // As with sizes, a top-level category's rule is inherited by
      // subcategories without their own hasStones.
      if (!existing.parentId) {
        const children = await Category.find({
          parentId: existing._id,
          hasStones: { $ne: true },
        }).select('_id').lean();
        affectedCategoryIds.push(...children.map((child) => child._id));
      }
      const productCount = await Product.countDocuments({
        categoryId: { $in: affectedCategoryIds },
        $or: [
          { 'stones.mainStone.enabled': true },
          { 'stones.sideStone.enabled': true },
        ],
      });
      if (productCount > 0) {
        res.status(409).json({
          error: `Cannot turn stones off while ${productCount} product(s) in this ` +
            'category have stones recorded — turn those products\' stones off or ' +
            'move them to a category with stones first',
        });
        return;
      }
    }

    const category = await Category.findByIdAndUpdate(
      { _id: categoryId },
      { $set: fields },
      { new: true, runValidators: true }
    );

    res.json({ category });
  } catch (error) {
    respondWithError(res, error, { context: 'Update category error', message: 'Failed to update category' });
  }
}

export async function deleteCategory(req, res) {
  try {
    const { categoryId } = req.params;

    const category = await Category.findById(categoryId).lean();
    if (!category) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    const childCount = await Category.countDocuments({ parentId: categoryId });
    if (childCount > 0) {
      res.status(409).json({
        error: `Cannot delete a category with ${childCount} subcategor${childCount === 1 ? 'y' : 'ies'} — delete or move them first`,
      });
      return;
    }
    const productCount = await Product.countDocuments({ categoryId });
    if (productCount > 0) {
      res.status(409).json({
        error: `Cannot delete a category with ${productCount} product(s) — move them to another category first`,
      });
      return;
    }

    await Category.findByIdAndDelete(categoryId);

    res.json({ message: 'Category deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete category error', message: 'Failed to delete category' });
  }
}
