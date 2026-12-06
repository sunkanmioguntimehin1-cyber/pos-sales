'use client';
import { IconBackspace } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import { quickCashAmounts } from '../lib/checkout';

interface CashTenderProps {
  total: number;
  cashInput: string;
  cashNum: number;
  change: number;
  onNumPad: (key: string) => void;
  onSetCash: (value: string) => void;
}

const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'DEL'];

export function CashTender({
  total,
  cashInput,
  cashNum,
  change,
  onNumPad,
  onSetCash,
}: CashTenderProps) {
  const quick = quickCashAmounts(total);
  const hasCash = cashNum > 0;

  return (
    <div className="grid gap-3 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div className="flex flex-col gap-2.5">
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--success)_35%,transparent)] bg-[var(--success-soft)] p-4 text-center">
          <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--success)]">
            Cash received
          </div>
          <div className="mt-1 min-h-[38px] text-[32px] font-extrabold leading-none tabular-nums text-[var(--success)]">
            {formatMoney(cashNum)}
          </div>
          <div className="mt-1.5 text-[11px] text-subtle">
            Tap a quick amount or use the keypad
          </div>
        </div>

        <div
          aria-live="polite"
          className={`rounded-xl border p-4 text-center ${
            hasCash && change >= 0
              ? 'border-[color-mix(in_srgb,var(--success)_35%,transparent)] bg-[var(--success-soft)]'
              : hasCash
                ? 'border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)]'
                : 'border-[var(--border)] bg-[var(--surface-2)]'
          }`}
        >
          {hasCash ? (
            <>
              <div
                className={`text-[10px] font-bold uppercase tracking-widest ${
                  change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                }`}
              >
                {change >= 0 ? 'Change to give back' : 'Still short'}
              </div>
              <div
                className={`mt-1 text-[26px] font-extrabold leading-none tabular-nums ${
                  change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'
                }`}
              >
                {formatMoney(Math.abs(change))}
              </div>
            </>
          ) : (
            <div className="py-1 text-[12px] text-muted">
              Enter the amount the customer handed over to see the change due.
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => onSetCash(total.toFixed(2))}
            className="col-span-3 h-11 rounded-lg bg-[var(--primary)] text-[13px] font-bold text-white transition-all hover:bg-[var(--primary-hover)]"
          >
            Exact — {formatMoney(total)}
          </button>
          {quick.map((amount) => (
            <button
              key={amount}
              type="button"
              onClick={() => onSetCash(String(amount))}
              className="h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] font-semibold tabular-nums text-[var(--text)] transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] hover:text-[var(--primary)]"
            >
              {formatMoney(amount, 0)}
            </button>
          ))}
          {cashInput && (
            <button
              type="button"
              onClick={() => onSetCash('')}
              className="h-10 rounded-lg border border-[var(--border)] bg-transparent text-[12px] font-semibold text-subtle transition-colors hover:text-[var(--danger)]"
            >
              Clear amount
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {KEYPAD.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => onNumPad(key)}
              aria-label={key === 'DEL' ? 'Delete last digit' : key === '.' ? 'Decimal point' : `Key ${key}`}
              className={`h-12 rounded-xl text-[19px] font-bold transition-all active:scale-95 ${
                key === 'DEL'
                  ? 'border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[var(--danger-soft)] text-[13px] text-[var(--danger)]'
                  : 'border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--input-bg)]'
              }`}
            >
              {key === 'DEL' ? (
                <span className="flex items-center justify-center gap-1.5">
                  <IconBackspace size={14} /> Delete
                </span>
              ) : (
                key
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
