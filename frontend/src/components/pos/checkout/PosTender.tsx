'use client';
import { IconCheck, IconCreditCard } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import type { PosTerminalConfig } from '../types';

interface PosTenderProps {
  total: number;
  terminals: PosTerminalConfig[];
  selectedTerminalId: string | null;
  onSelectTerminal: (id: string) => void;
}

export function PosTender({
  total,
  terminals,
  selectedTerminalId,
  onSelectTerminal,
}: PosTenderProps) {
  const selectedTerminal = terminals.find((terminal) => terminal.id === selectedTerminalId) ?? null;

  if (terminals.length === 0) {
    return (
      <div className="rounded-xl border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-[var(--warning-soft)] px-4 py-6 text-center">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[var(--card)] text-[var(--warning)]">
          <IconCreditCard size={19} />
        </div>
        <div className="mt-2 text-[13.5px] font-bold text-[var(--warning)]">No POS terminal configured</div>
        <div className="mx-auto mt-1 max-w-sm text-[12px] text-muted">
          Add one in Settings → Payment Methods before taking card payments at this till.
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div>
        <div className="mb-2 text-[10px] font-bold uppercase tracking-widest text-subtle">
          Which terminal is the customer paying on?
        </div>
        <div className="flex flex-col gap-2">
          {terminals.map((terminal) => {
            const selected = selectedTerminalId === terminal.id;
            return (
              <button
                key={terminal.id}
                type="button"
                onClick={() => onSelectTerminal(terminal.id)}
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
                  <IconCreditCard size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-bold text-[var(--text)]">
                    {terminal.name}
                  </span>
                  <span className="block truncate text-[11.5px] text-muted">
                    {[
                      terminal.provider,
                      terminal.terminalId ? `Terminal ${terminal.terminalId}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Configured in Settings'}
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
        {selectedTerminal ? (
          <>
            <div className="text-[10px] font-bold uppercase tracking-widest text-subtle">
              Charge on {selectedTerminal.name}
            </div>
            <div className="mt-1 text-[28px] font-extrabold leading-tight tabular-nums text-[var(--text)]">
              {formatMoney(total)}
            </div>
            <div className="mt-1.5 text-[11px] text-subtle">
              Wait for the terminal to approve before completing the sale.
            </div>
          </>
        ) : (
          <div className="py-2 text-[12.5px] text-muted">
            Select a terminal above, then charge the amount due on it.
          </div>
        )}
      </div>
    </div>
  );
}
