'use client';
import {
  IconBank,
  IconBanknotes,
  IconCreditCard,
  IconSplit,
} from '@/components/ui/Icons';
import type { PayView, PaymentMethod } from '../types';

interface MethodPickerProps {
  payView: PayView;
  onChange: (view: PayView) => void;
  cashEnabled: boolean;
  transferEnabled: boolean;
  posEnabled: boolean;
  availableMethods: number;
  methodBlockReason: (method: PaymentMethod) => string | null;
  isLoadingStore: boolean;
}

const methodHints: Record<Exclude<PayView, 'split'>, string> = {
  cash: 'Notes and change',
  transfer: 'Bank transfer',
  pos: 'Card terminal',
};

export function MethodPicker({
  payView,
  onChange,
  cashEnabled,
  transferEnabled,
  posEnabled,
  availableMethods,
  methodBlockReason,
  isLoadingStore,
}: MethodPickerProps) {
  const splitEnabled = availableMethods >= 2;

  const tiles: {
    view: PayView;
    label: string;
    hint: string;
    Icon: typeof IconBanknotes;
    enabled: boolean;
    title?: string;
  }[] = [
    {
      view: 'cash',
      label: 'Cash',
      hint: methodHints.cash,
      Icon: IconBanknotes,
      enabled: cashEnabled,
      title: methodBlockReason('cash') ?? undefined,
    },
    {
      view: 'transfer',
      label: 'Transfer',
      hint: methodHints.transfer,
      Icon: IconBank,
      enabled: transferEnabled,
      title: methodBlockReason('transfer') ?? undefined,
    },
    {
      view: 'pos',
      label: 'POS machine',
      hint: methodHints.pos,
      Icon: IconCreditCard,
      enabled: posEnabled,
      title: methodBlockReason('pos') ?? undefined,
    },
    {
      view: 'split',
      label: 'Split',
      hint: 'Multiple methods',
      Icon: IconSplit,
      enabled: splitEnabled,
      title: splitEnabled
        ? 'Split this sale across more than one payment method'
        : 'Split payment needs at least two usable payment methods',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
      {tiles.map(({ view, label, hint, Icon, enabled, title }) => {
        const active = payView === view;
        return (
          <button
            key={view}
            type="button"
            disabled={!enabled}
            onClick={() => onChange(view)}
            title={title}
            aria-pressed={active}
            className={`flex min-h-[92px] flex-col items-center justify-center gap-1.5 rounded-xl border-2 px-2 py-3 text-center transition-all ${
              active
                ? 'border-[var(--primary)] bg-[var(--primary-soft)]'
                : 'border-[var(--border)] bg-[var(--card)] hover:border-[var(--border-strong)] hover:bg-[var(--card-hover)]'
            } disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-[var(--border)] disabled:hover:bg-[var(--card)]`}
          >
            <span
              className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
                active
                  ? 'bg-[var(--primary)] text-white'
                  : 'bg-[var(--input-bg)] text-muted'
              }`}
            >
              <Icon size={18} />
            </span>
            <span className={`text-[12.5px] font-bold ${active ? 'text-[var(--primary)]' : 'text-[var(--text)]'}`}>
              {label}
            </span>
            <span className="text-[10.5px] leading-tight text-subtle">
              {isLoadingStore && !enabled ? 'Loading settings…' : enabled ? hint : 'Unavailable'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
