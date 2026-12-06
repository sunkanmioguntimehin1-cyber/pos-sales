import api from './axios';
import type { Product, StockReceiveReason } from './products';

/**
 * Size-aware stock adjustment (Inventory → Add Stock / Adjust Stock).
 *
 * This lives beside `productsApi.adjustStock` rather than inside it because
 * the adjust/receive payload now carries `size`: for a sized product the
 * units land on (or leave) that one size at the branch, and the movement
 * log entry records the size. Unsized products send `size: ''`, exactly as
 * order/transfer lines do.
 */
export interface AdjustStockData {
  /** Delta for `adjust`, absolute level for `set`. */
  adjustment: number;
  type?: 'set' | 'adjust';
  /** Defaults server-side to the head office when omitted. */
  branchId?: string;
  /** Add Stock only: why units are coming in; recorded on the Movement Log. */
  reason?: StockReceiveReason;
  /** Optional Movement Log note (supplier, delivery ref, adjustment reason). */
  note?: string;
  /** Chosen size for sized products; '' for unsized ones. */
  size: string;
}

export const inventoryApi = {
  adjustStock: (productId: string, data: AdjustStockData) =>
    api
      .post<{ product: Product }>(`/api/products/${productId}/stock`, data)
      .then((res) => res.data.product),
};
