'use client';
import { useState } from 'react';
import {
  IconChevronDown,
  IconChevronRight,
  IconInfo,
  IconMinus,
  IconPackage,
  IconPlus,
  IconPrinter,
  IconTrash,
  IconUser,
  IconX,
  IconXCircle,
} from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import { taxLabel } from '@/lib/utils/tax';
import { cartLineKey, sizeLabel, type CartItem, type Customer, type Product } from './types';
import { DiscountSection } from './DiscountSection';
import type { DiscountRequest } from '@/lib/api/discountRequests';

const tierBadge: Record<string, string> = {
  platinum: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  gold: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  silver: 'bg-[var(--input-bg)] text-muted',
  bronze: 'bg-[var(--warning-soft)] text-[var(--warning)]',
};

interface CartPanelProps {
  cart: CartItem[];
  customers: Customer[];
  totalItems: number;
  activeBranchName?: string;
  selectedCustomer: Customer | null;
  onSelectCustomer: (customer: Customer | null) => void;
  onAddCustomer: () => void;
  /** Keyed by cart line (product + size), not product alone. */
  onUpdateQty: (lineKey: string, delta: number) => void;
  /** Open the size picker to move a sized line to another size. */
  onChangeSize: (lineKey: string) => void;
  onRemove: (lineKey: string) => void;
  onInfo: (product: Product) => void;
  onClear: () => void;
  onCheckout: () => void;
  onPrintProForma: () => void;
  subtotal: number;
  tax: number;
  taxRate: number;
  taxIncluded: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the checkout totals hide the tax amount
   * (and the ex-tax subtotal split) — the total is unchanged. The tax
   * on/off switch stays, because it decides whether tax is charged at
   * all, not how it is displayed; it just shows no amount next to it.
   * Defaults to true.
   */
  showTax?: boolean;
  taxEnabled: boolean;
  onToggleTax: () => void;
  /** `pos:discount` still gates the tax toggle above; discounts no
      longer use it — they need an approved request (below). */
  canDiscount: boolean;
  /** Discount amount the approved request takes off (₦0 unless approved). */
  discountAmount: number;
  /** The open discount request for this sale, if one was asked for. */
  discountRequest: DiscountRequest | null;
  /** Open the request modal. */
  onRequestDiscount: () => void;
  /** Cancel the open discount request. */
  onCancelDiscountRequest: () => void;
  total: number;
  className?: string;
  onCloseMobile?: () => void;
  /** `fullscreen` is used by the mobile cart sheet; desktop keeps the side panel. */
  variant?: 'panel' | 'fullscreen';
}

export function CartPanel({
  cart,
  customers,
  totalItems,
  activeBranchName,
  selectedCustomer,
  onSelectCustomer,
  onAddCustomer,
  onUpdateQty,
  onChangeSize,
  onRemove,
  onInfo,
  onClear,
  onCheckout,
  onPrintProForma,
  subtotal,
  tax,
  taxRate,
  taxIncluded,
  showTax = true,
  taxEnabled,
  onToggleTax,
  discountAmount,
  canDiscount,
  discountRequest,
  onRequestDiscount,
  onCancelDiscountRequest,
  total,
  className = '',
  onCloseMobile,
  variant = 'panel',
}: CartPanelProps) {
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');

  const filteredCustomers = customers.filter((customer) => {
    const query = customerSearch.toLowerCase();
    return (
      customer.name.toLowerCase().includes(query) ||
      customer.email?.toLowerCase().includes(query) ||
      customer.phone?.includes(customerSearch)
    );
  });

  // The toggle only adds tax on top when selling prices exclude it, and it
  // starts off. When prices include tax it is disabled (off): the tax
  // portion is already in the selling price and is shown, never added.
  const taxIsOn = !taxIncluded && taxEnabled && canDiscount;
  const taxToggleDisabled = taxIncluded || !canDiscount;
  // Receipt identity: included mode shows the ex-tax subtotal, then the
  // included tax brings it back to the selling-price subtotal. When the
  // shop hides tax from the checkout, the subtotal is the selling
  // prices — otherwise subtotal + no tax row would not add up to the total.
  const displaySubtotal =
    showTax && taxIncluded ? Math.round((subtotal - tax) * 100) / 100 : subtotal;

  const panelShape =
    variant === 'fullscreen'
      ? 'h-full w-full bg-[var(--card)]'
      : 'rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-xs)] md:w-[360px] md:flex-shrink-0 xl:w-[400px]';

  const selectCustomer = (customer: Customer) => {
    onSelectCustomer(customer);
    setCustomerSearch('');
    setIsCustomerDropdownOpen(false);
  };

  return (
    <aside
      className={`flex flex-col overflow-hidden ${panelShape} ${className}`}
      aria-label="Current sale"
    >
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
        <div className="min-w-0">
          <div className="text-[14px] font-bold text-[var(--text)]">Current sale</div>
          <div className="mt-0.5 truncate text-[11px] text-subtle">
            {totalItems} item{totalItems !== 1 ? 's' : ''}
            {activeBranchName ? ` · ${activeBranchName}` : ''}
          </div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          {cart.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="flex h-8 items-center gap-1 rounded-md px-2 text-[11.5px] font-semibold text-subtle transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
            >
              <IconTrash size={12} /> Clear
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close sale"
              className="icon-btn icon-btn-sm"
            >
              <IconX size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Customer ------------------------------------------------------- */}
      <div className="relative flex-shrink-0 border-b border-[var(--border)] px-3 py-2.5">
        {selectedCustomer ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-2)] p-2.5">
            <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[11px] font-extrabold text-white">
              {selectedCustomer.name.split(' ').map((part) => part[0]).join('')}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-[var(--text)]">
                {selectedCustomer.name}
              </div>
              <span className={`mt-0.5 inline-flex rounded px-1.5 py-0.5 text-[9px] font-bold ${tierBadge[selectedCustomer.tier] ?? tierBadge.bronze}`}>
                ★ {selectedCustomer.tier} member
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSelectCustomer(null)}
              aria-label="Remove customer from sale"
              className="flex h-7 w-7 items-center justify-center rounded-md text-subtle transition-colors hover:text-[var(--danger)]"
            >
              <IconXCircle size={16} />
            </button>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setIsCustomerDropdownOpen((open) => !open)}
              aria-expanded={isCustomerDropdownOpen}
              className="flex h-10 w-full items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12.5px] text-muted transition-all hover:border-[var(--border-strong)] hover:text-[var(--text)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <IconUser size={14} />
                <span className="truncate">Add customer <span className="font-bold text-[var(--danger)]">(required)</span></span>
              </span>
              <IconChevronDown size={14} />
            </button>
            {cart.length > 0 && (
              <div className="mt-1.5 text-[11px] font-medium leading-relaxed text-[var(--danger)]">
                A customer is required — select one or add a new customer before checkout.
              </div>
            )}

            {isCustomerDropdownOpen && (
              <div className="absolute left-3 right-3 top-full z-30 mt-1 max-h-[min(20rem,50dvh)] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-strong)] bg-[var(--card)] shadow-[var(--shadow-lg)]">
                <div className="border-b border-[var(--border)] p-2">
                  <input
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none placeholder:text-subtle focus:border-[var(--primary)]"
                    placeholder="Search by name or phone…"
                    value={customerSearch}
                    onChange={(event) => setCustomerSearch(event.target.value)}
                    autoFocus
                  />
                </div>
                <div className="scroll-area max-h-60 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomerDropdownOpen(false);
                      onAddCustomer();
                    }}
                    className="flex w-full items-center gap-2.5 border-b border-[var(--border)] px-3 py-2.5 text-left transition-colors hover:bg-[var(--success-soft)]"
                  >
                    <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--success-soft)] text-[var(--success)]">
                      <IconPlus size={13} />
                    </div>
                    <div className="text-[13px] font-semibold text-[var(--success)]">Add new customer</div>
                  </button>

                  {filteredCustomers.length === 0 ? (
                    <div className="px-3 py-4 text-center text-[12px] text-subtle">No customers found</div>
                  ) : (
                    filteredCustomers.map((customer) => (
                      <button
                        key={customer.id}
                        type="button"
                        onClick={() => selectCustomer(customer)}
                        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-[var(--input-bg)]"
                      >
                        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[10px] font-extrabold text-white">
                          {customer.name.split(' ').map((part) => part[0]).join('')}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold text-[var(--text)]">{customer.name}</div>
                          <div className="truncate text-[11px] text-subtle">{customer.phone}</div>
                        </div>
                        <span className={`inline-flex flex-shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${tierBadge[customer.tier] ?? tierBadge.bronze}`}>
                          ★ {customer.tier}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Lines ---------------------------------------------------------- */}
      <div className="scroll-area flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5">
        {cart.length === 0 && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center text-subtle">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--input-bg)]">
              <IconPackage size={21} />
            </div>
            <div className="text-[13px] font-semibold text-muted">No items in this sale</div>
            <div className="max-w-[220px] text-[11.5px] leading-relaxed">
              Scan a barcode or tap a product to start a sale.
            </div>
          </div>
        )}

        {cart.map((item) => {
          const lineKey = cartLineKey(item.id, item.selectedSize);
          const atStockLimit = item.qty >= item.sizeStock;
          const lineSize = sizeLabel(item.sex, item.selectedSize);
          const lineName = lineSize ? `${item.name} (${lineSize})` : item.name;
          return (
            <div
              key={lineKey}
              className="flex gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-2.5"
            >
              <div className="h-11 w-11 flex-shrink-0 overflow-hidden rounded-lg bg-[var(--input-bg)]">
                {item.image ? (
                  <img src={item.image} alt={item.name} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-subtle">
                    <IconPackage size={18} />
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 truncate text-[12.5px] font-bold text-[var(--text)]">{item.name}</div>
                  <div className="flex-shrink-0 text-[12.5px] font-extrabold tabular-nums text-[var(--text)]">
                    {formatMoney(item.price * item.qty)}
                  </div>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] tabular-nums text-subtle">
                  <span>
                    {formatMoney(item.price)} each{item.sku ? ` · ${item.sku}` : ''}
                  </span>
                  {lineSize && (
                    <button
                      type="button"
                      onClick={() => onChangeSize(lineKey)}
                      title={`Change size for ${item.name} (currently ${lineSize})`}
                      aria-label={`Change size for ${item.name}, currently ${lineSize}`}
                      className="flex items-center gap-0.5 rounded-md bg-[var(--primary-soft)] px-1.5 py-px text-[9.5px] font-extrabold text-[var(--primary)] transition-all hover:bg-[var(--primary)] hover:text-white active:scale-95"
                    >
                      {lineSize} · Change <IconChevronDown size={10} />
                    </button>
                  )}
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateQty(lineKey, -1)}
                      aria-label={`Decrease quantity of ${lineName}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-muted transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)] active:scale-95"
                    >
                      <IconMinus size={12} />
                    </button>
                    <span className="min-w-[26px] text-center text-[13px] font-extrabold tabular-nums text-[var(--text)]">
                      {item.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(lineKey, 1)}
                      disabled={atStockLimit}
                      title={atStockLimit ? `Only ${item.sizeStock} of ${lineName} in stock` : `Add another ${lineName}`}
                      aria-label={`Increase quantity of ${lineName}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-muted transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40 active:scale-95"
                    >
                      <IconPlus size={12} />
                    </button>
                  </div>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => onInfo(item)}
                      aria-label={`View info for ${item.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-[var(--input-bg)] hover:text-[var(--primary)]"
                    >
                      <IconInfo size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(lineKey)}
                      aria-label={`Remove ${lineName} from sale`}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    >
                      <IconTrash size={13} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Totals --------------------------------------------------------- */}
      <div className="flex-shrink-0 border-t border-[var(--border)] bg-[var(--surface-2)] p-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex justify-between text-[12.5px] text-muted">
            <span>{showTax && taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal'}</span>
            <span className="tabular-nums">{formatMoney(displaySubtotal)}</span>
          </div>

          <div className="flex items-center justify-between text-[12.5px] text-muted">
            <span className="flex items-center gap-2">
              {/* When the shop hides tax from the checkout, the switch
                  stays (it decides whether tax is charged, not how it is
                  displayed) but no rate or amount is shown next to it. */}
              {showTax ? taxLabel(taxRate, taxIncluded) : 'Tax'}
              <button
                type="button"
                role="switch"
                aria-checked={taxIsOn}
                aria-label="Add tax on top of this sale"
                disabled={taxToggleDisabled}
                onClick={onToggleTax}
                title={
                  taxIncluded
                    ? 'Prices include tax — the tax portion is worked out for the order, never added on top'
                    : !canDiscount
                      ? 'Manager approval (pos:discount) required to add tax'
                      : taxEnabled
                        ? 'Turn tax off for this sale'
                        : 'Add tax on top of this sale'
                }
                className={`relative h-5 w-9 flex-shrink-0 rounded-full transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
                  taxIsOn ? 'bg-[var(--success)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                    taxIsOn ? 'left-[18px]' : 'left-0.5'
                  }`}
                />
              </button>
            </span>
            {showTax && <span className="tabular-nums">{formatMoney(tax)}</span>}
          </div>

          {/* Discounts are by approval, never by toggle: the till asks
              and a super admin / admin approves. The section shows the
              request state; only an approved request takes money off. */}
          <DiscountSection
            request={discountRequest}
            discountAmount={discountAmount}
            onRequest={onRequestDiscount}
            onCancel={onCancelDiscountRequest}
          />

          <div className="my-1 h-px bg-[var(--border)]" />

          <div className="flex items-baseline justify-between">
            <span className="text-[14px] font-bold text-[var(--text)]">Total due</span>
            <span className="text-[25px] font-extrabold leading-none tabular-nums text-[var(--text)]">
              {formatMoney(total)}
            </span>
          </div>

          {taxIncluded && showTax && cart.length > 0 && (
            <div className="text-[10.5px] leading-relaxed text-subtle">
              Prices include tax — the customer pays the selling price; the tax
              portion above is shown on the receipt, not added on top.
            </div>
          )}
          {!canDiscount && !taxIncluded && cart.length > 0 && (
            <div className="text-[10.5px] leading-relaxed text-subtle">
              Manager approval (pos:discount) is required to add tax.
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onCheckout}
          disabled={cart.length === 0}
          className="mt-3 flex h-[52px] w-full items-center justify-between gap-3 rounded-xl bg-[var(--primary)] px-4 text-white shadow-[var(--shadow-sm)] transition-all hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span className="text-[14px] font-bold">Charge</span>
          <span className="flex items-center gap-1 text-[15px] font-extrabold tabular-nums">
            {formatMoney(total)} <IconChevronRight size={16} />
          </span>
        </button>

        <button
          type="button"
          onClick={onPrintProForma}
          disabled={cart.length === 0}
          title="Print a pro-forma receipt for the open sale"
          className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-lg text-[11.5px] font-semibold text-subtle transition-colors hover:bg-[var(--input-bg)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <IconPrinter size={13} /> Print pro-forma receipt
        </button>
      </div>
    </aside>
  );
}
