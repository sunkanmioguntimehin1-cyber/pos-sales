import { Product as ApiProduct, Customer as ApiCustomer, ProductStockLevel } from '@/lib/api';

export type Product = ApiProduct;
export type Customer = ApiCustomer;

export interface CartItem extends Product {
  qty: number;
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
  lines: { name: string; quantity: number; unitPrice: number; totalPrice: number }[];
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
