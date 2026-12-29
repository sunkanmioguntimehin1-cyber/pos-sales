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
 * Renders one barcode into a serialised SVG string (EAN-13 for valid
 * 13-digit codes, Code 128 otherwise), or null when the code cannot
 * render. Shared by the single- and multi-label printers so both print
 * the same bars.
 */
function renderBarcodeSvg(barcode: string, compact: boolean): string | null {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  try {
    JsBarcode(svg, barcode, {
      format: isEan13(barcode) ? 'EAN13' : 'CODE128',
      width: 2,
      height: compact ? 48 : 60,
      displayValue: true,
      background: '#ffffff',
      lineColor: '#000000',
      fontSize: compact ? 13 : 16,
      textMargin: 2,
      marginTop: 6,
      marginBottom: 6,
      marginLeft: 22,
      marginRight: 14,
    });
  } catch {
    return null;
  }
  return new XMLSerializer().serializeToString(svg);
}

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

  const svgMarkup = renderBarcodeSvg(barcode, false);
  if (!svgMarkup) return false;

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

export interface BarcodeLabelsResult {
  /** False when the print pop-up was blocked or no label could be rendered. */
  opened: boolean;
  /** How many labels went into the print window (copies included). */
  printed: number;
  /** Products skipped because they have no barcode or it would not render. */
  skipped: number;
}

/**
 * Prints many product barcode labels in ONE print window, laid out in a
 * grid of ~70mm labels (two across on A4) with each label kept whole —
 * `break-inside: avoid` so a label never splits across a page. One label
 * per product: sizes share the product's barcode, so a sized product
 * still gets a single label.
 *
 * `copies` repeats every label that many times (clamped 1–10). Products
 * with no barcode, or a barcode JsBarcode refuses, are counted in
 * `skipped` and left out. Returns `opened: false` when the pop-up was
 * blocked or nothing could be rendered, so the caller can say so instead
 * of failing silently.
 */
export function printBarcodeLabels(products: BarcodeLabelProduct[], copies = 1): BarcodeLabelsResult {
  const perLabel = Math.min(10, Math.max(1, Math.floor(copies) || 1));
  const labels: string[] = [];
  let skipped = 0;

  for (const product of products) {
    const barcode = product.barcode?.trim();
    if (!barcode) {
      skipped += 1;
      continue;
    }
    const svgMarkup = renderBarcodeSvg(barcode, true);
    if (!svgMarkup) {
      skipped += 1;
      continue;
    }
    const label = `<div class="label"><div class="name">${esc(product.name || 'Product')}</div>` +
      `<div class="price">${esc(formatMoney(product.price))}</div>${svgMarkup}</div>`;
    for (let i = 0; i < perLabel; i += 1) labels.push(label);
  }

  if (labels.length === 0) return { opened: false, printed: 0, skipped };

  const win = window.open('', '_blank', 'width=800,height=600');
  if (!win) return { opened: false, printed: 0, skipped };
  win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Barcode labels — ${labels.length} label${labels.length === 1 ? '' : 's'}</title>
    <style>@page{size:A4;margin:8mm}
    *{box-sizing:border-box}
    body{font-family:Arial,Helvetica,sans-serif;color:#000;background:#fff;margin:0}
    .grid{display:grid;grid-template-columns:repeat(2,70mm);gap:5mm 4mm;justify-content:center}
    .label{width:70mm;padding:3mm 2mm;text-align:center;break-inside:avoid;page-break-inside:avoid;overflow:hidden}
    .name{font-size:13px;font-weight:700;margin:0 0 1mm;word-break:break-word}
    .price{font-size:14px;font-weight:700;margin:0 0 1mm}
    svg{max-width:100%;height:auto}</style></head>
    <body><div class="grid">${labels.join('')}</div></body></html>`);
  win.document.close();
  win.focus();
  win.setTimeout(() => { win.print(); win.close(); }, 250);
  return { opened: true, printed: labels.length, skipped };
}
