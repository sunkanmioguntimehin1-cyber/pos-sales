'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { IconMail, IconPrinter, IconCheck } from '@/components/ui/Icons';
import { Customer, CartItem } from './types';
import { formatMoney } from '@/lib/utils/currency';
import { printReceipt } from '@/lib/utils/printReceipt';
import { useStore } from '@/lib/hooks';

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: Customer | null;
  cart: CartItem[];
  total: number;
  tax: number;
  subtotal: number;
  discount?: number;
  discountRate?: number;
  taxRate?: number;
  taxIncluded?: boolean;
  paymentMethod: string;
  staffName: string;
  orderNumber?: string;
}

/*
 * Register (emerald) styling. Modal renders inline (no portal), so this
 * normally inherits the --reg-* tokens from the .pos-register subtree in
 * POSTerminalScreen. The content/footer roots also carry the `pos-register`
 * class so the tokens resolve even if the modal is ever moved outside that
 * subtree, and every --reg-* reference falls back to an always-defined
 * theme token so light/dark/gold stay readable regardless.
 */
const emeraldBg = 'bg-[var(--reg-emerald-strong,var(--success))]';
const emeraldHover = 'hover:bg-[var(--reg-emerald-hover,var(--success))]';
const emeraldSoft = 'bg-[var(--reg-emerald-soft,var(--success-soft))]';
const emeraldText = 'text-[var(--reg-emerald-text,var(--success))]';
const onEmerald = 'text-[var(--reg-on-emerald,#ffffff)]';
const regBorder = 'border-[var(--reg-border,var(--border))]';
const metaLabel = 'text-[10px] font-extrabold uppercase tracking-[0.14em] text-subtle';

export function ReceiptModal({ isOpen, onClose, customer, cart, total, tax, subtotal, discount = 0, discountRate = 0, taxRate = 8.25, taxIncluded = false, paymentMethod, staffName, orderNumber }: ReceiptModalProps) {
  const { data: store } = useStore();
  const [email, setEmail] = useState(customer?.email ?? '');

  const handlePrint = () => {
    const opened = printReceipt({
      storeName: store?.name,
      orderNumber,
      customerName: customer?.name,
      staffName,
      paymentMethod,
      lines: cart.map((item) => ({
        name: item.name,
        quantity: item.qty,
        unitPrice: item.price,
        totalPrice: item.price * item.qty,
      })),
      subtotal,
      tax,
      taxRate,
      taxIncluded,
      discount,
      discountRate,
      total,
    });
    if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Receipt"
      width="md"
      footer={
        <div className="pos-register flex w-full items-center gap-2.5" style={{ background: 'transparent' }}>
          <button
            onClick={onClose}
            className={`h-[52px] shrink-0 rounded-full border ${regBorder} bg-[var(--reg-panel,var(--card))] px-6 text-[14px] font-bold text-muted transition-colors hover:text-[var(--text)]`}
          >
            Done
          </button>
          <button
            onClick={handlePrint}
            className={`flex h-[52px] flex-1 items-center justify-center gap-2 rounded-full ${emeraldBg} ${emeraldHover} ${onEmerald} text-[15px] font-extrabold shadow-sm transition-all`}
          >
            <IconPrinter size={16} /> Print Receipt
          </button>
        </div>
      }
    >
      <div className="pos-register flex flex-col gap-5" style={{ background: 'transparent' }}>
        <div className="flex flex-col items-center gap-2 pt-1 text-center">
          <div className={`flex h-14 w-14 items-center justify-center rounded-full ${emeraldBg} ${onEmerald} shadow-[0_0_0_6px_var(--reg-emerald-soft,var(--success-soft))]`}>
            <IconCheck size={26} />
          </div>
          <div className="text-[18px] font-extrabold leading-tight text-[var(--text)]">Sale complete</div>
          {orderNumber && (
            <div className={metaLabel}>
              Order <span className="font-mono normal-case tracking-normal text-muted">{orderNumber}</span>
            </div>
          )}
        </div>

        <div>
          <div className={`${metaLabel} mb-2`}>Receipt preview</div>
          <div className={`rounded-[18px] border ${regBorder} bg-[var(--reg-panel,var(--card))] p-5`}>
            {cart.map((item) => (
              <div key={item.id} className="mb-2.5 flex items-center justify-between gap-3 text-[13px] last:mb-0">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-semibold text-[var(--text)]">{item.name}</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-extrabold ${emeraldSoft} ${emeraldText}`}>
                    × {item.qty}
                  </span>
                </span>
                <span className="shrink-0 font-bold tabular-nums text-[var(--text)]">
                  {formatMoney(item.price * item.qty)}
                </span>
              </div>
            ))}
            <div className={`mt-4 border-t border-dashed ${regBorder} pt-3.5`}>
              <div className="flex justify-between py-0.5 text-[13px] text-muted">
                <span>Subtotal</span>
                <span className="font-semibold tabular-nums">{formatMoney(subtotal)}</span>
              </div>
              <div className="flex justify-between py-0.5 text-[13px] text-muted">
                <span>Tax ({taxRate.toFixed(2)}%){taxIncluded ? ' · included' : ''}</span>
                <span className="font-semibold tabular-nums">{formatMoney(tax)}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between py-0.5 text-[13px] font-semibold text-[var(--reg-amber-text,var(--warning))]">
                  <span>Discount{discountRate > 0 ? ` (${discountRate.toFixed(2)}%)` : ''}</span>
                  <span className="tabular-nums">-{formatMoney(discount)}</span>
                </div>
              )}
              <div className={`mt-2.5 flex items-baseline justify-between border-t border-dashed ${regBorder} pt-3`}>
                <span className="text-[15px] font-extrabold text-[var(--text)]">Total</span>
                <span className={`text-[24px] font-extrabold leading-none tabular-nums ${emeraldText}`}>
                  {formatMoney(total)}
                </span>
              </div>
            </div>
            <div className={`mt-4 flex flex-col gap-2 border-t border-dashed ${regBorder} pt-3.5`}>
              {orderNumber && (
                <div className="flex items-center justify-between gap-4">
                  <span className={metaLabel}>Order</span>
                  <span className="font-mono text-[12px] font-bold text-[var(--text)]">{orderNumber}</span>
                </div>
              )}
              <div className="flex items-start justify-between gap-4">
                <span className={`${metaLabel} shrink-0 pt-0.5`}>Payment</span>
                {/* Split labels are long ("Split: Cash … + Transfer (Bank) …") — let them wrap. */}
                <span className="break-words text-right text-[12px] font-bold text-[var(--text)]">{paymentMethod}</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className={metaLabel}>Cashier</span>
                <span className="text-[12px] font-bold text-[var(--text)]">{staffName}</span>
              </div>
              {customer && (
                <div className="flex items-center justify-between gap-4">
                  <span className={metaLabel}>Customer</span>
                  <span className="text-[12px] font-bold text-[var(--text)]">{customer.name}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div>
          <div className={`${metaLabel} mb-2`}>Email receipt</div>
          <label htmlFor="receipt-email" className={`${metaLabel} mb-1.5 block`}>
            Email Address
          </label>
          <input
            id="receipt-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`h-12 w-full rounded-[14px] border ${regBorder} bg-[var(--input-bg)] px-4 text-[14px] font-semibold text-[var(--text)] placeholder:font-normal placeholder:text-subtle disabled:cursor-not-allowed disabled:opacity-60`}
            placeholder="customer@email.com"
            disabled
            title="Email receipts are not set up yet"
          />
          <div className="mt-2.5 flex items-center gap-3">
            <button
              type="button"
              disabled
              title="Email receipts are not set up yet — print the receipt instead"
              className={`flex h-11 shrink-0 cursor-not-allowed items-center gap-2 rounded-full border ${regBorder} bg-[var(--reg-panel,var(--card))] px-5 text-[13px] font-bold text-muted opacity-50`}
            >
              <IconMail size={14} /> Send Receipt
            </button>
            <span className="text-[11px] leading-snug text-subtle">
              Email receipts are not set up yet — print the receipt instead.
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
