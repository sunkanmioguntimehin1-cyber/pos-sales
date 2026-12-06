'use client';
import { useMemo, useState } from 'react';
import { IconSearch, IconPlus, IconEdit, IconHistory, IconPrinter, IconSliders, IconDownload } from '@/components/ui/Icons';
import { InventoryItem, StockLog, isSizedItem, sexLabel, sizeLabel, worstSize } from './types';
import { useCan } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

interface InventoryTableProps {
  inventory: InventoryItem[];
  logs: StockLog[];
  /** Opens Add Stock (receive units of an existing product into a store). */
  onReceiveStock: () => void;
  onAdjustStock: () => void;
  onViewHistory: (item: InventoryItem) => void;
  onPrint: (item: InventoryItem) => void;
  onExport?: () => void;
  /** Column heading for the location-scoped figure, e.g. "On Hand (HQ)". */
  onHandLabel?: string;
  /**
   * Set when no single location is selected. An adjustment needs one target,
   * and defaulting to head office behind the user's back is how stock ends up
   * in the wrong place.
   */
  adjustDisabledReason?: string;
  /**
   * False when no single location is selected, in which case the company total
   * is already the On Hand figure and a second column would just repeat it.
   */
  showTotal?: boolean;
}

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

const logIcon = (t: string) => t === 'sale' ? '🛍️' : t === 'receive' ? '📦' : t === 'damage' ? '⚠️' : t === 'transfer' ? '↔️' : '🔧';
const logColorCls = (t: string) => t === 'sale' ? 'text-[var(--danger)] bg-[var(--danger-soft)]' : t === 'receive' ? 'text-[var(--success)] bg-[var(--success-soft)]' : t === 'damage' ? 'text-[var(--danger)] bg-[var(--danger-soft)]' : t === 'transfer' ? 'text-[var(--primary)] bg-[var(--primary-soft)]' : 'text-[var(--warning)] bg-[var(--warning-soft)]';
const stockColorCls = (s: string) => s === 'ok' ? 'text-[var(--text)]' : s === 'low' ? 'text-[var(--warning)]' : 'text-[var(--danger)]';
const stockBadge = (item: InventoryItem) => {
  const s = item.status;
  const onHand = item.onHand;
  // Sized rows flag per size (see InventoryScreen), so the badge names
  // the size that triggered it instead of a healthy-looking total.
  const worst = isSizedItem(item) ? worstSize(item) : undefined;
  const sizedDetail = worst ? `size ${worst.size}: ${worst.quantity} left` : null;
  if (s === 'ok')       return <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--success-soft)] text-[var(--success)]">In stock — {onHand} left</span>;
  if (s === 'low')      return <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--warning-soft)] text-[var(--warning)]">Low — {sizedDetail ?? `${onHand} left`}</span>;
  if (s === 'critical') return <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--danger-soft)] text-[var(--danger)]">Critical — {sizedDetail ?? `${onHand} left`}</span>;
  return <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--danger-soft)] text-[var(--danger)]">Out of stock</span>;
};

/** Per-size quantity chips, shaded against the reorder threshold. */
function SizeChips({ item }: { item: InventoryItem }) {
  if (!isSizedItem(item)) return null;
  return (
    <div className="mt-1.5 flex max-w-[340px] flex-wrap items-center gap-1">
      {sexLabel(item.sex) && (
        <span className="text-[10px] font-bold uppercase tracking-wide text-subtle">
          {sexLabel(item.sex)}
        </span>
      )}
      {(item.sizeStocks ?? []).map((entry) => {
        const cls =
          entry.quantity <= 0
            ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
            : item.reorder > 0 && entry.quantity <= item.reorder * 0.25
              ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
              : item.reorder > 0 && entry.quantity <= item.reorder
                ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                : 'bg-[var(--input-bg)] text-muted';
        return (
          <span
            key={entry.size}
            title={`${sizeLabel(item.sex, entry.size)}: ${entry.quantity} on hand`}
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${cls}`}
          >
            {entry.size}
            <span className="font-extrabold">{entry.quantity}</span>
          </span>
        );
      })}
    </div>
  );
}

export function InventoryTable({ inventory, logs, onReceiveStock, onAdjustStock, onViewHistory, onPrint, onExport, onHandLabel = 'On Hand', adjustDisabledReason, showTotal = true }: InventoryTableProps) {
  const [tab, setTab] = useState<'stock' | 'logs'>('stock');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('All');
  // Movement-log size filter ('all' = every entry, sized and unsized).
  const [logSizeFilter, setLogSizeFilter] = useState('all');
  const logSizes = useMemo(
    () =>
      Array.from(new Set(logs.map((log) => log.size).filter((size): size is string => !!size))).sort(
        (a, b) => a.localeCompare(b, undefined, { numeric: true }),
      ),
    [logs],
  );
  const { has } = useCan();
  // Adjusting and receiving stock are the same responsibility (and the same
  // backend permission); creating products is not done from Inventory.
  const canAdjust = has('stock:manage');

  // Real categories off the loaded products. The old list was hardcoded
  // ('Electronics', 'Cases', …) and matched against the product *name*, so
  // picking one silently hid rows that had nothing to do with it.
  const categories = useMemo(
    () => Array.from(new Set(inventory.map(i => i.category))).sort(),
    [inventory],
  );

  const filteredLogs = logs.filter(log =>
    (logSizeFilter === 'all' || log.size === logSizeFilter) &&
    (!search ||
      log.product.toLowerCase().includes(search.toLowerCase()) ||
      log.ref.toLowerCase().includes(search.toLowerCase()) ||
      log.user.toLowerCase().includes(search.toLowerCase()) ||
      (log.size ? `size ${log.size}`.includes(search.toLowerCase()) : false))
  );

  const filtered = inventory.filter(item =>
    (catFilter === 'All' || item.category === catFilter) &&
    (item.name.toLowerCase().includes(search.toLowerCase()) ||
     item.productCode.toLowerCase().includes(search.toLowerCase()) ||
     (item.sex ? item.sex.includes(search.toLowerCase()) : false))
  );

  return (
    <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
      <SectionBar title={tab === 'stock' ? 'Stock levels (this page)' : 'Movement log'} className="rounded-none" />
      <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)] flex-wrap">
        <div className="flex gap-0.5 p-[3px] bg-[var(--surface-2)] rounded-xl border border-[var(--border)] flex-shrink-0">
          {(['stock', 'logs'] as const).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-all border ${
                tab === t ? 'bg-[var(--card)] border-[var(--border-strong)] text-[var(--text)] shadow-sm' : 'bg-transparent border-transparent text-subtle hover:text-muted'
              }`}
            >
              {t === 'stock' ? 'Stock Levels' : 'Movement Log'}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
            <IconSearch size={14} />
          </span>
          <input 
            className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all" 
            placeholder={tab === 'stock' ? "Search this page by name or code…" : "Search logs…"} 
            value={search} 
            onChange={e => setSearch(e.target.value)} 
          />
        </div>
        {tab === 'stock' && (
          <select className={selectCls} value={catFilter} onChange={e => setCatFilter(e.target.value)}>
            <option value="All">All Categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        {tab === 'logs' && logSizes.length > 0 && (
          <select
            className={selectCls}
            value={logSizeFilter}
            onChange={e => setLogSizeFilter(e.target.value)}
            aria-label="Filter movement log by size"
          >
            <option value="all">All sizes</option>
            {logSizes.map(size => <option key={size} value={size}>Size {size}</option>)}
          </select>
        )}
        <div className="flex-1" />
        {tab === 'stock' && (
          <>
            {canAdjust && (
              <button
                onClick={onAdjustStock}
                disabled={!!adjustDisabledReason}
                title={adjustDisabledReason}
                className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--warning)] hover:bg-[var(--warning)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[var(--warning)]"
              >
                <IconSliders size={12} /> Adjust Stock
              </button>
            )}
            {onExport && (
              <button
                onClick={onExport}
                title="Excel list with Product Name, Product Code, Size and Qty columns"
                className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
              >
                <IconDownload size={12} /> Export XLS
              </button>
            )}
            {canAdjust && (
              <button
                onClick={onReceiveStock}
                className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
              >
                <IconPlus size={12} /> Add Stock
              </button>
            )}
          </>
        )}
      </div>

      {tab === 'stock' ? (
        <StockTable
          items={filtered}
          onViewHistory={onViewHistory}
          onPrint={onPrint}
          onHandLabel={onHandLabel}
          showTotal={showTotal}
        />
      ) : (
        <LogsTable logs={filteredLogs} />
      )}

      <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-2)]">
        <span className="text-xs text-subtle">
          {tab === 'stock'
            ? `Showing ${filtered.length} of ${inventory.length} items on this page`
            : `Showing ${filteredLogs.length} of ${logs.length} log entries`
          }
        </span>
      </div>
    </div>
  );
}

function StockTable({ items, onViewHistory, onPrint, onHandLabel, showTotal }: {
  items: InventoryItem[];
  onViewHistory: (item: InventoryItem) => void;
  onPrint: (item: InventoryItem) => void;
  onHandLabel: string;
  showTotal: boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            {[
              'Product',
              'Code',
              onHandLabel,
              ...(showTotal ? ['Total'] : []),
              'Reserved',
              'Available',
              'Reorder Pt.',
              'Status',
              'Actions',
            ].map(h => (
              <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map(item => (
            <tr 
              key={item.id} 
              className={`hover:bg-[var(--input-bg)] transition-colors ${(item.status === 'critical' || item.status === 'out') ? 'bg-[color-mix(in_srgb,var(--danger)_4%,transparent)]' : ''}`}
            >
              <td className="px-3.5 py-3 border-b border-[var(--border)] font-semibold text-[var(--text)] text-[13px]">
                {item.name}
                <SizeChips item={item} />
              </td>
              <td className="px-3.5 py-3 border-b border-[var(--border)]">
                <span className="font-mono text-[11px] text-subtle">{item.productCode}</span>
              </td>
              <td className={`px-3.5 py-3 border-b border-[var(--border)] font-extrabold tabular-nums ${stockColorCls(item.status)}`}>{item.onHand}</td>
              {showTotal && (
                <td className="px-3.5 py-3 border-b border-[var(--border)] text-muted font-semibold tabular-nums text-xs">{item.totalStock}</td>
              )}
              <td className="px-3.5 py-3 border-b border-[var(--border)] text-subtle tabular-nums text-xs">{item.reserved}</td>
              <td className={`px-3.5 py-3 border-b border-[var(--border)] font-extrabold tabular-nums ${stockColorCls(item.status)}`}>{item.available}</td>
              <td className="px-3.5 py-3 border-b border-[var(--border)] text-subtle tabular-nums text-xs">{item.reorder}</td>
              <td className="px-3.5 py-3 border-b border-[var(--border)]">{stockBadge(item)}</td>
              <td className="px-3.5 py-3 border-b border-[var(--border)]">
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => onViewHistory(item)}
                    className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--primary)] hover:bg-[var(--primary-soft)] transition-all"
                    title="View History"
                  >
                    <IconHistory size={14} />
                  </button>
                  <button
                    onClick={() => onPrint(item)}
                    className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--text)] hover:bg-white/5 transition-all"
                    title="Print Label"
                  >
                    <IconPrinter size={14} />
                  </button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LogsTable({ logs }: { logs: StockLog[] }) {
  if (logs.length === 0) {
    return (
      <div className="text-center py-12 text-subtle text-[13px]">
        No stock movements logged yet.
      </div>
    );
  }

  return (
    <div>
      {logs.map((log, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border)] last:border-0">
          <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 text-base ${logColorCls(log.type)}`}>
            {logIcon(log.type)}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
              {log.product}
              {log.size && (
                <span className="rounded-md bg-[var(--primary-soft)] px-1.5 py-px text-[9.5px] font-extrabold text-[var(--primary)]">
                  {sizeLabel(log.sex, log.size)}
                </span>
              )}
            </div>
            <div className="text-[11px] text-subtle mt-px">
              {log.fromBranch && log.toBranch ? `${log.fromBranch} → ${log.toBranch} · ` : ''}{log.ref} · {log.user}
            </div>
          </div>
          <div className="text-right">
            <div className={`text-sm font-extrabold tabular-nums ${log.qty > 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
              {log.qty > 0 ? '+' : ''}{log.qty}
            </div>
            <div className="text-[10px] text-subtle">{log.time}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
