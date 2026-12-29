'use client';
import { IconLock, IconPrinter, IconReceipt, IconUser } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import { taxLabel } from '@/lib/utils/tax';
import { cartLineKey, sizeLabel, type CartItem, type Customer } from '../types';
import { DiscountSection } from '../DiscountSection';
import type { DiscountRequest } from '@/lib/api/discountRequests';

interface OrderSummaryProps {
  cart: CartItem[];
  totalItems: number;
  subtotal: number;
  tax: number;
  taxRate: number;
  taxIncluded: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the checkout summary hides the tax row
   * and shows the selling-price subtotal — the total is unchanged.
   * Defaults to true.
   */
  showTax?: boolean;
  discountAmount: number;
  discountRate: number;
  total: number;
  selectedCustomer: Customer | null;
  activeBranchName?: string;
  canComplete: boolean;
  blockedHint?: string;
  /** The open discount request for this sale, if one was asked for. */
  discountRequest: DiscountRequest | null;
  /** Open the request modal. */
  onRequestDiscount: () => void;
  /** Cancel the open discount request. */
  onCancelDiscountRequest: () => void;
  /** Open the size picker to move a sized line to another size, without
      leaving checkout — payment/split entries are untouched by the change. */
  onChangeSize: (lineKey: string) => void;
  onComplete: () => void;
  onPrintProForma: () => void;
}

export function OrderSummary({
  cart,
  totalItems,
  subtotal,
  tax,
  taxRate,
  taxIncluded,
  showTax = true,
  discountAmount,
  discountRate,
  total,
  selectedCustomer,
  activeBranchName,
  canComplete,
  blockedHint,
  discountRequest,
  onRequestDiscount,
  onCancelDiscountRequest,
  onChangeSize,
  onComplete,
  onPrintProForma,
}: OrderSummaryProps) {
  return (
    <aside className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-xs)]">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <div>
          <div className="text-[14px] font-bold text-[var(--text)]">Order summary</div>
          <div className="mt-0.5 text-[11px] text-subtle">
            {totalItems} item{totalItems !== 1 ? 's' : ''}
            {activeBranchName ? ` · ${activeBranchName}` : ''}
          </div>
        </div>
        <IconReceipt size={17} className="text-subtle" />
      </div>

      <div className="scroll-area max-h-44 overflow-y-auto px-4 py-2.5">
        {cart.map((item) => (
          <div
            key={cartLineKey(item.id, item.selectedSize)}
            className="flex items-start justify-between gap-3 py-1.5"
          >
            <div className="min-w-0">
              <div className="truncate text-[12px] font-semibold text-[var(--text)]">
                {item.name}
                {sizeLabel(item.sex, item.selectedSize) && (
                  <span className="ml-1.5 rounded-md bg-[var(--primary-soft)] px-1.5 py-px text-[9.5px] font-extrabold text-[var(--primary)]">
                    {sizeLabel(item.sex, item.selectedSize)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 text-[10.5px] text-subtle">
                <span>
                  {item.qty} × {formatMoney(item.price)}
                </span>
                {item.selectedSize && (
                  <button
                    type="button"
                    onClick={() => onChangeSize(cartLineKey(item.id, item.selectedSize))}
                    title={`Change size for ${item.name} (currently ${sizeLabel(item.sex, item.selectedSize)})`}
                    aria-label={`Change size for ${item.name}, currently ${sizeLabel(item.sex, item.selectedSize)}`}
                    className="font-bold text-[var(--primary)] transition-colors hover:underline"
                  >
                    Change size
                  </button>
                )}
              </div>
            </div>
            <div className="flex-shrink-0 text-[12px] font-semibold tabular-nums text-[var(--text)]">
              {formatMoney(item.price * item.qty)}
            </div>
          </div>
        ))}
        {cart.length === 0 && (
          <div className="py-3 text-center text-[11.5px] text-subtle">No items in this sale.</div>
        )}
      </div>

      <div className="border-t border-[var(--border)] px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-[12px] text-muted">
            <span>{showTax && taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal'}</span>
            <span className="tabular-nums">
              {formatMoney(showTax && taxIncluded ? Math.round((subtotal - tax) * 100) / 100 : subtotal)}
            </span>
          </div>
          {showTax && (
            <div className="flex justify-between text-[12px] text-muted">
              <span>{taxLabel(taxRate, taxIncluded)}</span>
              <span className="tabular-nums">{formatMoney(tax)}</span>
            </div>
          )}
          {taxIncluded && showTax && (
            <div className="text-[10.5px] leading-relaxed text-subtle">
              Prices include tax — already in the selling prices, not added on top.
            </div>
          )}
          {discountAmount > 0 && (
            <div className="flex justify-between text-[12px] text-[var(--warning)]">
              <span>Discount{discountRate > 0 ? ` (${discountRate.toFixed(2)}%)` : ''}</span>
              <span className="tabular-nums">-{formatMoney(discountAmount)}</span>
            </div>
          )}
          <div className="my-1 h-px bg-[var(--border)]" />
          <div className="flex items-baseline justify-between">
            <span className="text-[13px] font-bold text-[var(--text)]">Total</span>
            <span className="text-[23px] font-extrabold leading-none tabular-nums text-[var(--text)]">
              {formatMoney(total)}
            </span>
          </div>
        </div>
      </div>

      <div className="border-t border-[var(--border)] px-4 py-3">
        <div className="flex items-center gap-2 text-[11.5px] text-muted">
          <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--input-bg)] text-subtle">
            <IconUser size={13} />
          </div>
          <div className="min-w-0">
            <div className="truncate font-semibold text-[var(--text)]">
              {selectedCustomer?.name ?? 'Walk-in customer'}
            </div>
            <div className="text-[10.5px] text-subtle">
              {selectedCustomer ? `★ ${selectedCustomer.tier} member` : 'No customer attached'}
            </div>
          </div>
        </div>
      </div>

      <div className="border-t border-[var(--border)] px-4 py-3">
        {/* Discounts are by approval, never by toggle: the till asks and
            a super admin / admin approves. Only an approved request
            takes money off the total above. */}
        <DiscountSection
          request={discountRequest}
          discountAmount={discountAmount}
          onRequest={onRequestDiscount}
          onCancel={onCancelDiscountRequest}
        />
      </div>

      <div className="mt-auto border-t border-[var(--border)] bg-[var(--surface-2)] p-3.5">
        <button
          type="button"
          onClick={onComplete}
          disabled={!canComplete}
          className="flex h-[52px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--success)] text-[14px] font-bold text-white shadow-[var(--shadow-sm)] transition-all hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <IconLock size={14} /> Complete sale
        </button>
        {!canComplete && blockedHint && (
          <div className="mt-2 text-center text-[10.5px] font-medium text-[var(--warning)]">
            {blockedHint}
          </div>
        )}
        <div className="mt-1.5 flex items-center justify-center gap-1 text-[10px] text-subtle">
          <IconLock size={10} /> Staff PIN confirms this sale
        </div>
        <button
          type="button"
          onClick={onPrintProForma}
          className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-[11px] font-semibold text-subtle transition-colors hover:bg-[var(--input-bg)] hover:text-[var(--text)]"
        >
          <IconPrinter size={12} /> Print pro-forma
        </button>
      </div>
    </aside>
  );
}
