'use client';
import {
  IconCheck,
  IconMail,
  IconPrinter,
  IconReceipt,
  IconUser,
} from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import { taxLabel } from '@/lib/utils/tax';
import { sizeLabel, type CompletedSale, type Customer } from './types';

interface SaleSuccessProps {
  sale: CompletedSale;
  customer: Customer | null;
  changeDue: number;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the success screen hides the tax row.
   * Defaults to true.
   */
  showTax?: boolean;
  onPrint: () => void;
  onEmail: () => void;
  onNewSale: () => void;
}

export function SaleSuccess({
  sale,
  customer,
  changeDue,
  showTax = true,
  onPrint,
  onEmail,
  onNewSale,
}: SaleSuccessProps) {
  return (
    <div className="flex min-h-[calc(100dvh-140px)] items-center justify-center py-4 md:h-[calc(100dvh-96px)] md:min-h-0">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-[var(--shadow-md)]">
        <div className="flex flex-col items-center gap-2 border-b border-[var(--border)] bg-[var(--success-soft)] px-6 py-7 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-[var(--success)] bg-[var(--card)] text-[var(--success)]">
            <IconCheck size={30} strokeWidth={2.2} />
          </div>
          <div className="mt-1 text-[20px] font-extrabold text-[var(--success)]">Payment successful</div>
          <div className="text-[36px] font-extrabold leading-none tabular-nums text-[var(--text)]">
            {formatMoney(sale.total)}
          </div>
          {changeDue > 0 && (
            <div className="mt-1 rounded-lg border border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--card)] px-4 py-2">
              <div className="text-[9.5px] font-bold uppercase tracking-widest text-[var(--success)]">
                Change to give back
              </div>
              <div className="text-[22px] font-extrabold leading-tight tabular-nums text-[var(--success)]">
                {formatMoney(changeDue)}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2 px-5 py-4">
          <div className="flex items-center justify-between gap-4 text-[12px]">
            <span className="flex items-center gap-1.5 text-muted">
              <IconReceipt size={13} /> Order
            </span>
            <span className="font-mono font-semibold text-[var(--text)]">{sale.orderNumber}</span>
          </div>
          <div className="flex items-start justify-between gap-4 text-[12px]">
            <span className="flex-shrink-0 text-muted">Payment</span>
            <span className="break-words text-right font-medium text-[var(--text)]">
              {sale.paymentMethod}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[12px]">
            <span className="flex items-center gap-1.5 text-muted">
              <IconUser size={13} /> Cashier
            </span>
            <span className="text-[var(--text)]">{sale.staffName}</span>
          </div>
          {showTax && (
            <div className="flex items-center justify-between gap-4 text-[12px]">
              <span className="text-muted">{taxLabel(sale.taxRate, sale.taxIncluded)}</span>
              <span className="font-medium tabular-nums text-[var(--text)]">{formatMoney(sale.tax)}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 text-[12px]">
            <span className="text-muted">Customer</span>
            <span className="truncate text-[var(--text)]">{customer?.name ?? 'Walk-in customer'}</span>
          </div>
        </div>

        {sale.lines.length > 0 && (
          <div className="scroll-area max-h-40 overflow-y-auto border-t border-[var(--border)] px-5 py-3">
            {sale.lines.map((line, index) => (
              <div
                key={`${line.name}-${line.size ?? ''}-${index}`}
                className="flex items-start justify-between gap-3 py-1 text-[12px]"
              >
                <span className="min-w-0 truncate text-[var(--text)]">
                  {line.name}
                  {sizeLabel(line.sex, line.size) && (
                    <span className="ml-1.5 rounded-md bg-[var(--primary-soft)] px-1.5 py-px text-[9.5px] font-extrabold text-[var(--primary)]">
                      {sizeLabel(line.sex, line.size)}
                    </span>
                  )}
                  <span className="text-subtle"> × {line.quantity}</span>
                </span>
                <span className="flex-shrink-0 font-semibold tabular-nums text-[var(--text)]">
                  {formatMoney(line.totalPrice)}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-[var(--border)] bg-[var(--surface-2)] p-4">
          <button
            type="button"
            onClick={onNewSale}
            autoFocus
            className="h-11 w-full rounded-xl bg-[var(--primary)] text-[13.5px] font-bold text-white transition-all hover:bg-[var(--primary-hover)]"
          >
            New sale
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onPrint}
              className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-[12px] font-semibold text-[var(--text)] transition-all hover:bg-[var(--card-hover)]"
            >
              <IconPrinter size={13} /> Print receipt
            </button>
            <button
              type="button"
              onClick={onEmail}
              className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-[12px] font-semibold text-[var(--text)] transition-all hover:bg-[var(--card-hover)]"
            >
              <IconMail size={13} /> Email receipt
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
