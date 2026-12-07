'use client';
import { IconInfo, IconPackage, IconSearch } from '@/components/ui/Icons';
import { getProductCategoryName } from '@/lib/hooks';
import { formatMoney } from '@/lib/utils/currency';
import { productThumbSrc } from '@/lib/utils/productImage';
import {
  isSizedProduct,
  sexLabel,
  totalSizeStock,
  type CartItem,
  type Product,
} from './types';

interface ProductGridProps {
  products: Product[];
  cart: CartItem[];
  isLoading: boolean;
  onAdd: (product: Product) => void;
  onInfo: (product: Product) => void;
}

export function ProductGrid({ products, cart, isLoading, onAdd, onInfo }: ProductGridProps) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] content-start gap-3 pb-2">
      {isLoading && (
        <div className="col-span-full flex flex-col items-center gap-2 py-16 text-subtle">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--border-strong)] border-t-[var(--primary)]" />
          <span className="text-[12px] font-medium">Loading products…</span>
        </div>
      )}

      {!isLoading && products.length === 0 && (
        <div className="col-span-full flex flex-col items-center gap-2 py-16 text-center text-subtle">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--input-bg)]">
            <IconSearch size={20} />
          </div>
          <div className="text-[13px] font-semibold text-muted">No products match</div>
          <div className="text-[12px]">Try a different search term or category.</div>
        </div>
      )}

      {!isLoading &&
        products.map((product) => {
          const sized = isSizedProduct(product);
          // Sized stock is the sum of the branch's per-size quantities;
          // the card shows that total plus how many sizes it spans.
          const stock = sized ? totalSizeStock(product) : product.stock;
          const cartLines = cart.filter((item) => item.id === product.id);
          const inCartQty = cartLines.reduce((sum, item) => sum + item.qty, 0);
          const outOfStock = stock <= 0;
          const lowStock = !outOfStock && stock <= (product.lowStockThreshold ?? 10);
          // Sized: only "max" once every size is fully in the sale.
          const atLimit = sized
            ? stock > 0 &&
              (product.sizeStocks ?? []).every(
                (entry) =>
                  (cartLines.find((item) => item.selectedSize === entry.size)?.qty ?? 0) >=
                  entry.quantity,
              )
            : inCartQty > 0 && inCartQty >= stock;
          const sizeRange = sized
            ? `${sexLabel(product.sex) ? `${sexLabel(product.sex)} ` : ''}sizes ${(product.sizeStocks ?? []).map((entry) => entry.size).join(', ')}`
            : '';

          return (
            <div
              key={product.id}
              className={`group relative flex flex-col overflow-hidden rounded-xl border bg-[var(--card)] shadow-[var(--shadow-xs)] transition-all ${
                outOfStock
                  ? 'border-[var(--border)] opacity-60'
                  : 'border-[var(--border)] hover:-translate-y-0.5 hover:border-[var(--primary)] hover:shadow-[var(--shadow-sm)]'
              } ${inCartQty > 0 ? 'border-[color-mix(in_srgb,var(--primary)_45%,transparent)]' : ''}`}
            >
              <button
                type="button"
                onClick={() => onAdd(product)}
                disabled={outOfStock}
                title={
                  outOfStock
                    ? `${product.name} is out of stock at this location`
                    : sized
                      ? `Choose a size for ${product.name}`
                      : `Add ${product.name} to sale`
                }
                className="flex flex-1 flex-col text-left disabled:cursor-not-allowed"
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--input-bg)]">
                  {productThumbSrc(product) ? (
                    <img
                      src={productThumbSrc(product)}
                      alt={product.name}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-subtle">
                      <IconPackage size={26} />
                    </div>
                  )}

                  {inCartQty > 0 && (
                    <span className="absolute right-2 top-2 z-10 flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[var(--primary)] px-1 text-[11px] font-extrabold text-white shadow-sm">
                      {inCartQty}
                    </span>
                  )}

                  {outOfStock && (
                    <span className="absolute inset-x-2 bottom-2 rounded-md bg-[var(--danger)]/90 px-2 py-1 text-center text-[10px] font-bold uppercase tracking-wide text-white">
                      Out of stock
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-3">
                  <div className="line-clamp-2 min-h-[34px] text-[13px] font-semibold leading-snug text-[var(--text)]">
                    {product.name}
                  </div>
                  <div className="mt-1 truncate font-mono text-[10px] text-subtle">
                    {product.sku || getProductCategoryName(product)}
                  </div>
                  {sized && (
                    <div
                      className="mt-1.5 inline-flex max-w-full items-center truncate rounded-md bg-[var(--primary-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--primary)]"
                      title={sizeRange}
                    >
                      {sizeRange}
                    </div>
                  )}

                  <div className="mt-auto pt-2.5">
                    <div className="text-[15px] font-extrabold tabular-nums text-[var(--primary)]">
                      {formatMoney(product.price)}
                    </div>
                    <div
                      className={`mt-1 flex items-center gap-1.5 text-[10.5px] font-semibold ${
                        outOfStock
                          ? 'text-[var(--danger)]'
                          : lowStock
                            ? 'text-[var(--warning)]'
                            : 'text-subtle'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${
                          outOfStock
                            ? 'bg-[var(--danger)]'
                            : lowStock
                              ? 'bg-[var(--warning)]'
                              : 'bg-[var(--success)]'
                        }`}
                      />
                      {outOfStock
                        ? 'Out of stock'
                        : `${stock} ${lowStock ? 'left' : 'in stock'}${sized ? ` · ${(product.sizeStocks ?? []).length} sizes` : ''}`}
                    </div>
                    {atLimit && !outOfStock && (
                      <div className="mt-1 text-[10px] font-semibold text-[var(--warning)]">
                        Max in sale
                      </div>
                    )}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onInfo(product)}
                title="View product info"
                aria-label={`View info for ${product.name}`}
                className="absolute left-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--card)]/90 text-muted opacity-100 shadow-sm transition-all hover:border-[var(--primary)] hover:text-[var(--primary)] sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
              >
                <IconInfo size={13} />
              </button>
            </div>
          );
        })}
    </div>
  );
}
