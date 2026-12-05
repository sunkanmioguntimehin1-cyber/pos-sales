'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { IconMail, IconPrinter } from '@/components/ui/Icons';
import { Customer, CartItem } from './types';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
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
        <>
          <button onClick={onClose} className="btn btn-secondary">
            Done
          </button>
          <button
            onClick={handlePrint}
            className="btn btn-primary flex items-center gap-2"
          >
            <IconPrinter size={14} /> Print Receipt
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <SectionBar title="Receipt preview" />
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
          {cart.map((item) => (
            <div key={item.id} className="mb-2 flex justify-between gap-3 text-[12px]">
              <span className="min-w-0 truncate text-[var(--text)]">
                {item.name} <span className="text-subtle">× {item.qty}</span>
              </span>
              <span className="tabular-nums text-muted">{formatMoney(item.price * item.qty)}</span>
            </div>
          ))}
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <div className="flex justify-between text-[12px] text-muted">
              <span>Subtotal</span>
              <span className="tabular-nums">{formatMoney(subtotal)}</span>
            </div>
            <div className="flex justify-between text-[12px] text-muted">
              <span>Tax ({taxRate.toFixed(2)}%){taxIncluded ? ' · included' : ''}</span>
              <span className="tabular-nums">{formatMoney(tax)}</span>
            </div>
            {discount > 0 && (
              <div className="flex justify-between text-[12px] text-[var(--warning)]">
                <span>Discount{discountRate > 0 ? ` (${discountRate.toFixed(2)}%)` : ''}</span>
                <span className="tabular-nums">-{formatMoney(discount)}</span>
              </div>
            )}
            <div className="mt-1 flex justify-between text-[15px] font-bold text-[var(--text)]">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(total)}</span>
            </div>
          </div>
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            {orderNumber && (
              <div className="flex justify-between text-[11px] text-muted">
                <span>Order</span>
                <span className="font-mono text-[var(--text)]">{orderNumber}</span>
              </div>
            )}
            <div className="flex justify-between gap-4 text-[11px] text-muted">
              <span className="flex-shrink-0">Payment</span>
              {/* Split labels are long ("Split: Cash … + Transfer (Bank) …") — let them wrap. */}
              <span className="text-right break-words text-[var(--text)]">{paymentMethod}</span>
            </div>
            <div className="flex justify-between text-[11px] text-muted">
              <span>Cashier</span>
              <span className="text-[var(--text)]">{staffName}</span>
            </div>
            {customer && (
              <div className="flex justify-between text-[11px] text-muted">
                <span>Customer</span>
                <span className="text-[var(--text)]">{customer.name}</span>
              </div>
            )}
          </div>
        </div>

        <SectionBar title="Email receipt" />
        <div>
          <label htmlFor="receipt-email" className={formLabelCls}>
            Email Address
          </label>
          <input
            id="receipt-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input w-full"
            placeholder="customer@email.com"
            disabled
            title="Email receipts are not set up yet"
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              disabled
              title="Email receipts are not set up yet — print the receipt instead"
              className="btn btn-secondary flex cursor-not-allowed items-center gap-2 opacity-50"
            >
              <IconMail size={14} /> Send Receipt
            </button>
            <span className="text-[11px] text-subtle">
              Email receipts are not set up yet — print the receipt instead.
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}
