'use client';
import { IconStore, IconPackage, IconPlus } from '@/components/ui/Icons';
import { SidePanel } from '@/components/ui/SidePanel';
import { Product } from './types';
import { getProductCategoryName, useProductStock } from '@/lib/hooks';
import { formatMoney } from '@/lib/utils/currency';

interface ProductInfoPanelProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  onAddToCart: (product: Product) => void;
}

/*
 * Register (emerald) styling. SidePanel renders inline (no portal), so this
 * normally inherits the --reg-* tokens from the .pos-register subtree in
 * POSTerminalScreen. The content/footer roots also carry the `pos-register`
 * class so the tokens resolve even if the panel is ever moved outside that
 * subtree, and every --reg-* reference falls back to an always-defined
 * theme token so light/dark/gold stay readable regardless.
 */
const emeraldBg = 'bg-[var(--reg-emerald-strong,var(--success))]';
const emeraldHover = 'hover:bg-[var(--reg-emerald-hover,var(--success))]';
const emeraldSoft = 'bg-[var(--reg-emerald-soft,var(--success-soft))]';
const emeraldText = 'text-[var(--reg-emerald-text,var(--success))]';
const onEmerald = 'text-[var(--reg-on-emerald,#ffffff)]';
const regBorder = 'border-[var(--reg-border,var(--border))]';
const regPanel = 'bg-[var(--reg-panel,var(--card))]';
const metaLabel = 'text-[10px] font-extrabold uppercase tracking-[0.14em] text-subtle';

const stockStatus = (qty: number) => {
  if (qty === 0)
    return {
      label: 'Out',
      color: 'text-[var(--reg-red-text,var(--danger))] bg-[var(--reg-red-soft,var(--danger-soft))]',
    };
  if (qty <= 10)
    return {
      label: 'Low',
      color: 'text-[var(--reg-amber-text,var(--warning))] bg-[var(--reg-amber-soft,var(--warning-soft))]',
    };
  return {
    label: 'In Stock',
    color: 'text-[var(--reg-emerald-text,var(--success))] bg-[var(--reg-emerald-soft,var(--success-soft))]',
  };
};

function StockPill({ qty }: { qty: number }) {
  const status = stockStatus(qty);
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.08em] ${status.color}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {status.label}
    </span>
  );
}

export function ProductInfoPanel({ isOpen, onClose, product, onAddToCart }: ProductInfoPanelProps) {
  // Fetched here rather than passed in: the breakdown is per-product, and the
  // panel is the only thing that ever needed it. It used to be handed an empty
  // array from a stub, which is why "Total Stock" always read 0.
  const { data: stockData, isLoading: isLoadingStock } = useProductStock(product?.id ?? null);

  if (!product) return null;

  const branchInventory = stockData?.stockLevels ?? [];
  const totalStock = stockData?.total ?? 0;
  const outOfStock = product.stock <= 0;

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={onClose}
      title="Product Info"
      width="420px"
      footer={
        <div className="pos-register flex w-full items-center gap-2.5" style={{ background: 'transparent' }}>
          <button
            onClick={onClose}
            className={`h-[52px] shrink-0 rounded-full border ${regBorder} ${regPanel} px-6 text-[14px] font-bold text-muted transition-colors hover:text-[var(--text)]`}
          >
            Close
          </button>
          <button
            onClick={() => { onAddToCart(product); onClose(); }}
            disabled={outOfStock}
            className={`flex h-[52px] flex-1 items-center justify-center gap-2 rounded-full ${emeraldBg} ${emeraldHover} ${onEmerald} text-[15px] font-extrabold shadow-sm transition-all disabled:cursor-not-allowed disabled:opacity-40`}
          >
            <IconPlus size={16} /> Add to Cart
          </button>
        </div>
      }
    >
      <div className="pos-register flex flex-col gap-6" style={{ background: 'transparent' }}>
        <div className={`rounded-[18px] border ${regBorder} ${regPanel} p-5`}>
          <div className="flex items-start gap-4">
            {product.image ? (
              <div className={`h-24 w-24 shrink-0 overflow-hidden rounded-[18px] border ${regBorder} bg-[var(--input-bg)]`}>
                <img src={product.image} alt={product.name} className="h-full w-full object-cover" />
              </div>
            ) : (
              <div
                className={`flex h-24 w-24 shrink-0 items-center justify-center rounded-[18px] text-[34px] font-extrabold ${emeraldSoft} ${emeraldText}`}
                aria-hidden="true"
              >
                {product.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <h3 className="mb-1 text-[18px] font-extrabold leading-snug text-[var(--text)]">{product.name}</h3>
              <div className="mb-2.5 font-mono text-[11px] uppercase tracking-wide text-subtle">{product.sku}</div>
              <div className={`text-[26px] font-extrabold leading-none tabular-nums ${emeraldText}`}>
                {formatMoney(product.price)}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <StockPill qty={product.stock} />
                <span className="text-[12px] font-semibold text-muted">
                  {product.stock} at this location
                </span>
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className={`${metaLabel} mb-2.5`}>Attributes</div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className={`flex items-center gap-3 rounded-[18px] border ${regBorder} ${regPanel} p-3.5`}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--reg-indigo-soft,var(--primary-soft))] text-[var(--reg-indigo-text,var(--primary))]">
                <IconPackage size={16} />
              </div>
              <div className="min-w-0">
                <div className={metaLabel}>Category</div>
                <div className="truncate text-[13px] font-extrabold text-[var(--text)]">
                  {getProductCategoryName(product) || '-'}
                </div>
              </div>
            </div>
            <div className={`flex items-center gap-3 rounded-[18px] border ${regBorder} ${regPanel} p-3.5`}>
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] ${emeraldSoft} ${emeraldText}`}>
                <IconStore size={16} />
              </div>
              <div className="min-w-0">
                <div className={metaLabel}>At This Location</div>
                <div className="text-[13px] font-extrabold tabular-nums text-[var(--text)]">{product.stock}</div>
              </div>
            </div>
            <div className={`flex items-center gap-3 rounded-[18px] border ${regBorder} ${regPanel} p-3.5`}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--reg-amber-soft,var(--warning-soft))] text-[var(--reg-amber-text,var(--warning))]">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                </svg>
              </div>
              <div className="min-w-0">
                <div className={metaLabel}>Barcode</div>
                <div className="truncate text-[13px] font-extrabold text-[var(--text)]">{product.barcode || '-'}</div>
              </div>
            </div>
            <div className={`flex items-center gap-3 rounded-[18px] border ${regBorder} ${regPanel} p-3.5`}>
              <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] ${emeraldSoft} ${emeraldText}`}>
                <IconPackage size={16} />
              </div>
              <div className="min-w-0">
                <div className={metaLabel}>Total Stock</div>
                <div className="text-[13px] font-extrabold tabular-nums text-[var(--text)]">{totalStock} units</div>
              </div>
            </div>
          </div>
        </div>

        <div>
          <div className={`${metaLabel} mb-2.5 flex items-center gap-1.5`}>
            <IconStore size={12} />
            Stock by Location
          </div>
          <div className={`overflow-hidden rounded-[18px] border ${regBorder} ${regPanel}`}>
            <table className="w-full">
              <thead>
                <tr className={emeraldSoft}>
                  <th className={`px-4 py-3 text-left ${metaLabel}`}>Location</th>
                  <th className={`px-4 py-3 text-right ${metaLabel}`}>Qty</th>
                  <th className={`px-4 py-3 text-right ${metaLabel}`}>Status</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingStock && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-[12px] font-semibold text-subtle">
                      Loading stock…
                    </td>
                  </tr>
                )}
                {!isLoadingStock && branchInventory.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-[12px] font-semibold text-subtle">
                      No stock is held at any location yet
                    </td>
                  </tr>
                )}
                {branchInventory.map((level) => (
                  <tr key={level.id} className={`border-t ${regBorder} transition-colors hover:bg-[var(--input-bg)]`}>
                    <td className="px-4 py-3.5 text-[13px] font-bold text-[var(--text)]">
                      <div className="flex items-center gap-2">
                        {level.branchName}
                        {level.branchType === 'head_office' && (
                          <span className="rounded-full bg-[var(--reg-indigo-soft,var(--primary-soft))] px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-[0.08em] text-[var(--reg-indigo-text,var(--primary))]">
                            HQ
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right text-[14px] font-extrabold tabular-nums text-[var(--text)]">
                      {level.quantity}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <StockPill qty={level.quantity} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </SidePanel>
  );
}
