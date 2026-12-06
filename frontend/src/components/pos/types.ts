import { Product as ApiProduct, Customer as ApiCustomer, ProductStockLevel } from '@/lib/api';

export type Product = ApiProduct;
export type Customer = ApiCustomer;

export interface CartItem extends Product {
  qty: number;
  /**
   * The size chosen for this line ('' for unsized products). Named
   * `selectedSize` because `Product.size` is the legacy free-text size
   * label. Cart lines are keyed by product + selectedSize, so the same
   * product in two sizes is two lines.
   */
  selectedSize: string;
  /**
   * Branch stock available to this line when it was added: the chosen
   * size's quantity for sized products, the product's branch stock
   * otherwise. Quantity steppers never go past it.
   */
  sizeStock: number;
}

/** A sized product carries per-size stock; unsized ones have none. */
export function isSizedProduct(product: Pick<Product, 'sizeStocks'>): boolean {
  return Array.isArray(product.sizeStocks) && product.sizeStocks.length > 0;
}

/**
 * Branch quantity of one size. Products fetched with `branchId` carry that
 * branch's per-size quantities in `sizeStocks`, which is how the till
 * always fetches them.
 */
export function sizeStockFor(product: Pick<Product, 'sizeStocks'>, size: string): number {
  return product.sizeStocks?.find((entry) => entry.size === size)?.quantity ?? 0;
}

/** Total branch stock across every size of a sized product. */
export function totalSizeStock(product: Pick<Product, 'sizeStocks'>): number {
  return (product.sizeStocks ?? []).reduce((sum, entry) => sum + (entry.quantity || 0), 0);
}

/** "Female" / "Male" / '' for display next to a size. */
export function sexLabel(sex: Product['sex']): string {
  return sex ? `${sex[0].toUpperCase()}${sex.slice(1)}` : '';
}

/** "Female · Size 42" for a sized line, '' when unsized. */
export function sizeLabel(sex: Product['sex'], size: string | undefined): string {
  if (!size) return '';
  const label = sexLabel(sex);
  return label ? `${label} · Size ${size}` : `Size ${size}`;
}

/** Identity of a cart line: one product in one size. */
export function cartLineKey(productId: string, size: string): string {
  return `${productId}::${size}`;
}

/** Per-location stock for a product, as returned by the stock breakdown endpoint. */
export type BranchStock = ProductStockLevel;

export type PaymentMethod = 'cash' | 'transfer' | 'pos';

/** The three POS experiences: building a sale, paying for it, and the receipt. */
export type PosStage = 'sell' | 'checkout' | 'success';

/** The tender chosen on the checkout screen. */
export type PayView = PaymentMethod | 'split';

/** Figures captured from the server after a sale is created. */
export interface CompletedSale {
  orderId: string;
  orderNumber: string;
  paymentMethod: string;
  staffName: string;
  // Server-computed figures/lines — the receipt shows these, not the
  // till's own arithmetic, so what the customer sees is what was saved.
  subtotal: number;
  tax: number;
  /** Snapshot of the store tax rate (%) / included-in-price mode at sale time. */
  taxRate: number;
  taxIncluded: boolean;
  discount: number;
  discountRate: number;
  total: number;
  lines: {
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    /** Chosen size for sized products; '' when unsized. */
    size?: string;
    sex?: Product['sex'];
  }[];
}

/**
 * Banks and POS terminals are configured by the shop in
 * Settings → Payment Methods — there are no hardcoded/default banks.
 * Read them from `store.settings.paymentMethods` with these helpers
 * (re-exported here for the POS screen's convenience):
 *
 * - `getEnabledBanks(paymentMethods)` / `getEnabledTerminals(paymentMethods)`
 *   — what the till may offer right now (configured + enabled + method on).
 * - `getConfiguredBanks` / `getConfiguredTerminals` — everything configured,
 *   including disabled entries.
 * - `normalizePaymentMethods(paymentMethods)` — the whole config in the
 *   current shape, tolerant of legacy/partial data.
 */
export type { TransferBank, PosTerminalConfig, PaymentMethodConfig } from '@/lib/api/store';
export {
  getConfiguredBanks,
  getEnabledBanks,
  getConfiguredTerminals,
  getEnabledTerminals,
  normalizePaymentMethods,
} from '@/lib/api/store';

/**
 * One leg of a split payment. For a transfer, `bankId`/`bankName` identify
 * the configured bank account the customer paid into; for a POS payment,
 * `terminalId` is the configured terminal's `id` and `terminalName` its
 * display name. Names are snapshotted so a receipt still reads correctly
 * after the bank/terminal is renamed or removed in Settings.
 */
export interface SplitPayment {
  id: string;
  method: PaymentMethod;
  bankId?: string;
  bankName?: string;
  terminalId?: string;
  terminalName?: string;
  amount: number;
}

export const CATEGORIES = ['All', 'Electronics', 'Cases', 'Accessories', 'Cables'];
