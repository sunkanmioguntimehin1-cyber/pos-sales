/**
 * Pure cart size-change logic for the POS terminal.
 *
 * A sized product's cart lines are keyed by product + size, and every size
 * has the same price, so changing a line's size never changes the sale
 * total — it only moves the line's quantity onto another size's branch
 * stock. If a line for the target size already exists the quantities merge
 * into it and the source line goes away.
 *
 * Stock is never silently capped: when the target size cannot cover the
 * quantity that would land on it (the moved quantity plus whatever is
 * already in that size), the change is blocked and the caller tells the
 * cashier why. No imports on purpose — this stays trivially unit-testable.
 */

/** The slice of a cart line the size-change logic needs. */
export interface CartSizeLine {
  id: string;
  /** Chosen size for this line; '' for unsized products. */
  selectedSize: string;
  qty: number;
  /** Branch stock available to this line's size. */
  sizeStock: number;
  /** Per-size branch stock snapshot carried on the line. */
  sizeStocks?: { size: string; quantity: number }[];
}

export type SizeStockEntry = { size: string; quantity: number };

export interface SizeChangeAvailability {
  /** The size the line is already on — changing to it is a no-op. */
  isCurrent: boolean;
  /** Quantity already in the sale on the target size (0 when no such line). */
  existingTargetQty: number;
  /** Quantity that would sit on the target size after the change. */
  requiredQty: number;
  /** Branch stock of the target size. */
  availableStock: number;
  /** True when the target size can cover `requiredQty`. */
  canChange: boolean;
}

/**
 * Whether moving `movingQty` of a product from `currentSize` onto
 * `targetSize` fits that size's branch stock, counting any line already
 * sitting on the target size (the two would merge).
 */
export function sizeChangeAvailability(
  cart: readonly CartSizeLine[],
  productId: string,
  currentSize: string,
  targetSize: string,
  targetStock: number,
  movingQty: number,
): SizeChangeAvailability {
  const isCurrent = targetSize === currentSize;
  const existingTargetQty = isCurrent
    ? 0
    : (cart.find((item) => item.id === productId && item.selectedSize === targetSize)?.qty ?? 0);
  const requiredQty = existingTargetQty + movingQty;
  return {
    isCurrent,
    existingTargetQty,
    requiredQty,
    availableStock: targetStock,
    canChange: !isCurrent && requiredQty <= targetStock,
  };
}

export type ChangeCartLineSizeResult<T extends CartSizeLine> =
  | { ok: true; cart: T[]; merged: boolean }
  | {
      ok: false;
      reason: 'line-not-found' | 'unsized-line' | 'same-size' | 'unknown-size' | 'insufficient-stock';
      /** Quantity that would have landed on the target size. */
      requiredQty?: number;
      /** Quantity already on the target size before the move. */
      existingTargetQty?: number;
      /** Branch stock of the target size, when known. */
      availableStock?: number;
    };

/**
 * Move one cart line to another size of the same product.
 *
 * `sizeStocks` is the product's current per-size branch stock (freshest
 * copy the till has); the target size must exist in it, mirroring the
 * server rejecting unknown sizes at checkout. On success the returned cart
 * is a new array; on failure the input cart is left untouched and the
 * caller surfaces `reason` to the cashier. Quantity — and therefore the
 * sale total, since sizes share one price — is always preserved.
 */
export function changeCartLineSize<T extends CartSizeLine>(
  cart: readonly T[],
  productId: string,
  currentSize: string,
  targetSize: string,
  sizeStocks: readonly SizeStockEntry[] | undefined,
): ChangeCartLineSizeResult<T> {
  const source = cart.find((item) => item.id === productId && item.selectedSize === currentSize);
  if (!source) return { ok: false, reason: 'line-not-found' };
  if (!currentSize || !targetSize) return { ok: false, reason: 'unsized-line' };
  if (targetSize === currentSize) return { ok: false, reason: 'same-size' };

  const targetEntry = sizeStocks?.find((entry) => entry.size === targetSize);
  if (!targetEntry) return { ok: false, reason: 'unknown-size' };

  const availability = sizeChangeAvailability(
    cart,
    productId,
    currentSize,
    targetSize,
    targetEntry.quantity,
    source.qty,
  );
  if (!availability.canChange) {
    return {
      ok: false,
      reason: 'insufficient-stock',
      requiredQty: availability.requiredQty,
      existingTargetQty: availability.existingTargetQty,
      availableStock: availability.availableStock,
    };
  }

  // Refresh the per-size snapshot on the surviving line so later quantity
  // steppers and size changes work from the same stock figures.
  const freshSizeStocks = (sizeStocks ?? []).map((entry) => ({ ...entry }));
  const target = cart.find((item) => item.id === productId && item.selectedSize === targetSize);

  if (target) {
    return {
      ok: true,
      merged: true,
      cart: cart
        .filter((item) => item !== source)
        .map((item) =>
          item === target
            ? {
                ...item,
                qty: item.qty + source.qty,
                sizeStock: targetEntry.quantity,
                sizeStocks: freshSizeStocks,
              }
            : item,
        ),
    };
  }

  return {
    ok: true,
    merged: false,
    cart: cart.map((item) =>
      item === source
        ? {
            ...item,
            selectedSize: targetSize,
            sizeStock: targetEntry.quantity,
            sizeStocks: freshSizeStocks,
          }
        : item,
    ),
  };
}
