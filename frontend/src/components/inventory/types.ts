import type { ProductSex, ProductSizeStock, StockReceiveReason } from '@/lib/api/products';

export type { ProductSex, ProductSizeStock };

export type { StockReceiveReason };

export interface InventoryItem {
  id: string;
  productCode: string;
  name: string;
  /** Size range for sized products; ''/absent when unsized. */
  sex?: ProductSex;
  /**
   * Per-size quantities at the scoped location (company-wide totals on
   * the "All locations" view). Non-empty means this is a sized product
   * and `onHand` is the sum across sizes.
   */
  sizeStocks?: ProductSizeStock[];
  /** Category name resolved from the product's populated `categoryId`. */
  category: string;
  /**
   * Quantity at the location the screen is scoped to — or the company-wide
   * total when no single location is selected.
   */
  onHand: number;
  /** Company-wide total, always the same regardless of the selected location. */
  totalStock: number;
  reserved: number;
  available: number;
  reorder: number;
  updated: string;
  status: 'ok' | 'low' | 'critical' | 'out';
}

export type StockLogType = 'sale' | 'receive' | 'damage' | 'correction' | 'transfer';

export interface StockLog {
  id: string;
  time: string;
  type: StockLogType;
  /** Product id — history is matched on this, never on the (non-unique) name. */
  productId: string;
  product: string;
  /** Size that moved for sized products; ''/absent when unsized. */
  size?: string;
  sex?: ProductSex;
  /** Signed: positive units entered the location, negative left it. */
  qty: number;
  /** Source handle shown in the UI: an order number, a transfer ref, etc. */
  ref: string;
  user: string;
  /** Only set on transfer rows, e.g. "Head Office" / "Accra Mall". */
  fromBranch?: string;
  toBranch?: string;
  note?: string;
}

export type StockAdjustmentType = 'receive' | 'damage' | 'correction' | 'transfer';

export interface StockAdjustmentFormData {
  /**
   * Product id, not SKU/barcode: codes were not unique historically, so
   * resolving by code could adjust the wrong product. The code is still
   * shown in the dropdown label for humans.
   */
  productId: string;
  /** Size being adjusted for sized products; '' for unsized ones. */
  size: string;
  type: StockAdjustmentType | '';
  quantity: string;
  note: string;
  /**
   * Optional: when set, this becomes the selected location's reorder target
   * (its per-branch `minQuantity`) alongside the quantity adjustment.
   */
  minQuantity?: string;
}

/**
 * Stock movements between locations are recorded on the Transfers screen, not
 * as an adjustment. Leaving it here would silently subtract from head office
 * without the units ever arriving anywhere.
 */
export const ADJUSTMENT_TYPE_OPTIONS: { value: Exclude<StockAdjustmentType, 'transfer'>; label: string }[] = [
  { value: 'receive', label: 'Add stock (receive)' },
  { value: 'damage', label: 'Remove stock (damage)' },
  { value: 'correction', label: 'Count correction' },
];

/**
 * Add Stock (receive) form. Inventory never creates products — a product is
 * created once under Products → Add Product, and stock is then received
 * against it here, per branch. The old "Add Inventory" form re-asked for
 * name/code/price and created a second product, splitting one item's stock
 * across duplicates.
 */
export interface ReceiveStockFormData {
  /** Existing product id — never a name/code typed freehand. */
  productId: string;
  /** Size being received for sized products; '' for unsized ones. */
  size: string;
  /** The single branch/store the units are received into. */
  branchId: string;
  /** Positive whole units to add. */
  quantity: number;
  reason: StockReceiveReason;
  /** Optional Movement Log note, e.g. supplier name or delivery reference. */
  note?: string;
}

export const RECEIVE_REASON_OPTIONS: { value: StockReceiveReason; label: string; hint: string }[] = [
  { value: 'supplier_delivery', label: 'Supplier delivery', hint: 'New stock arriving from a supplier' },
  { value: 'opening_stock', label: 'Opening stock', hint: 'First stock for this product at this store' },
  { value: 'correction', label: 'Correction (found stock)', hint: 'Units found that the count had missed' },
];

/** A sized inventory row carries per-size stock; unsized rows have none. */
export function isSizedItem(item: Pick<InventoryItem, 'sizeStocks'>): boolean {
  return Array.isArray(item.sizeStocks) && item.sizeStocks.length > 0;
}

/** "Female" / "Male" / '' for display next to a size. */
export function sexLabel(sex: ProductSex | undefined): string {
  return sex ? `${sex[0].toUpperCase()}${sex.slice(1)}` : '';
}

/** "Female · Size 42" for a sized entry, '' when unsized. */
export function sizeLabel(sex: ProductSex | undefined, size: string | undefined): string {
  if (!size) return '';
  const label = sexLabel(sex);
  return label ? `${label} · Size ${size}` : `Size ${size}`;
}

/** The size closest to running out, for low-stock flags on sized rows. */
export function worstSize(
  item: Pick<InventoryItem, 'sizeStocks'>,
): ProductSizeStock | undefined {
  if (!item.sizeStocks?.length) return undefined;
  return [...item.sizeStocks].sort((a, b) => a.quantity - b.quantity)[0];
}
