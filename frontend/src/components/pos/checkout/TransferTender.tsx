'use client';
import { IconBank, IconCheck } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import type { TransferBank } from '../types';

interface TransferTenderProps {
  total: number;
  banks: TransferBank[];
  selectedBankId: string | null;
  onSelectBank: (id: string) => void;
}

export function TransferTender({
  total,
  banks,
  selectedBankId,
  onSelectBank,
}: TransferTenderProps) {
  const selectedBank = banks.find((bank) => bank.id === selectedBankId) ?? null;

  if (banks.length === 0) {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-[var(--warning-soft)] px-4 py-6 text-center">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[var(--card)] text-[var(--warning)]">
          <IconBank size={19} />
        </div>
        <div className="mt-2 text-[13.5px] font-bold text-[var(--warning)]">No bank account configured</div>
        <div className="mx-auto mt-1 max-w-sm text-[12px] text-muted">
          Add one in Settings → Payment Methods before taking transfers at this till.
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-subtle">
          Which account is the customer paying into?
        </div>
        <div className="flex flex-col gap-2">
          {banks.map((bank) => {
            const selected = selectedBankId === bank.id;
            return (
              <button
                key={bank.id}
                type="button"
                onClick={() => onSelectBank(bank.id)}
                aria-pressed={selected}
                className={`flex w-full items-center gap-3 rounded-xl border-2 px-3.5 py-3 text-left transition-all ${
                  selected
                    ? 'border-[var(--primary)] bg-[var(--primary-soft)]'
                    : 'border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--primary)]'
                }`}
              >
                <span
                  className={`flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full ${
                    selected ? 'bg-[var(--primary)] text-white' : 'bg-[var(--card)] text-muted'
                  }`}
                >
                  <IconBank size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-bold text-[var(--text)]">
                    {bank.bankName}
                  </span>
                  <span className="block truncate text-[11.5px] text-muted">
                    {[bank.accountName, bank.accountNumber].filter(Boolean).join(' · ') ||
                      'Account details in Settings'}
                  </span>
                </span>
                {selected && (
                  <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-white">
                    <IconCheck size={13} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-4 text-center">
        {selectedBank ? (
          <>
            <div className="text-[10px] font-bold uppercase tracking-widest text-subtle">
              Ask the customer to transfer
            </div>
            <div className="mt-1 text-[28px] font-extrabold leading-tight tabular-nums text-[var(--text)]">
              {formatMoney(total)}
            </div>
            <div className="mt-1.5 text-[12.5px] text-muted">
              to <span className="font-bold text-[var(--text)]">{selectedBank.bankName}</span>
              {selectedBank.accountNumber && (
                <>
                  {' · '}
                  <span className="font-mono font-bold text-[var(--text)]">
                    {selectedBank.accountNumber}
                  </span>
                </>
              )}
              {selectedBank.accountName && <> · {selectedBank.accountName}</>}
            </div>
            <div className="mt-2 text-[11px] text-subtle">
              Confirm the alert has landed before completing the sale.
            </div>
          </>
        ) : (
          <div className="py-2 text-[12.5px] text-muted">
            Select a bank above — its account details will show here for the customer.
          </div>
        )}
      </div>
    </div>
  );
}
