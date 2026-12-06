'use client';
import { Modal } from '@/components/ui/Modal';
import { formatMoney } from '@/lib/utils/currency';
import {
  isSizedProduct,
  sexLabel,
  type CartItem,
  type Product,
} from './types';
import { sizeChangeAvailability } from './lib/cartSize';

interface SizePickerModalProps {
  /** Sized product awaiting a size choice; null closes the picker. */
  product: Product | null;
  /** Open sale, so a size already at its stock limit reads as unavailable. */
  cart: CartItem[];
  /** Location the per-size quantities belong to. */
  branchName?: string;
  /**
   * Set when an existing cart line is being moved to another size instead
   * of adding a new one: the current size is marked, and a size is only
   * pickable when its branch stock covers the line's whole quantity (plus
   * any quantity already in that size, which the line would merge into).
   */
  changeFrom?: { currentSize: string; qty: number };
  onClose: () => void;
  onPick: (product: Product, size: string) => void;
}

/**
 * Size chooser shown when a sized product is tapped or scanned at the
 * till, and when the cashier changes the size of a line already in the
 * sale. Quantities are the branch's per-size stock (the till fetches
 * products scoped to its location); a size that cannot cover what would
 * land on it is disabled, with its stock shown, rather than failing at
 * checkout or silently capping the quantity.
 */
export function SizePickerModal({ product, cart, branchName, changeFrom, onClose, onPick }: SizePickerModalProps) {
  if (!product || !isSizedProduct(product)) return null;

  const inSaleFor = (size: string) =>
    cart.find((item) => item.id === product.id && item.selectedSize === size)?.qty ?? 0;
  const sex = sexLabel(product.sex);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={changeFrom ? `Change size — ${product.name}` : `Choose a size — ${product.name}`}
      width="md"
      footer={
        <button onClick={onClose} className="btn btn-secondary">
          Cancel
        </button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <div className="text-[12.5px] text-muted">
            {changeFrom
              ? `Currently size ${changeFrom.currentSize} · ${changeFrom.qty} in this sale${branchName ? ` · ${branchName}` : ''}`
              : `${sex ? `${sex} sizes` : 'Sizes'}${branchName ? ` at ${branchName}` : ''}`}
          </div>
          <div className="text-[15px] font-extrabold tabular-nums text-[var(--primary)]">
            {formatMoney(product.price)}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="listbox" aria-label={`Sizes for ${product.name}`}>
          {(product.sizeStocks ?? []).map((entry) => {
            const inSale = inSaleFor(entry.size);
            const remaining = entry.quantity - inSale;
            // Change mode: the whole line moves, so the target size must
            // cover the line's quantity plus any already in that size.
            const change = changeFrom
              ? sizeChangeAvailability(
                  cart,
                  product.id,
                  changeFrom.currentSize,
                  entry.size,
                  entry.quantity,
                  changeFrom.qty,
                )
              : null;
            const unavailable = change ? !change.canChange : remaining <= 0;
            const insufficient = !!change && !change.isCurrent && !change.canChange;
            return (
              <button
                key={entry.size}
                type="button"
                role="option"
                aria-selected={change ? change.isCurrent : inSale > 0}
                disabled={unavailable}
                onClick={() => onPick(product, entry.size)}
                title={
                  change?.isCurrent
                    ? `Size ${entry.size} is the current size of this line`
                    : entry.quantity <= 0
                      ? `Size ${entry.size} is out of stock${branchName ? ` at ${branchName}` : ''}`
                      : insufficient
                        ? `Only ${entry.quantity} of size ${entry.size} in stock${branchName ? ` at ${branchName}` : ''}, but ${change.requiredQty} would be in the sale — reduce the quantity first`
                        : change
                          ? change.existingTargetQty > 0
                            ? `Move this line to size ${entry.size} — it merges with the ${change.existingTargetQty} already in that size`
                            : `Move this line to size ${entry.size}`
                          : unavailable
                            ? `Every size ${entry.size} in stock is already in this sale`
                            : `Add ${product.name}, size ${entry.size}, to the sale`
                }
                className={`flex flex-col items-center gap-0.5 rounded-xl border bg-[var(--surface-2)] px-2 py-3 transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] disabled:cursor-not-allowed disabled:hover:bg-[var(--surface-2)] ${
                  change?.isCurrent
                    ? 'border-[var(--primary)] bg-[var(--primary-soft)] disabled:hover:border-[var(--primary)]'
                    : 'border-[var(--border-strong)] disabled:opacity-45 disabled:hover:border-[var(--border-strong)]'
                }`}
              >
                <span className="text-[17px] font-extrabold tabular-nums text-[var(--text)]">
                  {entry.size}
                </span>
                <span
                  className={`text-[10.5px] font-semibold ${
                    entry.quantity <= 0 || insufficient ? 'text-[var(--danger)]' : 'text-subtle'
                  }`}
                >
                  {change?.isCurrent
                    ? `${entry.quantity} in stock`
                    : entry.quantity <= 0
                      ? 'Out of stock'
                      : insufficient
                        ? `Only ${entry.quantity} in stock`
                        : change
                          ? `${entry.quantity} in stock`
                          : unavailable
                            ? 'All in sale'
                            : `${remaining} left`}
                </span>
                {insufficient && (
                  <span className="text-[10px] font-semibold text-subtle">
                    Need {change.requiredQty} in sale
                  </span>
                )}
                {change?.isCurrent ? (
                  <span className="rounded-full bg-[var(--primary)] px-1.5 py-px text-[9.5px] font-extrabold text-white">
                    Current size
                  </span>
                ) : change && change.existingTargetQty > 0 ? (
                  <span className="rounded-full bg-[var(--primary)] px-1.5 py-px text-[9.5px] font-extrabold text-white">
                    {change.existingTargetQty} in sale · merges
                  </span>
                ) : (
                  !change &&
                  inSale > 0 && (
                    <span className="rounded-full bg-[var(--primary)] px-1.5 py-px text-[9.5px] font-extrabold text-white">
                      {inSale} in sale
                    </span>
                  )
                )}
              </button>
            );
          })}
        </div>

        <p className="text-[11px] leading-relaxed text-subtle">
          {changeFrom
            ? 'The quantity and price stay the same — only the size changes. ' +
              'A size that cannot cover this line (plus any already in that size) is disabled; ' +
              'reduce the quantity first if the customer still wants that size.'
            : 'Each size is its own line in the sale, so the same product in two sizes can be rung up together.'}
        </p>
      </div>
    </Modal>
  );
}
