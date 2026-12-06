'use client';
import {
  IconBank,
  IconBanknotes,
  IconCreditCard,
  IconPlus,
  IconTrash,
} from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import type { PaymentMethod, PosTerminalConfig, TransferBank } from '../types';
import {
  PAYMENT_METHOD_LABEL,
  parseAmount,
  sanitiseAmountInput,
  splitPaymentLabel,
  type SplitLine,
  type SplitValidation,
} from '../lib/checkout';

interface SplitTenderProps {
  total: number;
  lines: SplitLine[];
  split: SplitValidation;
  banks: TransferBank[];
  terminals: PosTerminalConfig[];
  methodUsable: Record<PaymentMethod, boolean>;
  methodBlockReason: (method: PaymentMethod) => string | null;
  onChangeMethod: (line: SplitLine, method: PaymentMethod) => void;
  onUpdateLine: (id: string, patch: Partial<SplitLine>) => void;
  onRemoveLine: (id: string) => void;
  onAddLine: (method: PaymentMethod) => void;
  onFillRemaining: (line: SplitLine) => void;
}

const methodIcons = {
  cash: IconBanknotes,
  transfer: IconBank,
  pos: IconCreditCard,
} as const;

export function SplitTender({
  total,
  lines,
  split,
  banks,
  terminals,
  methodUsable,
  methodBlockReason,
  onChangeMethod,
  onUpdateLine,
  onRemoveLine,
  onAddLine,
  onFillRemaining,
}: SplitTenderProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div>
            <div className="text-[9.5px] font-bold uppercase tracking-widest text-subtle">Total</div>
            <div className="mt-0.5 text-[14px] font-extrabold tabular-nums text-[var(--text)]">
              {formatMoney(total)}
            </div>
          </div>
          <div>
            <div className="text-[9.5px] font-bold uppercase tracking-widest text-subtle">Paid</div>
            <div className="mt-0.5 text-[14px] font-extrabold tabular-nums text-[var(--success)]">
              {formatMoney(split.paid)}
            </div>
          </div>
          <div>
            <div className={`text-[9.5px] font-bold uppercase tracking-widest ${split.remaining > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
              {split.change > 0 ? 'Change' : 'Remaining'}
            </div>
            <div
              className={`mt-0.5 text-[14px] font-extrabold tabular-nums ${
                split.remaining > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'
              }`}
            >
              {formatMoney(split.change > 0 ? split.change : split.remaining)}
            </div>
          </div>
        </div>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-[var(--input-bg)]" aria-hidden="true">
          <div
            className={`h-full rounded-full transition-all ${split.remaining > 0 ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`}
            style={{ width: `${total > 0 ? Math.min((split.paid / total) * 100, 100) : 0}%` }}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {lines.map((line, index) => {
          const amount = parseAmount(line.amount);
          return (
            <div key={line.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">
                  Payment {index + 1}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveLine(line.id)}
                  aria-label={`Remove payment line ${index + 1}`}
                  className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-subtle transition-colors hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <IconTrash size={11} /> Remove
                </button>
              </div>

              <div className="mb-2.5 grid grid-cols-3 gap-1.5" role="group" aria-label={`Method for payment line ${index + 1}`}>
                {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map((method) => {
                  const Icon = methodIcons[method];
                  const active = line.method === method;
                  return (
                    <button
                      key={method}
                      type="button"
                      disabled={!methodUsable[method]}
                      onClick={() => onChangeMethod(line, method)}
                      aria-pressed={active}
                      title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
                      className={`flex h-10 items-center justify-center gap-1.5 rounded-lg border-2 text-[11px] font-bold transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
                        active
                          ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]'
                          : 'border-[var(--border)] bg-[var(--card)] text-muted hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <Icon size={14} />
                      {method === 'pos' ? 'POS' : PAYMENT_METHOD_LABEL[method]}
                    </button>
                  );
                })}
              </div>

              {line.method === 'transfer' &&
                (banks.length === 0 ? (
                  <div className="mb-2.5 rounded-lg border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] px-3 py-2 text-[11px] font-medium text-[var(--warning)]">
                    No bank account configured — add one in Settings → Payment Methods.
                  </div>
                ) : (
                  <label className="mb-2.5 block">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">
                      Bank transferred to
                    </span>
                    <select
                      value={line.bankId ?? ''}
                      onChange={(event) => {
                        const bank = banks.find((entry) => entry.id === event.target.value);
                        onUpdateLine(line.id, { bankId: bank?.id, bankName: bank?.bankName });
                      }}
                      className="mt-1 h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-[12.5px] font-semibold text-[var(--text)] outline-none focus:border-[var(--primary)]"
                    >
                      <option value="">Choose a bank…</option>
                      {banks.map((bank) => (
                        <option key={bank.id} value={bank.id}>
                          {bank.bankName}
                          {bank.accountNumber ? ` · ${bank.accountNumber}` : ''}
                          {bank.accountName ? ` · ${bank.accountName}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}

              {line.method === 'pos' &&
                (terminals.length === 0 ? (
                  <div className="mb-2.5 rounded-lg border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] px-3 py-2 text-[11px] font-medium text-[var(--warning)]">
                    No POS terminal configured — add one in Settings → Payment Methods.
                  </div>
                ) : (
                  <label className="mb-2.5 block">
                    <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">
                      POS terminal used
                    </span>
                    <select
                      value={line.terminalId ?? ''}
                      onChange={(event) => {
                        const terminal = terminals.find((entry) => entry.id === event.target.value);
                        onUpdateLine(line.id, {
                          terminalId: terminal?.id,
                          terminalName: terminal?.name,
                        });
                      }}
                      className="mt-1 h-10 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-3 text-[12.5px] font-semibold text-[var(--text)] outline-none focus:border-[var(--primary)]"
                    >
                      <option value="">Choose a terminal…</option>
                      {terminals.map((terminal) => (
                        <option key={terminal.id} value={terminal.id}>
                          {terminal.name}
                          {terminal.provider ? ` · ${terminal.provider}` : ''}
                          {terminal.terminalId ? ` · ${terminal.terminalId}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}

              <div className="flex gap-2">
                <label className="relative flex-1">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[14px] font-bold text-subtle">
                    ₦
                  </span>
                  <input
                    value={line.amount}
                    onChange={(event) =>
                      onUpdateLine(line.id, { amount: sanitiseAmountInput(event.target.value) })
                    }
                    inputMode="decimal"
                    placeholder="0.00"
                    aria-label={`Amount for payment line ${index + 1} (${PAYMENT_METHOD_LABEL[line.method]})`}
                    className="h-11 w-full rounded-lg border-2 border-[var(--border-strong)] bg-[var(--card)] pl-8 pr-3 text-[16px] font-extrabold tabular-nums text-[var(--text)] outline-none transition-colors placeholder:text-subtle focus:border-[var(--primary)]"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onFillRemaining(line)}
                  title="Fill this line with the balance still remaining after the other lines"
                  className="h-11 whitespace-nowrap rounded-lg border border-[color-mix(in_srgb,var(--primary)_35%,transparent)] bg-[var(--primary-soft)] px-3 text-[11.5px] font-bold text-[var(--primary)] transition-all hover:border-[var(--primary)]"
                >
                  Fill remaining
                </button>
              </div>

              {amount > 0 && (
                <div className="mt-1.5 text-[10.5px] tabular-nums text-subtle">
                  {PAYMENT_METHOD_LABEL[line.method]}
                  {line.method === 'transfer' && line.bankName ? ` to ${line.bankName}` : ''}
                  {line.method === 'pos' && line.terminalName ? ` on ${line.terminalName}` : ''}
                  {': '}
                  {formatMoney(amount)}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map((method) => (
          <button
            key={method}
            type="button"
            disabled={!methodUsable[method]}
            onClick={() => onAddLine(method)}
            title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
            className="flex h-10 items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--card)] text-[11.5px] font-bold text-muted transition-all hover:border-[var(--primary)] hover:text-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <IconPlus size={13} /> {method === 'pos' ? 'POS' : PAYMENT_METHOD_LABEL[method]}
          </button>
        ))}
      </div>

      {lines.length > 0 && !split.valid && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5">
          <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-[var(--warning)]">
            Before you can complete
          </div>
          <ul className="list-disc pl-4">
            {split.errors.map((error) => (
              <li key={error} className="text-[11.5px] leading-relaxed text-muted">
                {error}
              </li>
            ))}
          </ul>
        </div>
      )}

      {split.valid && (
        <div className="break-words rounded-lg border border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[var(--success-soft)] px-3 py-2.5 text-[11.5px] font-semibold text-[var(--success)]">
          {splitPaymentLabel(lines, split.change)}
        </div>
      )}

      <p className="text-[10.5px] leading-relaxed text-subtle">
        Enter the amount for each method. Transfer and POS lines can never exceed the remaining
        balance. Only the final cash line may overpay — the excess is change.
      </p>
    </div>
  );
}
