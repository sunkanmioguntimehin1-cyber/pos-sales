import type {
  PaymentMethod,
  PosTerminalConfig,
  SplitPayment,
  TransferBank,
} from '../types';
import { formatMoney } from '@/lib/utils/currency';

export const ALL_CATEGORIES = 'all';

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Cash',
  transfer: 'Transfer',
  pos: 'POS machine',
};

/** Money is sent with at most 2 decimals to avoid float noise in the schema. */
export const round2 = (value: number) => Math.round(value * 100) / 100;
/** Split validation runs in kobo so 0.1 + 0.2 style float noise can't pass/fail a sale. */
export const toKobo = (value: number) => Math.round(value * 100);

export const parseAmount = (raw: string) => {
  const value = parseFloat(raw);
  return Number.isFinite(value) ? value : 0;
};

/** Keep amount fields to a plain money shape: digits, one dot, 2 decimals. */
export const sanitiseAmountInput = (raw: string) => {
  const cleaned = raw.replace(/[^\d.]/g, '');
  const [whole, ...rest] = cleaned.split('.');
  const decimals = rest.join('').slice(0, 2);
  return rest.length > 0 ? `${whole.slice(0, 9)}.${decimals}` : whole.slice(0, 9);
};

/**
 * One editable split-payment line. `amount` stays a string while the cashier
 * types (so "1500." and an empty field are representable); it is parsed and
 * validated in kobo before the sale can complete. Bank/terminal names are
 * snapshotted alongside their ids so the completed sale label stays truthful
 * even if Settings change afterwards.
 */
export interface SplitLine extends Omit<SplitPayment, 'amount'> {
  amount: string;
}

let splitLineSeq = 0;
export const newSplitLine = (method: PaymentMethod, amount = ''): SplitLine => ({
  id: `split-${Date.now()}-${++splitLineSeq}`,
  method,
  amount,
});

export interface SplitValidation {
  valid: boolean;
  errors: string[];
  /** Sum of every line amount, including a cash overpayment. */
  paid: number;
  /** Still owed before the sale can complete (never negative). */
  remaining: number;
  /** Cash overpayment to hand back, when the final cash line overpays. */
  change: number;
}

/**
 * Split-payment rule (also stated in the UI):
 *  - every line amount must be more than ₦0;
 *  - transfer lines must name a configured bank, POS lines a configured terminal;
 *  - lines are checked in order against the balance still remaining, so
 *    duplicate lines to the same bank/terminal are SUMMED — two ₦4,000
 *    transfers against a ₦5,000 balance fail on the second line, they cannot
 *    each pass against the full remaining amount;
 *  - transfer/POS lines may never exceed the remaining balance (no change can
 *    be given on them);
 *  - only a cash line, and only as the final line, may overpay — the excess
 *    is the change due. A cash overpayment with lines after it is rejected so
 *    later transfer/POS lines can't quietly ride on money already settled.
 */
export function validateSplit(
  lines: SplitLine[],
  total: number,
  enabledBanks: TransferBank[],
  enabledTerminals: PosTerminalConfig[],
): SplitValidation {
  const errors: string[] = [];
  const totalKobo = toKobo(total);
  let paidKobo = 0;
  let changeKobo = 0;

  if (lines.length === 0) errors.push('Add at least one payment line.');

  lines.forEach((line, index) => {
    const amount = parseAmount(line.amount);
    const amountKobo = toKobo(amount);
    const remainingBeforeKobo = totalKobo - paidKobo;
    const label = `Line ${index + 1} (${PAYMENT_METHOD_LABEL[line.method]})`;

    if (amountKobo <= 0) {
      errors.push(`${label}: enter an amount greater than ₦0.`);
    }
    if (line.method === 'transfer') {
      if (!line.bankId) errors.push(`${label}: choose the bank the customer transferred to.`);
      else if (!enabledBanks.some((b) => b.id === line.bankId)) {
        errors.push(`${label}: that bank is no longer available — choose another.`);
      }
    }
    if (line.method === 'pos') {
      if (!line.terminalId) errors.push(`${label}: choose the POS terminal used.`);
      else if (!enabledTerminals.some((t) => t.id === line.terminalId)) {
        errors.push(`${label}: that terminal is no longer available — choose another.`);
      }
    }

    if (amountKobo > 0 && remainingBeforeKobo <= 0) {
      errors.push(`${label}: the sale is already fully paid — remove this line.`);
    } else if (amountKobo > remainingBeforeKobo && remainingBeforeKobo > 0) {
      if (line.method !== 'cash') {
        errors.push(
          `${label}: ${formatMoney(amount)} is more than the ${formatMoney(remainingBeforeKobo / 100)} still remaining. ` +
            'Transfer/POS lines can never exceed the remaining balance.',
        );
      } else if (index !== lines.length - 1) {
        errors.push(
          `${label}: cash can only overpay (for change) as the final line — move it last or reduce it to the remaining balance.`,
        );
      } else {
        changeKobo = amountKobo - remainingBeforeKobo;
      }
    }
    paidKobo += amountKobo;
  });

  const remainingKobo = Math.max(totalKobo - paidKobo, 0);
  if (lines.length > 0 && remainingKobo > 0) {
    errors.push(`${formatMoney(remainingKobo / 100)} is still remaining — the split lines must cover the full total.`);
  }

  return {
    valid: errors.length === 0 && remainingKobo === 0,
    errors,
    paid: paidKobo / 100,
    remaining: remainingKobo / 100,
    change: changeKobo / 100,
  };
}

/** "Split: Cash ₦2,000.00 + Transfer (Access Bank) ₦3,000.00 + POS (Front Desk) ₦1,500.00" */
export function splitPaymentLabel(lines: SplitLine[], change: number) {
  const parts = lines.map((line) => {
    const amount = formatMoney(parseAmount(line.amount));
    if (line.method === 'cash') return `Cash ${amount}`;
    if (line.method === 'transfer') return `Transfer (${line.bankName ?? 'bank'}) ${amount}`;
    return `POS (${line.terminalName ?? 'terminal'}) ${amount}`;
  });
  return `Split: ${parts.join(' + ')}${change > 0 ? ` · Change ${formatMoney(change)}` : ''}`;
}

/**
 * Cash quick-tender amounts: the exact total plus the next few round notes
 * above it, so the cashier never has to type a common denomination by hand.
 */
export function quickCashAmounts(total: number): number[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const notes = [500, 1000, 2000, 5000, 10000, 20000, 50000];
  const amounts = notes
    .map((note) => Math.ceil(total / note) * note)
    .filter((amount) => amount > total);
  return Array.from(new Set(amounts)).slice(0, 5);
}
