import { formatMoney } from './currency';
import { taxLabel } from './tax';

export interface ReceiptLine {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  /** Chosen size for sized products; ''/absent when unsized. */
  size?: string;
  /** Size range the size belongs to; ''/absent when unsized. */
  sex?: '' | 'female' | 'male';
}

/** "Female · Size 42" for a sized line, '' for an unsized one. */
export function receiptSizeLabel(line: Pick<ReceiptLine, 'size' | 'sex'>): string {
  if (!line.size) return '';
  const sex = line.sex ? `${line.sex[0].toUpperCase()}${line.sex.slice(1)} · ` : '';
  return `${sex}Size ${line.size}`;
}

export interface ReceiptData {
  storeName?: string;
  orderNumber?: string;
  /** True when printing the open cart before payment completes. */
  isProForma?: boolean;
  customerName?: string;
  staffName?: string;
  paymentMethod?: string;
  lines: ReceiptLine[];
  /** Selling-price subtotal (tax-inclusive when `taxIncluded`). */
  subtotal: number;
  /** Recorded tax amount: extracted portion when included, added tax or ₦0 when not. */
  tax: number;
  /** Rate (%) snapshot from the order; omit only for legacy reprints. */
  taxRate?: number;
  /**
   * True when selling prices include tax: the receipt then shows the
   * ex-tax subtotal and "Tax (rate% included)", and the total is the
   * selling price (less any discount) — tax is never added on top.
   * Omit only for legacy callers; it is then inferred from the totals
   * identity (see below).
   */
  taxIncluded?: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the tax line is left off the printed
   * receipt and the subtotal shows the selling prices. The recorded tax
   * on the order is untouched. Defaults to true; legacy callers that
   * don't pass it keep showing tax.
   */
  showTax?: boolean;
  discount?: number;
  discountRate?: number;
  total: number;
  cashReceived?: number;
  change?: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function row(label: string, value: string, strong = false): string {
  const style = strong ? 'font-weight:700;font-size:14px;' : '';
  return `<div style="display:flex;justify-content:space-between;gap:12px;${style}"><span>${escapeHtml(label)}</span><span style="text-align:right">${escapeHtml(value)}</span></div>`;
}

/**
 * Prints a receipt in a dedicated print window with its own document, so the
 * app shell, sidebar and dark/gold themes never leak onto paper. Sized for
 * 80mm thermal rolls and ordinary A4 alike.
 */
export function printReceipt(data: ReceiptData): boolean {
  const win = window.open('', '_blank', 'width=420,height=640');
  if (!win) return false;

  const lines = data.lines
    .map(
      (line) => `
        <div style="margin:6px 0">
          <div style="font-weight:600">${escapeHtml(line.name)}${receiptSizeLabel(line) ? ` <span style="font-weight:400">(${escapeHtml(receiptSizeLabel(line))})</span>` : ''}</div>
          <div style="display:flex;justify-content:space-between;color:#333">
            <span>${line.quantity} x ${escapeHtml(formatMoney(line.unitPrice))}</span>
            <span>${escapeHtml(formatMoney(line.totalPrice))}</span>
          </div>
        </div>`,
    )
    .join('');

  // Legacy callers (order-history reprint) may not pass the tax snapshot.
  // Infer the mode from the totals identity: included tax leaves
  // total = subtotal − discount, added tax makes
  // total = subtotal + tax − discount. With ₦0 tax both hold and the
  // plain "Tax ₦0.00" row is honest either way.
  const discount = data.discount ?? 0;
  const taxIncluded =
    data.taxIncluded ??
    (data.tax > 0 &&
      Math.abs(data.subtotal - discount - data.total) <
        Math.abs(data.subtotal + data.tax - discount - data.total));
  const showTax = data.showTax ?? true;
  const displaySubtotal =
    showTax && taxIncluded ? Math.round((data.subtotal - data.tax) * 100) / 100 : data.subtotal;
  const meta = [
    data.orderNumber ? row('Order', data.orderNumber) : '',
    row('Date', new Date().toLocaleString()),
    data.customerName ? row('Customer', data.customerName) : '',
    data.staffName ? row('Cashier', data.staffName) : '',
    data.paymentMethod ? row('Payment', data.paymentMethod) : '',
  ].join('');

  win.document.write(`<!doctype html>
<html><head><meta charset="utf-8"><title>Receipt${data.orderNumber ? ` ${escapeHtml(data.orderNumber)}` : ''}</title>
<style>
  @page { margin: 8mm; }
  body { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; color: #000; margin: 0 auto; max-width: 80mm; padding: 4mm 2mm; }
  h1 { font-size: 16px; text-align: center; margin: 0 0 2px; }
  .sub { text-align: center; color: #333; margin-bottom: 8px; }
  .rule { border-top: 1px dashed #000; margin: 8px 0; }
  .thanks { text-align: center; margin-top: 10px; }
</style></head><body>
  <h1>${escapeHtml(data.storeName || 'Store receipt')}</h1>
  <div class="sub">${data.isProForma ? 'Pro forma — not yet paid' : 'Sales receipt'}</div>
  ${meta}
  <div class="rule"></div>
  ${lines || '<div>No items</div>'}
  <div class="rule"></div>
  ${row(showTax && taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal', formatMoney(displaySubtotal))}
  ${showTax ? row(taxLabel(data.taxRate, taxIncluded), formatMoney(data.tax)) : ''}
  ${data.discount && data.discount > 0 ? row(`Discount${data.discountRate ? ` (${data.discountRate.toFixed(2)}%)` : ''}`, `-${formatMoney(data.discount)}`) : ''}
  ${row('Total', formatMoney(data.total), true)}
  ${data.cashReceived !== undefined ? row('Cash received', formatMoney(data.cashReceived)) : ''}
  ${data.change !== undefined && data.change >= 0 ? row('Change', formatMoney(data.change)) : ''}
  <div class="thanks">Thank you for shopping with us!</div>
</body></html>`);
  win.document.close();
  win.focus();
  // Give the new document a tick to lay out before opening the dialog.
  win.setTimeout(() => {
    win.print();
    win.close();
  }, 150);
  return true;
}
