/**
 * Sale tax semantics — the till-side mirror of the server rules in
 * backend/src/controllers/orders.controller.js. The server recomputes
 * everything in kobo and its figures win; this helper exists so the cart,
 * checkout summary and receipt show exactly what the server will record.
 *
 * Settings → Tax Settings carries the rate and "Selling prices include
 * tax" (`settings.tax.includedInPrice`):
 *  - Included in price: the customer pays the selling price; tax is never
 *    added on top and cannot be waived at the till. The tax portion inside
 *    the taxable lines, taxable × rate/(100+rate), is extracted and shown
 *    as "Tax (rate% included)" next to the ex-tax subtotal. The POS tax
 *    toggle is disabled (off) in this mode.
 *  - Not included: the POS tax toggle starts OFF, so the default sale has
 *    no tax (₦0 shown honestly). Switching it on adds tax on top of the
 *    taxable lines at the store rate; that deviation from the configured
 *    default needs the `pos:discount` permission (enforced server-side).
 *  - Discount: a percentage of the tax-inclusive gross (selling subtotal
 *    when tax is included, subtotal + added tax when it is not); it does
 *    not change the recorded tax amount. Receipt identities:
 *    included (subtotal − tax) + tax − discount = total;
 *    excluded subtotal + tax − discount = total.
 */

export interface SaleTotalsInput {
  /** Selling-price subtotal of every line, in kobo. */
  subtotalKobo: number;
  /** Selling-price subtotal of taxable lines only, in kobo. */
  taxableKobo: number;
  /** Store tax rate (%). */
  taxRate: number;
  /** True when selling prices already include tax. */
  taxIncluded: boolean;
  /** POS tax toggle; only meaningful when prices exclude tax. */
  taxEnabled: boolean;
  /** Approved discount request's rate (%). */
  discountRate: number;
  /** Whether an approved discount request backs this sale. */
  applyDiscount: boolean;
}

export interface SaleTotals {
  /** Recorded tax amount, in kobo (extracted when included, added when not). */
  taxKobo: number;
  /** Subtotal before discount: selling subtotal, plus added tax if any. */
  grossKobo: number;
  discountKobo: number;
  totalKobo: number;
  /**
   * Subtotal shown on the receipt/summary: ex-tax when prices include tax
   * (subtotal − extracted tax), otherwise the selling subtotal itself.
   */
  exTaxSubtotalKobo: number;
}

export function computeSaleTotals({
  subtotalKobo,
  taxableKobo,
  taxRate,
  taxIncluded,
  taxEnabled,
  discountRate,
  applyDiscount,
}: SaleTotalsInput): SaleTotals {
  const taxKobo =
    taxRate > 0 && taxableKobo > 0
      ? taxIncluded
        ? Math.round(taxableKobo * (taxRate / (100 + taxRate)))
        : taxEnabled
          ? Math.round(taxableKobo * (taxRate / 100))
          : 0
      : 0;
  const grossKobo = taxIncluded ? subtotalKobo : subtotalKobo + taxKobo;
  const discountKobo = applyDiscount ? Math.round(grossKobo * (discountRate / 100)) : 0;
  return {
    taxKobo,
    grossKobo,
    discountKobo,
    totalKobo: grossKobo - discountKobo,
    exTaxSubtotalKobo: taxIncluded ? subtotalKobo - taxKobo : subtotalKobo,
  };
}

/** "7.5" / "8.25" — rate without trailing-zero noise. */
export function formatTaxRate(rate: number): string {
  return Number(rate.toFixed(2)).toString();
}

/**
 * Receipt/summary tax row label: "Tax (7.5% included)" when the amount is
 * the portion already inside the selling prices, "Tax (7.5%)" when it is
 * added on top (or ₦0 because the toggle is off). Rate is omitted only
 * when unknown (legacy reprints without a tax snapshot).
 */
export function taxLabel(taxRate: number | undefined, taxIncluded: boolean): string {
  const rate = taxRate !== undefined && Number.isFinite(taxRate) ? ` (${formatTaxRate(taxRate)}%${taxIncluded ? ' included' : ''})` : taxIncluded ? ' (included)' : '';
  return `Tax${rate}`;
}
