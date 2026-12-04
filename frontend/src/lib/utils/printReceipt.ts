import { formatMoney } from './currency';

export interface ReceiptLine {
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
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
  subtotal: number;
  tax: number;
  taxRate?: number;
  taxIncluded?: boolean;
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
          <div style="font-weight:600">${escapeHtml(line.name)}</div>
          <div style="display:flex;justify-content:space-between;color:#333">
            <span>${line.quantity} x ${escapeHtml(formatMoney(line.unitPrice))}</span>
            <span>${escapeHtml(formatMoney(line.totalPrice))}</span>
          </div>
        </div>`,
    )
    .join('');

  const taxLabel = `Tax${data.taxRate !== undefined ? ` (${data.taxRate.toFixed(2)}%)` : ''}${data.taxIncluded ? ' incl.' : ''}`;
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
  ${row('Subtotal', formatMoney(data.subtotal))}
  ${row(taxLabel, formatMoney(data.tax))}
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
