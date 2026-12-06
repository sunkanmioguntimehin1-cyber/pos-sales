/**
 * Mirrors the backend generator so the Add Product form can build an EAN-13
 * barcode client-side (12 random digits + EAN/UPC check digit).
 */
export function generateBarcode(): string {
  let body = '';
  for (let i = 0; i < 12; i += 1) {
    body += String(Math.floor(Math.random() * 10));
  }
  return `${body}${ean13CheckDigit(body)}`;
}

/**
 * Generates an EAN-13 that is not in `existing` (barcodes already known to
 * the caller, e.g. a clash found by a catalogue lookup). The backend unique
 * index remains the real enforcement; this just avoids knowingly re-issuing
 * a code that is already taken.
 */
export function generateUniqueBarcode(existing: Iterable<string> = []): string {
  const taken = new Set(existing);
  let barcode = generateBarcode();
  while (taken.has(barcode)) {
    barcode = generateBarcode();
  }
  return barcode;
}

export function ean13CheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    const digit = Number(body[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function isEan13(value: string | undefined | null): boolean {
  if (!value || !/^\d{13}$/.test(value)) return false;
  return Number(value[12]) === ean13CheckDigit(value.slice(0, 12));
}

/**
 * Mirrors the backend's supplied-barcode rule (products.controller.js
 * `barcodeFormatError`) so the form can reject a typed/scanned manufacturer
 * barcode before submitting: 4–64 chars of letters, digits, dot, underscore
 * or hyphen, and a 13-digit value must carry a valid EAN-13 check digit.
 * Returns an error string, or null when acceptable. Blank is an error here
 * because the product forms always save a barcode (generated or supplied);
 * the backend alone treats blank as "generate one for me".
 */
export function barcodeFormatError(value: string | undefined | null): string | null {
  const barcode = (value ?? '').trim();
  if (!barcode) {
    return 'Barcode is required — regenerate one or type/scan the manufacturer barcode';
  }
  if (barcode.length < 4 || barcode.length > 64 || !/^[A-Za-z0-9._-]+$/.test(barcode)) {
    return 'Barcode must be 4-64 characters using only letters, digits, dot, underscore or hyphen';
  }
  if (/^\d{13}$/.test(barcode) && !isEan13(barcode)) {
    return 'Barcode looks like an EAN-13 but its check digit is invalid — check for a mistyped digit';
  }
  return null;
}
