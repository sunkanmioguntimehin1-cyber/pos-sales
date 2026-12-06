import ExcelJS from 'exceljs';
import { Product } from '../models/product.model.js';
import { Category } from '../models/category.model.js';
import { Stock } from '../models/stock.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { generateBarcode, isEan13 } from '../utils/barcode.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { parseInteger, parseNonNegativeInteger } from '../utils/quantity.js';

/** Cost fields are visible/editable only with `products:cost`. */
const COST_FIELDS = ['costPrice', 'overheadCost', 'operatingCost'];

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

const SEX_SIZES = {
  female: ['5', '6', '7', '8', '9', '10'],
  male: ['7', '8', '9', '10', '11', '12', '13', '14', '15'],
};

function normalizeSex(value) {
  const sex = String(value ?? '').trim().toLowerCase();
  if (!sex) return '';
  if (sex === 'female' || sex === 'male') return sex;
  return null;
}

function normalizeSizeStocks(sex, sizeStocks) {
  if (sizeStocks === undefined) return { provided: false, value: undefined, total: undefined };
  if (!Array.isArray(sizeStocks)) {
    return { error: 'sizeStocks must be an array' };
  }

  const normalizedSex = normalizeSex(sex);
  if (!normalizedSex) {
    return { error: 'Select Male or Female before setting per-size quantities' };
  }

  const allowed = new Set(SEX_SIZES[normalizedSex]);
  const seen = new Set();
  const cleaned = [];

  for (const entry of sizeStocks) {
    const size = String(entry?.size ?? '').trim();
    const quantity = parseNonNegativeInteger(entry?.quantity);
    if (!size) return { error: 'Each size entry must include a size' };
    if (!allowed.has(size)) {
      return { error: `Size "${size}" is not valid for ${normalizedSex} products` };
    }
    if (quantity === null) {
      return { error: `Quantity for size ${size} must be a non-negative integer` };
    }
    if (seen.has(size)) return { error: `Duplicate size entry: ${size}` };
    seen.add(size);
    cleaned.push({ size, quantity });
  }

  cleaned.sort((a, b) => Number(a.size) - Number(b.size));
  const total = cleaned.reduce((sum, entry) => sum + entry.quantity, 0);
  return { provided: true, value: cleaned, total, sex: normalizedSex };
}

function formatSizeLabel(sex, sizeStocks, fallbackSize) {
  const normalizedSex = normalizeSex(sex);
  if (normalizedSex && Array.isArray(sizeStocks) && sizeStocks.length > 0) {
    const label = normalizedSex === 'female' ? 'Female' : 'Male';
    const sizes = sizeStocks.map((entry) => String(entry.size).trim()).filter(Boolean);
    return sizes.length > 0 ? `${label} ${sizes.join(', ')}` : '';
  }
  return typeof fallbackSize === 'string' ? fallbackSize.trim() : (fallbackSize ?? '');
}

function canSeeCost(req) {
  return (req.user?.permissions || []).includes('products:cost');
}

/**
 * Serialises a product for the response, stripping cost fields when the
 * caller lacks `products:cost`. Used on detail/create/update/adjust
 * responses; the list endpoint excludes them (and the base64 image) in the
 * query itself so they never leave the database.
 */
function presentProduct(product, req) {
  const presented = product.toObject();
  if (!canSeeCost(req)) {
    for (const field of COST_FIELDS) delete presented[field];
  }
  return presented;
}
import {
  getHeadOfficeId, getProductStockLevels, setLocationStock, adjustLocationStock, getLocationStock, InsufficientStockError, reconcileProductStock,
} from '../services/stock.service.js';
import { recordMovements, getMovements as getStockMovements } from '../services/stockLog.service.js';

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
      filter.categoryId = category;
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

    // The list excludes the base64 image by default (megabytes across a page
    // of products; the detail endpoint keeps it) — screens that render
    // thumbnails (POS grid, Products list) opt in explicitly with
    // ?withImage=1. Cost fields only for `products:cost` holders.
    const withImage = req.query.withImage === '1' || req.query.withImage === 'true';
    const exclusions = [...(withImage ? [] : ['-image']), ...(canSeeCost(req) ? [] : COST_FIELDS.map((f) => `-${f}`))];
    const [products, total] = await Promise.all([
      Product.find(filter)
        .select(exclusions.join(' '))
        .populate('categoryId', 'name color')
        .sort({ name: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Product.countDocuments(filter),
    ]);

    // `?branchId=` re-scopes the returned `stock` to that location without
    // touching the stored total, so the POS can show what is sellable at the
    // selected till rather than the business-wide figure. It also swaps in the
    // location's minimum target, so the Inventory screen's Low/Critical flags
    // compare against that shelf's own level rather than the product default.
    if (branchId) {
      const branch = await Branch.findById(branchId).select('name type').lean();
      if (!branch) {
        res.status(404).json({ error: 'Branch not found' });
        return;
      }

      const rows = await Stock.find({
        productId: { $in: products.map((product) => product._id) },
        branchId: branch._id,
      }).select('productId quantity minQuantity').lean();

      const byProduct = new Map(rows.map((row) => [String(row.productId), row]));
      for (const product of products) {
        // Assigning to the document only affects the response — nothing here
        // is saved, so the denormalised total stays intact. `totalStock` is
        // carried alongside so the UI can show "3 here / 40 company-wide", and
        // `minQuantity` is the location's shelf target for the same request.
        product.$locals.totalStock = product.stock;
        product.stock = byProduct.get(String(product._id))?.quantity ?? 0;
        product.$locals.minQuantity = byProduct.get(String(product._id))?.minQuantity ?? product.lowStockThreshold ?? 0;
      }
    }

    res.json({ products, pagination: paginationMeta(pagination, total) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get products error', message: 'Failed to get products' });
  }
}

export async function getProduct(req, res) {
  try {
    const { productId } = req.params;

    const product = await Product.findById(productId).populate('categoryId', 'name color');

    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // Detail keeps the image; cost fields still need `products:cost`, or
    // the list gating would be one click away from pointless.
    res.json({ product: presentProduct(product, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get product error', message: 'Failed to get product' });
  }
}

export async function createProduct(req, res) {
  try {
    const { name, sku, barcode, description, size, sex, sizeStocks, colour, price, costPrice, overheadCost, operatingCost, categoryId, image, stock, lowStockThreshold, isActive, taxable } = req.body;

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

    const normalizedSex = normalizeSex(sex);
    if (normalizedSex === null) {
      res.status(400).json({ error: 'Sex must be female or male' });
      return;
    }

    const normalizedSizeStocks = normalizeSizeStocks(normalizedSex, sizeStocks);
    if (normalizedSizeStocks.error) {
      res.status(400).json({ error: normalizedSizeStocks.error });
      return;
    }

    const rawStock = normalizedSizeStocks.provided ? normalizedSizeStocks.total : stock;
    const openingStock = rawStock === undefined ? 0 : parseNonNegativeInteger(rawStock);
    if (openingStock === null) {
      res.status(400).json({ error: 'Stock must be a non-negative integer' });
      return;
    }
    if (
      lowStockThreshold !== undefined &&
      parseNonNegativeInteger(lowStockThreshold) === null
    ) {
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
    const resolvedSize = formatSizeLabel(normalizedSex, normalizedSizeStocks.value, size);

    const product = new Product({
      name,
      sku: cleanSku,
      // Every product gets a scannable barcode. The form generates one
      // client-side; anything created elsewhere (inventory, API) falls back
      // to a server-generated EAN-13 here.
      barcode: suppliedBarcode || generateBarcode(),
      description,
      size: resolvedSize,
      ...(normalizedSex ? { sex: normalizedSex } : {}),
      ...(normalizedSizeStocks.provided ? { sizeStocks: normalizedSizeStocks.value } : {}),
      colour,
      price,
      costPrice,
      overheadCost,
      operatingCost,
      categoryId,
      image,
      // The opening quantity is the total across all locations, and the head
      // office is the only location holding it on day one. Written through the
      // service so the per-location row and this total can never disagree.
      stock: openingStock,
      lowStockThreshold: lowStockThreshold || 10,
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
      // New stock is always booked into the head office. Writing it here rather
      // than on the product document is what lets a later transfer move the same
      // units to a branch without inventing stock. The HQ row inherits the
      // product threshold as its minimum target.
      await setLocationStock(product._id, headOfficeId, openingStock, {
        minQuantity: lowStockThreshold || 10,
      });

      // The opening quantity is a movement like any other: it enters the log so
      // the Movement Log shows where a brand-new product's stock came from. If
      // the log write fails, the product and its stock row are removed again —
      // stock that exists without a ledger entry is exactly what the log is
      // meant to prevent, and the caller can simply retry the create.
      await recordMovements([{
        productId: product._id,
        branchId: headOfficeId,
        type: 'receive',
        quantity: openingStock,
        source: 'create',
        sourceId: product._id,
        ref: product.sku || 'New product',
        note: 'Opening stock',
        staffId: req.user?.userId,
      }]);
    } catch (error) {
      await Stock.deleteMany({ productId: product._id });
      await Product.findByIdAndDelete(product._id);
      throw error;
    }

    await product.populate('categoryId', 'name color');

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
    // else on the document.
    const MUTABLE_FIELDS = [
      'name', 'sku', 'barcode', 'description', 'size', 'colour', 'price', 'costPrice',
      'overheadCost', 'operatingCost', 'categoryId', 'image', 'lowStockThreshold', 'isActive', 'taxable',
    ];
    const updates = {};
    for (const field of MUTABLE_FIELDS) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    const sexWasProvided = req.body.sex !== undefined;
    const sizeStocksWasProvided = req.body.sizeStocks !== undefined;
    let normalizedSex = undefined;
    let normalizedSizeStocks = { provided: false, value: undefined, total: undefined };

    if (sexWasProvided) {
      normalizedSex = normalizeSex(req.body.sex);
      if (normalizedSex === null) {
        res.status(400).json({ error: 'Sex must be female or male' });
        return;
      }
      updates.sex = normalizedSex;
      if (!normalizedSex && !sizeStocksWasProvided) {
        // Clearing sex also clears size breakdown.
        updates.sizeStocks = [];
      }
    }

    if (sizeStocksWasProvided) {
      const sexForSizes = sexWasProvided ? normalizedSex : normalizeSex(req.body.sex);
      const normalized = normalizeSizeStocks(sexForSizes, req.body.sizeStocks);
      if (normalized.error) {
        res.status(400).json({ error: normalized.error });
        return;
      }
      normalizedSizeStocks = normalized;
      updates.sizeStocks = normalized.value;
      updates.sex = normalized.sex;
      updates.size = formatSizeLabel(normalized.sex, normalized.value, updates.size);
    }

    // `stock` is accepted for backwards compatibility with the edit form but
    // is not written directly onto the document — it is routed to a location
    // through the stock service, which owns the total.
    const stockWasProvided = req.body.stock !== undefined || (normalizedSizeStocks.provided && normalizedSizeStocks.total !== undefined);
    const requestedStockRaw = (normalizedSizeStocks.provided && normalizedSizeStocks.total !== undefined)
      ? normalizedSizeStocks.total
      : req.body.stock;
    const requestedStock = stockWasProvided
      ? parseNonNegativeInteger(requestedStockRaw)
      : undefined;
    if (stockWasProvided && requestedStock === null) {
      res.status(400).json({ error: 'Stock must be a non-negative integer' });
      return;
    }

    if (!canSeeCost(req) && COST_FIELDS.some((field) => updates[field] !== undefined)) {
      res.status(403).json({
        error: 'Insufficient permissions — setting product costs requires products:cost',
      });
      return;
    }

    if (Object.keys(updates).length === 0 && !stockWasProvided) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    // Existence first: writing stock for a product that does not exist would
    // leave an orphan Stock row behind the 404.
    const existing = await Product.findById(productId).select('_id').lean();
    if (!existing) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // SKU/barcode: normalise (blank clears the code), validate format, and
    // reject a code another product already holds with a friendly 409.
    // Clearing uses $unset, not $set:'' — an empty string would collide
    // under the sparse unique index with every other cleared product.
    const clearedFields = [];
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

    if (stockWasProvided) {
      // The edit form's stock box is an absolute figure, so it sets the head
      // office quantity and leaves any other location untouched. Like every
      // stock write it enters the Movement Log; if the log write fails the
      // quantity is put back rather than left unlogged.
      const headOfficeId = await getHeadOfficeId();
      const before = await getLocationStock(productId, headOfficeId);
      await setLocationStock(productId, headOfficeId, requestedStock);
      const delta = requestedStock - before;
      if (delta !== 0) {
        try {
          await recordMovements([{
            productId,
            branchId: headOfficeId,
            type: 'correction',
            quantity: delta,
            source: 'adjust',
            sourceId: productId,
            ref: 'Product edit',
            note: `Stock set from ${before} to ${requestedStock} via product edit`,
            staffId: req.user?.userId,
          }]);
        } catch (error) {
          await setLocationStock(productId, headOfficeId, before);
          throw error;
        }
      }
    }

    const product = await Product.findById(productId).populate('categoryId', 'name color');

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
    // first — one correction row per location holding stock — so the ledger
    // can answer where they went after the product is gone. Logging happens
    // while the product still exists so entries carry its real name, and a
    // log failure aborts the delete rather than removing stock silently.
    const stockRows = await Stock.find({ productId: product._id })
      .select('branchId quantity')
      .lean();
    await recordMovements(
      stockRows
        .filter((row) => row.quantity > 0)
        .map((row) => ({
          productId: product._id,
          branchId: row.branchId,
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

    // Per-location rows are the source of truth; leaving them behind would
    // resurrect the product's stock if the same id were ever reused, and would
    // keep the aggregate query in syncProductStockTotal honest.
    await Stock.deleteMany({ productId: product._id });

    res.json({ message: 'Product deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete product error', message: 'Failed to delete product' });
  }
}

/** Maps a product's location rows into the API breakdown shape. */
function toStockBreakdown(stockLevels) {
  const total = stockLevels.reduce((sum, level) => sum + level.quantity, 0);
  return {
    stockLevels: stockLevels.map((level) => ({
      id: String(level._id),
      branchId: level.branchId?._id ? String(level.branchId._id) : level.branchId,
      branchName: level.branchId?.name,
      branchType: level.branchId?.type,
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
 * One store's inventory list: exactly the columns the shop asked for —
 * "Product Name", "Product Code", "Qty" — with every product present
 * (a product with no stock row at this store counts as 0, it is not
 * omitted) and Qty as a real number so the sheet can be summed/filtered.
 */
function addInventorySheet(workbook, sheetName, products, stockByProduct) {
  const worksheet = workbook.addWorksheet(sheetName);

  worksheet.columns = [
    { header: 'Product Name', key: 'name', width: 42 },
    { header: 'Product Code', key: 'code', width: 22 },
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

  // Keep the header visible while scrolling a long list, and let the
  // reader filter/sort without disturbing the exported order.
  worksheet.views = [{ state: 'frozen', ySplit: 1 }];
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, products.length + 1), column: 3 },
  };
  worksheet.pageSetup = { fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  worksheet.printTitlesRow = '1:1';

  for (const product of products) {
    const qty = Number(stockByProduct.get(String(product._id)) ?? 0);
    const row = worksheet.addRow({
      name: product.name,
      code: product.sku || product.barcode || '',
      qty: Number.isFinite(qty) ? qty : 0,
    });
    // Codes are identifiers, not numbers: text format preserves leading
    // zeros instead of Excel reinterpreting "00123" as 123.
    row.getCell('code').numFmt = '@';
    row.getCell('qty').numFmt = '0';
    row.getCell('qty').alignment = { horizontal: 'right' };
  }

  return worksheet;
}

/**
 * Export the inventory list for one store/branch as an XLSX file:
 * GET /api/products/export/inventory?branchId=<branch id>
 *
 * `branchId=all` exports every store (head office first) as one sheet
 * per store in a single workbook; each sheet keeps the same three
 * columns. Quantities are that store's own branch stock, never the
 * company-wide total.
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
    const products = await Product.find().select('name sku barcode').lean();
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
      }).select('productId branchId quantity').lean();
      const stockByBranch = new Map(branches.map((branch) => [String(branch._id), new Map()]));
      for (const row of stockRows) {
        stockByBranch.get(String(row.branchId))?.set(String(row.productId), row.quantity);
      }

      const usedSheetNames = new Set();
      for (const branch of branches) {
        addInventorySheet(
          workbook,
          sheetNameForStore(branch, usedSheetNames),
          products,
          stockByBranch.get(String(branch._id)) ?? new Map()
        );
      }
      fileName = `inventory-all-stores-${dateStr}.xlsx`;
    } else {
      // A malformed id is a client error with a plain-English reason,
      // not a CastError leaking the internal field name.
      if (!/^[a-fA-F0-9]{24}$/.test(branchId)) {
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
        .select('productId quantity')
        .lean();
      const stockByProduct = new Map(
        stockRows.map((row) => [String(row.productId), row.quantity])
      );

      addInventorySheet(
        workbook,
        sheetNameForStore(branch, new Set()),
        products,
        stockByProduct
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
 * Stock History panel. Entries are one per location per movement, so a
 * transfer surfaces as an out row and an in row sharing a ref. Filters are
 * optional and composable; without one it returns the latest movements across
 * the whole business.
 */
export async function getMovements(req, res) {
  try {
    const { productId, branchId, type, startDate, endDate, limit } = req.query;
    const movements = await getStockMovements({
      productId,
      branchId,
      type,
      startDate,
      endDate,
      limit,
    });
    res.json({ movements });
  } catch (error) {
    respondWithError(res, error, { context: 'Get movements error', message: 'Failed to get movements' });
  }
}

/** Per-location breakdown of where a product's stock is held. */
export async function getProductStock(req, res) {
  try {
    const { productId } = req.params;

    const product = await Product.findById(productId).select('name sku').lean();
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    res.json(toStockBreakdown(await getProductStockLevels(productId)));
  } catch (error) {
    respondWithError(res, error, { context: 'Get product stock error', message: 'Failed to get product stock' });
  }
}

/**
 * Sets the minimum/target stock level for one product at one location.
 *
 * A separate responsibility from moving units: a store can plan a shelf (say
 * "keep 40 phone cases at Accra Mall") before the first units ever arrive.
 * Upserts so a target can be set on a branch holding zero stock.
 */
export async function setProductStockTarget(req, res) {
  try {
    const { productId, branchId } = req.params;
    const { minQuantity } = req.body;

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
      Product.findById(productId).select('name sku').lean(),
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

    await Stock.findOneAndUpdate(
      { productId, branchId },
      { $set: { minQuantity: safe }, $setOnInsert: { quantity: 0 } },
      { upsert: true, new: true }
    );

    // A target-only write moves no units, but it is still a stock-row write
    // outside the stock service, so reconcile the denormalised total from
    // the branch rows to keep Product.stock honest.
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
    const { adjustment, type, branchId, reason, note: rawNote } = req.body;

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
    const before = await getLocationStock(productId, targetBranchId);
    let delta = 0;

    if (type === 'set') {
      await setLocationStock(productId, targetBranchId, amount);
      delta = amount - before;
    } else {
      try {
        await adjustLocationStock(productId, targetBranchId, amount);
        delta = amount;
      } catch (error) {
        if (!(error instanceof InsufficientStockError)) throw error;
        // Preserves the long-standing behaviour of the stock screen: writing
        // off more than you hold lands on zero rather than erroring out. The
        // order path uses the throwing variant instead, because a sale must
        // not silently oversell.
        await setLocationStock(productId, targetBranchId, 0);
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
        ? `Count correction from ${before} to ${amount}`
        : receiveReason
          ? `${receiveReason.ref} +${amount}`
          : (amount > 0 ? `Restocked +${amount}` : `Written off ${Math.abs(amount)}`);
      try {
        await recordMovements([{
          productId,
          branchId: targetBranchId,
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
        await setLocationStock(productId, targetBranchId, before);
        throw error;
      }
    }

    const updated = await Product.findById(productId).populate('categoryId', 'name color');
    res.json({ product: presentProduct(updated, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Adjust stock error', message: 'Failed to adjust stock' });
  }
}

export async function getCategories(req, res) {
  try {
    const categories = await Category.find().sort({ name: 1 });
    res.json({ categories });
  } catch (error) {
    respondWithError(res, error, { context: 'Get categories error', message: 'Failed to get categories' });
  }
}

export async function createCategory(req, res) {
  try {
    const { name, description, color } = req.body;

    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    const category = new Category({ name, description, color });
    await category.save();

    res.status(201).json({ category });
  } catch (error) {
    respondWithError(res, error, { context: 'Create category error', message: 'Failed to create category' });
  }
}

export async function updateCategory(req, res) {
  try {
    const { categoryId } = req.params;

    // Allowlist rather than spreading req.body (same pattern as products,
    // branches and customers): immutable fields stay immutable.
    const MUTABLE_FIELDS = ['name', 'description', 'color'];
    const updates = {};
    for (const field of MUTABLE_FIELDS) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    const category = await Category.findByIdAndUpdate(
      { _id: categoryId },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!category) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    res.json({ category });
  } catch (error) {
    respondWithError(res, error, { context: 'Update category error', message: 'Failed to update category' });
  }
}

export async function deleteCategory(req, res) {
  try {
    const { categoryId } = req.params;

    const category = await Category.findByIdAndDelete({ _id: categoryId });
    if (!category) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    await Product.updateMany({ categoryId }, { $unset: { categoryId: 1 } });

    res.json({ message: 'Category deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete category error', message: 'Failed to delete category' });
  }
}
