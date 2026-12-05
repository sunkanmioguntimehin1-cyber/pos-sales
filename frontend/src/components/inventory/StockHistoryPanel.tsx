'use client';
import { IconArrowDown, IconArrowUp, IconHistory } from '@/components/ui/Icons';
import { SectionBar } from '@/components/shared/SectionBar';
import { InventoryItem, StockLog } from './types';

interface StockHistoryPanelProps {
  product: InventoryItem;
  logs: StockLog[];
}

const logIcon = (t: string) => {
  switch (t) {
    case 'sale': return '🛍️';
    case 'receive': return '📦';
    case 'correction': return '🔧';
    case 'damage': return '⚠️';
    case 'transfer': return '↔️';
    default: return '📋';
  }
};

const logColorCls = (t: string) => {
  switch (t) {
    case 'sale': return 'text-[var(--danger)] bg-[var(--danger-soft)]';
    case 'receive': return 'text-[var(--success)] bg-[var(--success-soft)]';
    case 'correction': return 'text-[var(--warning)] bg-[var(--warning-soft)]';
    case 'damage': return 'text-[var(--danger)] bg-[var(--danger-soft)]';
    case 'transfer': return 'text-[var(--primary)] bg-[var(--primary-soft)]';
    default: return 'text-muted bg-[var(--input-bg)]';
  }
};

const typeLabel = (t: string) => {
  switch (t) {
    case 'sale': return 'Sale';
    case 'receive': return 'Received';
    case 'correction': return 'Correction';
    case 'damage': return 'Damage';
    case 'transfer': return 'Transfer';
    default: return 'Other';
  }
};

export function StockHistoryPanel({ product, logs }: StockHistoryPanelProps) {
  // Matched by product id: two products can share a name (and historically
  // a SKU), and name-matching mixed their histories together.
  const productLogs = logs.filter((log) => log.productId === product.id);

  return (
    <div className="flex flex-col gap-5">
      <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
        <SectionBar title="Current Stock" className="mb-3" />
        <div className="grid grid-cols-3 gap-3">
          <div className="text-center p-3 bg-[var(--card)] rounded-lg border border-[var(--border)]">
            <div className="text-[10px] text-subtle mb-1">On Hand</div>
            <div className="text-lg font-extrabold text-[var(--text)]">{product.onHand}</div>
          </div>
          <div className="text-center p-3 bg-[var(--card)] rounded-lg border border-[var(--border)]">
            <div className="text-[10px] text-subtle mb-1">Reserved</div>
            <div className="text-lg font-extrabold text-[var(--text)]">{product.reserved}</div>
          </div>
          <div className="text-center p-3 bg-[var(--card)] rounded-lg border border-[var(--border)]">
            <div className="text-[10px] text-subtle mb-1">Available</div>
            <div className="text-lg font-extrabold text-[var(--success)]">{product.available}</div>
          </div>
        </div>
      </div>

      <div>
        <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-3 flex items-center gap-2">
          <IconHistory size={12} />
          Movement History
        </div>
        {productLogs.length === 0 ? (
          <div className="text-center py-8 text-subtle text-[13px]">
            No movement history found for this product
          </div>
        ) : (
          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl overflow-hidden">
            {productLogs.map((log, index) => (
              <div
                key={log.id}
                className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)] last:border-0"
              >
                <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 text-base ${logColorCls(log.type)}`}>
                  {logIcon(log.type)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-semibold text-[var(--text)]">{typeLabel(log.type)}</div>
                  <div className="text-[11px] text-subtle mt-px">
                    {log.fromBranch && log.toBranch ? `${log.fromBranch} → ${log.toBranch} · ` : ''}{log.ref} · {log.user}
                  </div>
                </div>
                <div className="text-right">
                  <div className={`text-sm font-extrabold tabular-nums flex items-center gap-1 ${log.qty > 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
                    {log.qty > 0 ? <IconArrowUp size={12} /> : <IconArrowDown size={12} />}
                    {log.qty > 0 ? '+' : ''}{log.qty}
                  </div>
                  <div className="text-[10px] text-subtle">{log.time}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
        <SectionBar title="Product Info" className="mb-3" />
        <div className="grid grid-cols-2 gap-3 text-[12px]">
          <div>
            <div className="text-subtle">Code</div>
            <div className="text-[var(--text)] font-mono">{product.productCode}</div>
          </div>
          <div>
            <div className="text-subtle">Category</div>
            <div className="text-[var(--text)]">{product.category}</div>
          </div>
          <div>
            <div className="text-subtle">Reorder Point</div>
            <div className="text-[var(--text)]">{product.reorder}</div>
          </div>
          <div>
            <div className="text-subtle">Last Updated</div>
            <div className="text-[var(--text)]">{product.updated}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
