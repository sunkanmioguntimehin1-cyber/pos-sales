import JsBarcode from 'jsbarcode';
import { isEan13 } from './barcode';
import { formatMoney } from './currency';

export interface BarcodeLabelProduct {
  name: string;
  price: number;
  barcode: string;
  /** Size this label is for, when printing a sized product's label. */
  size?: string;
  /** Size range the size belongs to; ''/absent when unsized. */
  sex?: '' | 'female' | 'male';
}

const esc = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Prints a single product barcode label (name, price, scannable barcode with
 * human-readable digits) in its own window, mirroring the inventory stock
 * label — which carries no barcode graphic, so this is the label to stick on
 * the product/shelf for scanning at the till.
 *
 * The bars are rendered by JsBarcode into a detached SVG (EAN-13 for valid
 * 13-digit codes, Code 128 otherwise) at module width 2 with the EAN quiet
 * zone (11 modules left, 7 right) on white, then serialised into the print
 * window so what prints is a vector, not a screenshot.
 *
 * Returns false when the pop-up was blocked or the barcode cannot render,
 * so the caller can tell the user instead of failing silently.
 */
export function printBarcodeLabel(product: BarcodeLabelProduct): boolean {
  const barcode = product.barcode?.trim();
  if (!barcode) return false;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  try {
    JsBarcode(svg, barcode, {
      format: isEan13(barcode) ? 'EAN13' : 'CODE128',
      width: 2,
      height: 60,
      displayValue: true,
      background: '#ffffff',
      lineColor: '#000000',
      fontSize: 16,
      textMargin: 2,
      marginTop: 6,
      marginBottom: 6,
      marginLeft: 22,
      marginRight: 14,
    });
  } catch {
    return false;
  }
  const svgMarkup = new XMLSerializer().serializeToString(svg);

  const win = window.open('', '_blank', 'width=380,height=340');
  if (!win) return false;
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Barcode label ${esc(barcode)}</title>
    <style>@page{margin:6mm}body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;max-width:70mm;text-align:center}
    h1{font-size:15px;margin:0 0 2px;word-break:break-word}.price{font-size:16px;font-weight:700;margin:0 0 4px}
    svg{max-width:100%;height:auto}</style></head>
    <body><h1>${esc(product.name || 'Product')}</h1>
    ${product.size ? `<p class="price">${esc(`${product.sex ? `${product.sex[0].toUpperCase()}${product.sex.slice(1)} · ` : ''}Size ${product.size}`)}</p>` : ''}
    <p class="price">${esc(formatMoney(product.price))}</p>
    ${svgMarkup}
    </body></html>`);
  win.document.close();
  win.focus();
  win.setTimeout(() => { win.print(); win.close(); }, 150);
  return true;
}
