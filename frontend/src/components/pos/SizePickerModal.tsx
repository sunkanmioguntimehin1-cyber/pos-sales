'use client';
import { Modal } from '@/components/ui/Modal';
import { formatMoney } from '@/lib/utils/currency';
import {
  isSizedProduct,
  sexLabel,
  type CartItem,
  type Product,
} from './types';

interface SizePickerModalProps {
  /** Sized product awaiting a size choice; null closes the picker. */
  product: Product | null;
  /** Open sale, so a size already at its stock limit reads as unavailable. */
  cart: CartItem[];
  /** Location the per-size quantities belong to. */
  branchName?: string;
  onClose: () => void;
  onPick: (product: Product, size: string) => void;
}

/**
 * Size chooser shown when a sized product is tapped or scanned at the
 * till. Quantities are the branch's per-size stock (the till fetches
 * products scoped to its location); a size with none left — or with every
 * unit already in the sale — is disabled rather than failing at checkout.
 */
export function SizePickerModal({ product, cart, branchName, onClose, onPick }: SizePickerModalProps) {
  if (!product || !isSizedProduct(product)) return null;

  const inSaleFor = (size: string) =>
    cart.find((item) => item.id === product.id && item.selectedSize === size)?.qty ?? 0;
  const sex = sexLabel(product.sex);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Choose a size — ${product.name}`}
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
            {sex ? `${sex} sizes` : 'Sizes'}
            {branchName ? ` at ${branchName}` : ''}
          </div>
          <div className="text-[15px] font-extrabold tabular-nums text-[var(--primary)]">
            {formatMoney(product.price)}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="listbox" aria-label={`Sizes for ${product.name}`}>
          {(product.sizeStocks ?? []).map((entry) => {
            const inSale = inSaleFor(entry.size);
            const remaining = entry.quantity - inSale;
            const unavailable = remaining <= 0;
            return (
              <button
                key={entry.size}
                type="button"
                role="option"
                aria-selected={inSale > 0}
                disabled={unavailable}
                onClick={() => onPick(product, entry.size)}
                title={
                  entry.quantity <= 0
                    ? `Size ${entry.size} is out of stock${branchName ? ` at ${branchName}` : ''}`
                    : unavailable
                      ? `Every size ${entry.size} in stock is already in this sale`
                      : `Add ${product.name}, size ${entry.size}, to the sale`
                }
                className="flex flex-col items-center gap-0.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] px-2 py-3 transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[var(--border-strong)] disabled:hover:bg-[var(--surface-2)]"
              >
                <span className="text-[17px] font-extrabold tabular-nums text-[var(--text)]">
                  {entry.size}
                </span>
                <span className={`text-[10.5px] font-semibold ${entry.quantity <= 0 ? 'text-[var(--danger)]' : 'text-subtle'}`}>
                  {entry.quantity <= 0
                    ? 'Out of stock'
                    : unavailable
                      ? 'All in sale'
                      : `${remaining} left`}
                </span>
                {inSale > 0 && (
                  <span className="rounded-full bg-[var(--primary)] px-1.5 py-px text-[9.5px] font-extrabold text-white">
                    {inSale} in sale
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <p className="text-[11px] leading-relaxed text-subtle">
          Each size is its own line in the sale, so the same product in two
          sizes can be rung up together.
        </p>
      </div>
    </Modal>
  );
}
