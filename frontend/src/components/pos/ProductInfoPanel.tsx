'use client';
import { IconStore, IconPackage } from '@/components/ui/Icons';
import { SectionBar } from '@/components/shared/SectionBar';
import { SidePanel } from '@/components/ui/SidePanel';
import { Product, isSizedProduct, sexLabel, totalSizeStock } from './types';
import { getProductCategoryName, useProductStock } from '@/lib/hooks';
import { productFullSrc } from '@/lib/utils/productImage';

interface ProductInfoPanelProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  onAddToCart: (product: Product) => void;
}

const stockStatus = (qty: number) => {
  if (qty === 0) return { label: 'Out', color: 'text-[var(--danger)] bg-[var(--danger-soft)]' };
  if (qty <= 10) return { label: 'Low', color: 'text-[var(--warning)] bg-[var(--warning-soft)]' };
  return { label: 'In Stock', color: 'text-[var(--success)] bg-[var(--success-soft)]' };
};

export function ProductInfoPanel({ isOpen, onClose, product, onAddToCart }: ProductInfoPanelProps) {
  // Fetched here rather than passed in: the breakdown is per-product, and the
  // panel is the only thing that ever needed it. It used to be handed an empty
  // array from a stub, which is why "Total Stock" always read 0.
  const { data: stockData, isLoading: isLoadingStock } = useProductStock(product?.id ?? null);

  if (!product) return null;

  const branchInventory = stockData?.stockLevels ?? [];
  const totalStock = stockData?.total ?? 0;

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={onClose}
      title="Product Info"
      width="420px"
      footer={
        <>
          <button
            onClick={onClose}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Close
          </button>
          <button
            onClick={() => { onAddToCart(product); onClose(); }}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            {isSizedProduct(product) ? 'Choose Size' : 'Add to Cart'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-5">
          <div className="flex items-start gap-4">
            {productFullSrc(product) ? (
              <div className="h-20 w-20 flex-shrink-0 rounded-xl overflow-hidden bg-[var(--input-bg)] p-1">
                <img src={productFullSrc(product)} alt={product.name} className="h-full w-full object-contain" />
              </div>
            ) : (
              <div className="text-[40px]">📦</div>
            )}
            <div className="flex-1">
              <h3 className="text-[15px] font-bold text-[var(--text)] mb-1">{product.name}</h3>
              <div className="font-mono text-[11px] text-subtle mb-2">{product.sku}</div>
              <div className="text-xl font-extrabold text-[var(--primary)]">₦{product.price.toFixed(2)}</div>
            </div>
          </div>
        </div>

        <div>
          <SectionBar title="Attributes" className="mb-3" />
          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[var(--primary-soft)] flex items-center justify-center text-[var(--primary)]">
                  <IconPackage size={14} />
                </div>
                <div>
                  <div className="text-[10px] text-subtle uppercase">Category</div>
                  <div className="text-[12px] text-[var(--text)] font-semibold">{getProductCategoryName(product) || '-'}</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-purple-500/10 flex items-center justify-center text-purple-400">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10"/>
                  </svg>
                </div>
                <div>
                  <div className="text-[10px] text-subtle uppercase">At This Location</div>
                  <div className="text-[12px] text-[var(--text)] font-semibold">
                    {isSizedProduct(product) ? totalSizeStock(product) : product.stock}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[var(--warning-soft)] flex items-center justify-center text-[var(--warning)]">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                  </svg>
                </div>
                <div>
                  <div className="text-[10px] text-subtle uppercase">Barcode</div>
                  <div className="text-[12px] text-[var(--text)] font-semibold">{product.barcode || '-'}</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[var(--success-soft)] flex items-center justify-center text-[var(--success)]">
                  <IconPackage size={14} />
                </div>
                <div>
                  <div className="text-[10px] text-subtle uppercase">Total Stock</div>
                  <div className="text-[12px] text-[var(--text)] font-semibold">{totalStock} units</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {isSizedProduct(product) && (
          <div>
            <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-3">
              {sexLabel(product.sex) ? `${sexLabel(product.sex)} sizes` : 'Sizes'} at this location
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(product.sizeStocks ?? []).map((entry) => (
                <span
                  key={entry.size}
                  className={`rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold tabular-nums ${
                    entry.quantity <= 0
                      ? 'border-[var(--border)] text-subtle line-through'
                      : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)]'
                  }`}
                >
                  {entry.size}
                  <span className="ml-1.5 text-[10.5px] font-bold text-subtle">
                    {entry.quantity <= 0 ? 'out' : `${entry.quantity} left`}
                  </span>
                </span>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-3 flex items-center gap-2">
            <IconStore size={12} />
            Stock by Location
          </div>
          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl overflow-hidden">
            <table className="w-full">
              <thead>
                <tr className="border-b border-[var(--border)]">
                  <th className="px-4 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Location</th>
                  <th className="px-4 py-2.5 text-right text-[10px] font-bold uppercase tracking-widest text-subtle">Qty</th>
                  <th className="px-4 py-2.5 text-right text-[10px] font-bold uppercase tracking-widest text-subtle">Status</th>
                </tr>
              </thead>
              <tbody>
                {isLoadingStock && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-subtle text-[11px]">
                      Loading stock…
                    </td>
                  </tr>
                )}
                {!isLoadingStock && branchInventory.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-subtle text-[11px]">
                      No stock is held at any location yet
                    </td>
                  </tr>
                )}
                {branchInventory.map((level) => {
                  const status = stockStatus(level.quantity);
                  return (
                    <tr key={level.id} className="border-t border-[var(--border)] hover:bg-[var(--input-bg)]">
                      <td className="px-4 py-3 text-[12px] text-[var(--text)] font-semibold">
                        <div className="flex items-center gap-1.5">
                          {level.branchName}
                          {level.branchType === 'head_office' && (
                            <span className="px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-400 text-[9px] font-bold">
                              HQ
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[12px] text-[var(--text)] font-extrabold text-right tabular-nums">{level.quantity}</td>
                      <td className="px-4 py-3 text-right">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${status.color}`}>
                          {status.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </SidePanel>
  );
}
