'use client';
import { useState } from 'react';
import { SidePanel } from '@/components/ui/SidePanel';
import { SectionBar } from '@/components/shared/SectionBar';
import toast from 'react-hot-toast';
import { Barcode } from '@/components/ui/Barcode';
import { printBarcodeLabel } from '@/lib/utils/barcodeLabel';
import { Product, getProductCategoryName, getProductCategoryId, categoryPathLabel, enabledStones } from '@/lib/api/products';
import { useCategories } from '@/lib/hooks';
import { productFullSrc } from '@/lib/utils/productImage';

interface ViewProductPanelProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  /** Whether the user may view cost, overhead, operating cost and profit. */
  canViewCost?: boolean;
  /**
   * Whether Edit/Delete show. Defaults to read-only: a branch login
   * viewing its own or another branch's units must not be offered edits
   * the server would reject (`products:manage`).
   */
  canManage?: boolean;
  /**
   * Branch whose units `stock`/`sizeStocks` show, when the list was
   * branch-scoped; null/undefined = company-wide figures.
   */
  stockScopeLabel?: string | null;
  onEdit: (product: Product) => void;
  onDelete: (product: Product) => void;
}

export function ViewProductPanel({ isOpen, onClose, product, canViewCost = true, canManage = false, stockScopeLabel, onEdit, onDelete }: ViewProductPanelProps) {
  const { data: categories = [] } = useCategories();
  const totalStock = product ? (product.totalStock ?? product.stock ?? 0) : 0;
  const isSized = Array.isArray(product?.sizeStocks) && product.sizeStocks.length > 0;
  const [labelPick, setLabelPick] = useState<{ productId: string; size: string } | null>(null);
  const labelSizes = product?.sizeStocks ?? [];
  const labelSize = (labelPick && labelPick.productId === product?.id &&
    labelSizes.some(e => e.size === labelPick.size))
    ? labelPick.size
    : ((labelSizes.find(e => e.quantity > 0) ?? labelSizes[0])?.size ?? '');
  const margin = (p: Product) => {
    const finalPrice = p.price;
    const cost = p.costPrice || 0;
    if (finalPrice === 0) return '0';
    return (((finalPrice - cost) / finalPrice) * 100).toFixed(0);
  };

  const getStatus = (p: Product): string => {
    if (!p.isActive) return 'inactive';
    // Branch-scoped view: status is about that branch's shelf, not the
    // company total.
    const total = stockScopeLabel ? p.stock ?? 0 : p.totalStock ?? p.stock ?? 0;
    if (total === 0) return 'out';
    if (total < (p.lowStockThreshold || 10)) return 'low';
    return 'active';
  };

  const statusBadge = (s: string) => {
    if (s === 'active') return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--success-soft)] text-[var(--success)]">Active</span>;
    if (s === 'low')    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--warning-soft)] text-[var(--warning)]">Low Stock</span>;
    if (s === 'out')    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--danger-soft)] text-[var(--danger)]">Out of Stock</span>;
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">Inactive</span>;
  };

  const handleClose = () => {
    onClose();
  };

  const handlePrintLabel = () => {
    if (!product?.barcode) return;
    const printed = printBarcodeLabel({
      name: product.name,
      price: product.price,
      barcode: product.barcode,
      size: isSized ? (labelSize || undefined) : (product.size || undefined),
      sex: product.sex || '',
    });
    if (!printed) {
      toast.error('Pop-up blocked — allow pop-ups to print the barcode label');
    }
  };

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={handleClose}
      title="Product Details"
      footer={canManage ? (
        <>
          <button 
            onClick={() => product && onDelete(product)} 
            className="h-9 px-4 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white rounded-lg text-[13px] font-semibold transition-all"
          >
            Delete
          </button>
          <button 
            onClick={() => product && onEdit(product)} 
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            Edit Product
          </button>
        </>
      ) : undefined}
    >
      {product && (
        <div className="space-y-5">
          <div className="mx-auto flex aspect-[4/3] w-full max-w-[300px] items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-2">
            {productFullSrc(product) ? (
              <img
                src={productFullSrc(product)}
                alt={product.name}
                className="h-full w-full rounded-lg object-contain"
              />
            ) : (
              <span className="flex flex-col items-center gap-1 text-subtle">
                <span className="text-5xl">📦</span>
                <span className="text-[11px] font-semibold">No image</span>
              </span>
            )}
          </div>

          <div className="flex items-center justify-between">
            <h3 className="text-[18px] font-bold text-[var(--text)]">{product.name}</h3>
            {statusBadge(getStatus(product))}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">SKU</div>
              <div className="text-[13px] text-[var(--text)] font-medium">{product.sku || '-'}</div>
            </div>
            <div className="col-span-2 bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">Barcode</div>
              {product.barcode ? (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="bg-white rounded-md inline-flex">
                    <Barcode value={product.barcode} height={34} width={1.5} displayValue />
                  </span>
                  <span className="text-[11px] text-muted font-mono">{product.barcode}</span>
                  {isSized && (
                    <select
                      value={labelSize}
                      onChange={e => product && setLabelPick({ productId: product.id, size: e.target.value })}
                      aria-label="Size for printed label"
                      className="h-8 px-2 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted rounded-lg text-[12px] font-semibold outline-none cursor-pointer"
                    >
                      {(product.sizeStocks ?? []).map(entry => (
                        <option key={entry.size} value={entry.size}>
                          {product.sex ? `${product.sex === 'female' ? 'Female' : 'Male'} ` : ''}Size {entry.size}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={handlePrintLabel}
                    className="h-8 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
                  >
                    Print label
                  </button>
                </div>
              ) : (
                <div className="text-[13px] text-[var(--text)] font-medium">No barcode — edit the product to generate one</div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {product.sex ? (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Sex</div>
                <div className="text-[13px] text-[var(--text)] font-medium capitalize">{product.sex}</div>
              </div>
            ) : null}
            {product.size && !isSized ? (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Size</div>
                <div className="text-[13px] text-[var(--text)] font-medium">{product.size}</div>
              </div>
            ) : null}
            {product.colour ? (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Colour</div>
                <div className="text-[13px] text-[var(--text)] font-medium">{product.colour}</div>
              </div>
            ) : null}
          </div>

          {Array.isArray(product.sizeStocks) && product.sizeStocks.length > 0 && (
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">Size Quantities{stockScopeLabel ? ` at ${stockScopeLabel}` : ' (all locations)'}</div>
              <div className="flex flex-wrap gap-2 mt-2">
                {product.sizeStocks.map((entry) => (
                  <span key={entry.size} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--surface)] border border-[var(--border-strong)] text-[12px] text-[var(--text)]">
                    <span className="font-semibold">Size {entry.size}</span>
                    <span className="text-subtle">×</span>
                    <span className="tabular-nums font-semibold">{entry.quantity}</span>
                  </span>
                ))}
              </div>
              <div className="mt-2 text-[11px] text-subtle">
                {product.sex ? `${product.sex === 'female' ? 'Female' : 'Male'} sizes · ` : ''}
                {stockScopeLabel
                  ? <>Units at {stockScopeLabel}: {product.stock ?? 0} · Total across all locations: {totalStock}</>
                  : <>Total stock across all locations: {totalStock}</>}
              </div>
            </div>
          )}

          {enabledStones(product.stones).length > 0 && (
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">Stones</div>
              <div className="space-y-1.5 mt-2">
                {enabledStones(product.stones).map(stone => (
                  <div key={stone.key} className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[var(--surface)] border border-[var(--border-strong)] text-[12px] text-[var(--text)]">
                      <span className="font-semibold">{stone.label}: {stone.typeLabel}</span>
                    </span>
                    {stone.details && <span className="text-[12px] text-muted">{stone.details}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
            <div className="form-label">Category</div>
            <div className="text-[13px] text-[var(--text)] font-medium">{categoryPathLabel(categories, getProductCategoryId(product)) || getProductCategoryName(product) || '-'}</div>
          </div>

          {product.description ? (
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">Description / Material</div>
              <div className="text-[13px] text-[var(--text)] leading-relaxed whitespace-pre-wrap">{product.description}</div>
            </div>
          ) : null}

          <div className={canViewCost ? "grid grid-cols-2 gap-3" : ""}>
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
              <div className="form-label">Price</div>
              <div className="text-[16px] font-bold tabular-nums text-[var(--text)]">₦{product.price.toFixed(2)}</div>
            </div>
            {canViewCost && (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Cost</div>
                <div className="text-[16px] font-bold tabular-nums text-muted">₦{(product.costPrice || 0).toFixed(2)}</div>
              </div>
            )}
          </div>

          {canViewCost && (
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Overhead Cost</div>
                <div className="text-[13px] font-medium tabular-nums text-muted">₦{(product.overheadCost || 0).toFixed(2)}</div>
              </div>
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-3">
                <div className="form-label">Operating Cost</div>
                <div className="text-[13px] font-medium tabular-nums text-muted">₦{(product.operatingCost || 0).toFixed(2)}</div>
              </div>
            </div>
          )}

          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="form-label">Total Stock (all locations)</div>
                <div className={`text-[24px] font-extrabold tabular-nums ${totalStock === 0 ? 'text-[var(--danger)]' : totalStock < (product.lowStockThreshold || 10) ? 'text-[var(--warning)]' : 'text-[var(--text)]'}`}>
                  {totalStock}
                </div>
              </div>
              <div className="text-right">
                <div className="form-label">Status</div>
                <div className={`text-[14px] font-semibold ${totalStock === 0 ? 'text-[var(--danger)]' : totalStock < (product.lowStockThreshold || 10) ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                  {totalStock === 0 ? 'Out of Stock' : totalStock < (product.lowStockThreshold || 10) ? 'Low Stock' : 'In Stock'}
                </div>
              </div>
            </div>
          </div>

          {canViewCost && (
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
              <SectionBar title="Profit Analysis" className="mb-3" />
              <div className="space-y-2">
                <div className="flex justify-between text-[13px]">
                  <span className="text-muted">Gross Profit</span>
                  <span className="text-[var(--text)] font-medium">₦{(product.price - (product.costPrice || 0)).toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-[13px]">
                  <span className="text-muted">Profit Margin</span>
                  <span className={`font-medium ${parseInt(margin(product)) > 30 ? 'text-[var(--success)]' : 'text-[var(--text)]'}`}>{margin(product)}%</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </SidePanel>
  );
}
