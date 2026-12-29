'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { IconMail, IconPrinter } from '@/components/ui/Icons';
import { Customer, CartItem, sizeLabel } from './types';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { formatMoney } from '@/lib/utils/currency';
import { printReceipt } from '@/lib/utils/printReceipt';
import { taxLabel } from '@/lib/utils/tax';
import { useStore, useEmailReceipt } from '@/lib/hooks';

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: Customer | null;
  cart: CartItem[];
  /** Server order lines; preferred over the cart when present. */
  lines?: { name: string; quantity: number; unitPrice: number; totalPrice: number; size?: string; sex?: CartItem['sex'] }[];
  /** Saved order id — required to email the receipt. */
  orderId?: string;
  total: number;
  tax: number;
  subtotal: number;
  discount?: number;
  discountRate?: number;
  taxRate?: number;
  taxIncluded?: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the receipt preview hides the tax row
   * and shows the selling-price subtotal — the total is unchanged.
   * Defaults to true.
   */
  showTax?: boolean;
  paymentMethod: string;
  staffName: string;
  orderNumber?: string;
}

export function ReceiptModal({ isOpen, onClose, customer, cart, lines, orderId, total, tax, subtotal, discount = 0, discountRate = 0, taxRate = 8.25, taxIncluded = false, showTax = true, paymentMethod, staffName, orderNumber }: ReceiptModalProps) {
  const { data: store } = useStore();
  const emailReceipt = useEmailReceipt();
  const [email, setEmail] = useState(customer?.email ?? '');
  const [emailSentTo, setEmailSentTo] = useState<string | null>(null);
  const [emailError, setEmailError] = useState('');

  const displayLines = lines ?? cart.map((item) => ({
    name: item.name, quantity: item.qty, unitPrice: item.price, totalPrice: item.price * item.qty,
    size: item.selectedSize, sex: item.sex,
  }));
  const emailLooksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const canEmail = Boolean(orderId) && emailLooksValid && !emailReceipt.isPending;

  const handleEmailReceipt = async () => {
    if (!orderId) return;
    setEmailError('');
    try {
      const result = await emailReceipt.mutateAsync({ orderId, email: email.trim() });
      setEmailSentTo(result.recipient);
      toast.success(result.message);
    } catch (err) {
      // The sale is already saved; a failed email changes nothing about it.
      const message =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        'The receipt email could not be sent — print the receipt instead.';
      setEmailError(message);
    }
  };

  const handlePrint = () => {
    const opened = printReceipt({
      storeName: store?.name,
      orderNumber,
      customerName: customer?.name,
      staffName,
      paymentMethod,
      lines: displayLines,
      subtotal,
      tax,
      taxRate,
      taxIncluded,
      showTax,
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
          {displayLines.map((item, index) => (
            <div key={`${item.name}-${item.size ?? ''}-${index}`} className="mb-2 flex justify-between gap-3 text-[12px]">
              <span className="min-w-0 truncate text-[var(--text)]">
                {item.name}
                {sizeLabel(item.sex, item.size) && (
                  <span className="text-subtle"> ({sizeLabel(item.sex, item.size)})</span>
                )}{' '}
                <span className="text-subtle">× {item.quantity}</span>
              </span>
              <span className="tabular-nums text-muted">{formatMoney(item.totalPrice)}</span>
            </div>
          ))}
          <div className="mt-3 border-t border-[var(--border)] pt-3">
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
            onChange={(e) => { setEmail(e.target.value); setEmailSentTo(null); setEmailError(''); }}
            className="input w-full"
            placeholder="customer@email.com"
            autoComplete="email"
          />
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={handleEmailReceipt}
              disabled={!canEmail}
              title={
                !orderId
                  ? 'Complete the sale first, then email the receipt'
                  : !emailLooksValid
                    ? 'Enter the customer email address to send the receipt'
                    : 'Email this receipt to the customer'
              }
              className="btn btn-secondary flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <IconMail size={14} /> {emailReceipt.isPending ? 'Sending…' : emailSentTo ? 'Send again' : 'Send Receipt'}
            </button>
            <span className="text-[11px] text-subtle">
              {emailSentTo
                ? `Receipt emailed to ${emailSentTo}.`
                : !customer?.email && !email
                  ? 'This customer has no email on file — enter one to send the receipt.'
                  : 'Sends the saved receipt for this order.'}
            </span>
          </div>
          {emailError && (
            <p className="mt-2 text-[11px]" style={{ color: 'var(--danger)' }}>{emailError}</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
