'use client';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Modal } from '@/components/ui/Modal';
import { IconSearch } from '@/components/ui/Icons';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { useProductsPaged, useProductStock, type Branch, type Product } from '@/lib/hooks';
import { ReceiveStockFormData, RECEIVE_REASON_OPTIONS, StockReceiveReason, sexLabel, sizeLabel } from './types';

interface ReceiveStockModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Every store stock can be received into, head office included. */
  branches: Branch[];
  /** Store preselected on open (the screen's location, else head office). */
  defaultBranchId?: string;
  /**
   * Receives the units into the chosen branch. Must reject on failure: the
   * modal closes only when this resolves, and shows the error otherwise.
   */
  onReceive: (data: ReceiveStockFormData) => Promise<void> | void;
}

/** One page of dropdown results; typing narrows it server-side. */
const DROPDOWN_LIMIT = 50;

const inputCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all";
const inputErrorCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--danger)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--danger)] transition-all";
const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";
const selectErrorCls = selectCls.replace('border-[var(--border-strong)]', 'border-[var(--danger)]').replace('focus:border-[var(--primary)]', 'focus:border-[var(--danger)]');

/**
 * The product list endpoint treats `search` as a regex over name/SKU/barcode,
 * so typed text is escaped to a literal: searching "(" or a SKU containing
 * "." must match literally, not error or match everything.
 */
function escapeSearchText(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function branchLabel(branch: Branch): string {
  return branch.type === 'head_office' ? `${branch.name} (Head office)` : branch.name;
}

/**
 * Add Stock = receive units of an EXISTING product into one branch.
 *
 * This replaces the old "Add Inventory" modal, which asked for a name, code
 * and price and created a brand-new product — duplicating Products → Add
 * Product and splitting one item's stock across near-identical products.
 * Here the product is picked from the catalogue (search-as-you-type against
 * the API, so a catalogue larger than one dropdown page is still fully
 * reachable), and submitting adds to that product's stock at the chosen
 * branch through the same movement-logged adjustment path as Adjust Stock.
 */
export function ReceiveStockModal({ isOpen, onClose, branches, defaultBranchId, onReceive }: ReceiveStockModalProps) {
  const [branchId, setBranchId] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [selected, setSelected] = useState<Product | null>(null);
  /** Size being received for a sized product; '' until chosen / unsized. */
  const [size, setSize] = useState('');
  /** Branch the selected product's `stock` figure was scoped to when picked. */
  const [selectedStockBranchId, setSelectedStockBranchId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState<StockReceiveReason>('supplier_delivery');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ product?: string; branch?: string; quantity?: string; size?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedBranch = branches.find((b) => b.id === branchId);

  // Fresh form on every open, preselecting the screen's store. The branch
  // list may still be loading on first open, so an empty/invalid selection
  // also converges once branches arrive.
  useEffect(() => {
    if (!isOpen) return;
    setSearch('');
    setDebouncedSearch('');
    setListOpen(false);
    setHighlighted(0);
    setSelected(null);
    setSelectedStockBranchId(null);
    setSize('');
    setQuantity('');
    setReason('supplier_delivery');
    setNote('');
    setErrors({});
    setSubmitError(null);
    setSubmitting(false);
    setBranchId(defaultBranchId ?? '');
    // Only on open: re-running when branches/default change mid-entry would
    // wipe what the user has typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || branches.length === 0) return;
    if (!branches.some((b) => b.id === branchId)) {
      const fallback =
        branches.find((b) => b.id === defaultBranchId) ??
        branches.find((b) => b.type === 'head_office') ??
        branches[0];
      setBranchId(fallback.id);
    }
  }, [isOpen, branches, branchId, defaultBranchId]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  // All existing products (inactive ones included, labelled as such — the
  // Inventory list shows them too), searched server-side by name/code/
  // barcode. `branchId` scopes each result's `stock` to the chosen store.
  const {
    data: paged,
    isLoading: productsLoading,
    isFetching: productsFetching,
    isError: productsFailed,
    refetch: refetchProducts,
  } = useProductsPaged({
    search: debouncedSearch ? escapeSearchText(debouncedSearch) : undefined,
    branchId: branchId || undefined,
    page: 1,
    limit: DROPDOWN_LIMIT,
    enabled: isOpen,
  });
  const products = useMemo(() => paged?.items ?? [], [paged]);
  const productTotal = paged?.pagination.total ?? products.length;

  // The selected product's per-branch breakdown is the trustworthy "current
  // stock here" figure even after the branch selector changes (the dropdown
  // row's figure was scoped to whichever branch was chosen when it loaded).
  const { data: stockBreakdown } = useProductStock(isOpen && selected ? selected.id : null);
  const currentStock = useMemo(() => {
    if (!selected || !branchId) return undefined;
    if (stockBreakdown) {
      return stockBreakdown.stockLevels.find((level) => level.branchId === branchId)?.quantity ?? 0;
    }
    return selectedStockBranchId === branchId ? selected.stock : undefined;
  }, [selected, branchId, stockBreakdown, selectedStockBranchId]);

  // The dropdown query is scoped to the chosen branch, so its copy of the
  // selected product carries that branch's per-size quantities even after
  // the branch selector changes (the picked snapshot may predate it).
  const freshSelected = selected
    ? products.find((product) => product.id === selected.id) ?? selected
    : null;
  const sized = !!freshSelected?.sizeStocks?.length;
  // Per-size figures are only trustworthy for the branch they were fetched
  // for: while a branch change is still refetching, the list holds the old
  // branch's numbers, so the size preview waits instead of guessing.
  const sizeFiguresCurrent =
    !!selected &&
    (selectedStockBranchId === branchId ||
      (!productsFetching && products.some((product) => product.id === selected.id)));
  const sizeOptions = sized ? freshSelected?.sizeStocks ?? [] : [];
  const currentSizeStock =
    sized && size
      ? (() => {
          // Prefer the per-branch breakdown when it carries sizes; fall
          // back to the branch-scoped product copy.
          const level = stockBreakdown?.stockLevels.find((entry) => entry.branchId === branchId) as
            | { sizeStocks?: { size: string; quantity: number }[] }
            | undefined;
          const fromBreakdown = level?.sizeStocks?.find((entry) => entry.size === size)?.quantity;
          if (fromBreakdown !== undefined) return fromBreakdown;
          if (!sizeFiguresCurrent) return undefined;
          return sizeOptions.find((entry) => entry.size === size)?.quantity ?? 0;
        })()
      : undefined;

  const parsedQuantity = /^\d+$/.test(quantity.trim()) ? parseInt(quantity.trim(), 10) : NaN;
  const quantityValid = Number.isSafeInteger(parsedQuantity) && parsedQuantity > 0;

  const pickProduct = (product: Product) => {
    setSelected(product);
    setSelectedStockBranchId(branchId || null);
    // A size is never carried over from a previous product or guessed:
    // sized stock must be received into the size actually delivered.
    setSize('');
    setErrors((prev) => ({ ...prev, size: undefined }));
    setSearch(product.name);
    setDebouncedSearch(product.name);
    setListOpen(false);
    setErrors((prev) => ({ ...prev, product: undefined }));
  };

  const handleSearchChange = (value: string) => {
    setSearch(value);
    setHighlighted(0);
    setListOpen(true);
    // Editing the text after picking means the pick no longer matches what
    // is typed — clear it rather than receive into a product the user has
    // typed away from.
    if (selected && value !== selected.name) {
      setSelected(null);
      setSelectedStockBranchId(null);
      setSize('');
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setListOpen(true);
      setHighlighted((prev) => {
        if (products.length === 0) return 0;
        const next = event.key === 'ArrowDown' ? prev + 1 : prev - 1;
        return Math.min(Math.max(next, 0), products.length - 1);
      });
    } else if (event.key === 'Enter' && listOpen && products[highlighted]) {
      event.preventDefault();
      pickProduct(products[highlighted]);
    } else if (event.key === 'Escape' && listOpen) {
      // First Escape closes the dropdown; the modal's own Escape handler
      // (on document) must not also close the whole form.
      event.stopPropagation();
      setListOpen(false);
    }
  };

  const handleClose = () => {
    if (submitting) return;
    onClose();
  };

  const handleSubmit = async () => {
    if (submitting) return;

    const nextErrors: typeof errors = {};
    if (!selected) nextErrors.product = 'Select a product from the list';
    if (sized && !size) nextErrors.size = 'Select which size is being received';
    if (!selectedBranch) nextErrors.branch = 'Select the store receiving this stock';
    if (!quantityValid) nextErrors.quantity = 'Quantity must be a positive whole number';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !selected || !selectedBranch) {
      if (nextErrors.product) searchInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      await onReceive({
        productId: selected.id,
        branchId: selectedBranch.id,
        size: sized ? size : '',
        quantity: parsedQuantity,
        reason,
        note: note.trim() || undefined,
      });
    } catch (error) {
      // Stay open with everything intact so the entry can be corrected and
      // resent; the reason is shown inline (the API interceptor also toasts).
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      setSubmitError(
        err.response?.data?.error ||
          'Could not add this stock. Check your connection and try again.'
      );
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    onClose();
  };

  const reasonHint = RECEIVE_REASON_OPTIONS.find((o) => o.value === reason)?.hint;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Add Stock"
      width="lg"
      footer={
        <>
          <button
            onClick={handleClose}
            disabled={submitting}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting || branches.length === 0}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? 'Receiving…' : 'Receive Stock'}
          </button>
        </>
      }
    >
      <SectionBar title="Receive stock into a store" className="mb-4" />
      <p className="text-[12px] text-subtle -mt-2 mb-4">
        Adds units of an existing product to one store. New products are created
        under <span className="font-semibold text-[var(--text)]">Products → Add Product</span> first —
        Add Stock never creates a duplicate product.
      </p>

      <div className="mb-4">
        <label htmlFor="receive-stock-branch" className={formLabelCls}>Store / branch *</label>
        <select
          id="receive-stock-branch"
          className={errors.branch ? selectErrorCls : selectCls}
          value={branchId}
          onChange={(e) => {
            setBranchId(e.target.value);
            setErrors((prev) => ({ ...prev, branch: undefined }));
          }}
          disabled={branches.length === 0}
        >
          {branches.length === 0 && <option value="">No stores found</option>}
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branchLabel(branch)}
            </option>
          ))}
        </select>
        {errors.branch && <span className="text-[11px] text-[var(--danger)] mt-1 block">{errors.branch}</span>}
        {branches.length === 0 && (
          <span className="text-[11px] text-[var(--danger)] mt-1 block">
            No stores exist yet — add a store under Branches before receiving stock.
          </span>
        )}
      </div>

      <div className="mb-4 relative">
        <label htmlFor="receive-stock-product" className={formLabelCls}>Product *</label>
        <div className="relative">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
            <IconSearch size={14} />
          </span>
          <input
            id="receive-stock-product"
            ref={searchInputRef}
            type="text"
            role="combobox"
            aria-expanded={listOpen}
            aria-controls="receive-stock-product-list"
            aria-autocomplete="list"
            autoComplete="off"
            className={`${errors.product ? inputErrorCls : inputCls} pl-8`}
            placeholder="Search by product name, code or barcode…"
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            onFocus={() => setListOpen(true)}
            onBlur={() => setListOpen(false)}
            onKeyDown={handleSearchKeyDown}
          />
        </div>
        {errors.product && <span className="text-[11px] text-[var(--danger)] mt-1 block">{errors.product}</span>}

        {listOpen && (
          <div
            id="receive-stock-product-list"
            role="listbox"
            aria-label="Products"
            className="absolute left-0 right-0 top-full z-10 mt-1 max-h-[min(16rem,40dvh)] overflow-y-auto overscroll-contain rounded-lg border border-[var(--border-strong)] bg-[var(--card)] shadow-lg"
          >
            {productsFailed ? (
              <div className="px-3 py-3 text-[12px] text-[var(--danger)]">
                Could not load the product list.{' '}
                <button
                  type="button"
                  className="font-semibold underline"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => refetchProducts()}
                >
                  Retry
                </button>
              </div>
            ) : productsLoading ? (
              <div className="px-3 py-3 text-[12px] text-subtle">Loading products…</div>
            ) : products.length === 0 ? (
              <div className="px-3 py-3 text-[12px] text-subtle">
                No product matches “{debouncedSearch}”. If it is a new item, add it first
                under <span className="font-semibold text-[var(--text)]">Products → Add Product</span>,
                then come back here to receive its stock.
              </div>
            ) : (
              <>
                {products.map((product, index) => (
                  <button
                    key={product.id}
                    type="button"
                    role="option"
                    aria-selected={selected?.id === product.id}
                    // mousedown, not click: the input's blur would close the
                    // list before a click landed.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickProduct(product);
                    }}
                    onMouseEnter={() => setHighlighted(index)}
                    className={`w-full px-3 py-2 text-left flex items-center gap-3 transition-colors ${
                      index === highlighted ? 'bg-[var(--primary-soft)]' : ''
                    }`}
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block text-[13px] font-semibold text-[var(--text)] truncate">
                        {product.name}
                        {!product.isActive && (
                          <span className="ml-2 text-[10px] font-bold uppercase tracking-wide text-[var(--warning)]">
                            Inactive
                          </span>
                        )}
                      </span>
                      <span className="block text-[11px] text-subtle font-mono truncate">
                        {[product.sku && `Code ${product.sku}`, product.barcode && `Barcode ${product.barcode}`]
                          .filter(Boolean)
                          .join(' · ') || 'No code/barcode'}
                        {product.sizeStocks?.length
                          ? ` · ${sexLabel(product.sex) ? `${sexLabel(product.sex)} ` : ''}sizes ${product.sizeStocks.map((entry) => entry.size).join(', ')}`
                          : ''}
                      </span>
                    </span>
                    <span className="text-[11px] font-semibold text-muted whitespace-nowrap tabular-nums">
                      {product.sizeStocks?.length
                        ? product.sizeStocks.reduce((sum, entry) => sum + entry.quantity, 0)
                        : product.stock}{' '}
                      at {selectedBranch ? selectedBranch.name : 'all stores'}
                    </span>
                  </button>
                ))}
                {productTotal > products.length && (
                  <div className="px-3 py-2 text-[11px] text-subtle border-t border-[var(--border)]">
                    Showing {products.length} of {productTotal} products — keep typing to narrow the list.
                  </div>
                )}
                {productsFetching && !productsLoading && (
                  <div className="px-3 py-1.5 text-[11px] text-subtle">Searching…</div>
                )}
              </>
            )}
          </div>
        )}

        {selected && !listOpen && (
          <span className="text-[11px] text-subtle mt-1 block">
            {[selected.sku && `Code ${selected.sku}`, selected.barcode && `Barcode ${selected.barcode}`]
              .filter(Boolean)
              .join(' · ')}
            {sized
              ? ` — ${sexLabel(freshSelected?.sex) ? `${sexLabel(freshSelected?.sex)} ` : ''}sizes ${sizeOptions.map((entry) => entry.size).join(', ')}`
              : ''}
            {currentStock !== undefined && selectedBranch
              ? ` — ${currentStock} currently at ${selectedBranch.name}`
              : ''}
          </span>
        )}
      </div>

      {sized && selected && (
        <div className="mb-4">
          <label htmlFor="receive-stock-size" className={formLabelCls}>
            Size *{sexLabel(freshSelected?.sex) ? ` (${sexLabel(freshSelected?.sex)})` : ''}
          </label>
          <select
            id="receive-stock-size"
            className={errors.size ? selectErrorCls : selectCls}
            value={size}
            onChange={(e) => {
              setSize(e.target.value);
              setErrors((prev) => ({ ...prev, size: undefined }));
            }}
          >
            <option value="">Select size…</option>
            {sizeOptions.map((entry) => (
              <option key={entry.size} value={entry.size}>
                Size {entry.size}
                {sizeFiguresCurrent && selectedBranch
                  ? ` — ${entry.quantity} currently at ${selectedBranch.name}`
                  : ''}
              </option>
            ))}
          </select>
          {errors.size && <span className="text-[11px] text-[var(--danger)] mt-1 block">{errors.size}</span>}
          <span className="text-[11px] text-subtle mt-1 block">
            Stock is received into this size only; receive each delivered size separately.
          </span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 mb-4">
        <div>
          <label htmlFor="receive-stock-quantity" className={formLabelCls}>Quantity to add *</label>
          <input
            id="receive-stock-quantity"
            type="number"
            min="1"
            step="1"
            inputMode="numeric"
            className={errors.quantity ? inputErrorCls : inputCls}
            placeholder="0"
            value={quantity}
            onChange={(e) => {
              setQuantity(e.target.value);
              setErrors((prev) => ({ ...prev, quantity: undefined }));
            }}
          />
          {errors.quantity && <span className="text-[11px] text-[var(--danger)] mt-1 block">{errors.quantity}</span>}
        </div>
        <div>
          <label htmlFor="receive-stock-reason" className={formLabelCls}>Reason</label>
          <select
            id="receive-stock-reason"
            className={selectCls}
            value={reason}
            onChange={(e) => setReason(e.target.value as StockReceiveReason)}
          >
            {RECEIVE_REASON_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {reasonHint && <span className="text-[11px] text-subtle mt-1 block">{reasonHint}</span>}
        </div>
      </div>

      <div className="mb-4">
        <label htmlFor="receive-stock-note" className={formLabelCls}>Note (optional)</label>
        <input
          id="receive-stock-note"
          type="text"
          maxLength={500}
          className={inputCls}
          placeholder="e.g. Supplier name or delivery / waybill reference"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <span className="text-[11px] text-subtle mt-1 block">
          Recorded on the Movement Log entry for this receipt.
        </span>
      </div>

      {selected && selectedBranch && sized && size && currentSizeStock !== undefined && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-[13px] text-[var(--text)] tabular-nums">
          {quantityValid ? (
            <>
              <span className="font-semibold">
                {selected.name} ({sizeLabel(freshSelected?.sex, size)})
              </span>{' '}
              at {selectedBranch.name}: {currentSizeStock} + {parsedQuantity} ={' '}
              <span className="font-extrabold">{currentSizeStock + parsedQuantity}</span> after
              receiving
            </>
          ) : (
            <>
              <span className="font-semibold">
                {selected.name} ({sizeLabel(freshSelected?.sex, size)})
              </span>{' '}
              at {selectedBranch.name}: {currentSizeStock} currently — enter a quantity to
              preview the new level
            </>
          )}
        </div>
      )}

      {selected && selectedBranch && !sized && currentStock !== undefined && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5 text-[13px] text-[var(--text)] tabular-nums">
          {quantityValid ? (
            <>
              <span className="font-semibold">{selected.name}</span> at {selectedBranch.name}:{' '}
              {currentStock} + {parsedQuantity} ={' '}
              <span className="font-extrabold">{currentStock + parsedQuantity}</span> after receiving
            </>
          ) : (
            <>
              <span className="font-semibold">{selected.name}</span> at {selectedBranch.name}:{' '}
              {currentStock} currently — enter a quantity to preview the new level
            </>
          )}
        </div>
      )}

      {submitError && (
        <p role="alert" className="mt-4 text-[12px] font-semibold text-[var(--danger)]">
          {submitError}
        </p>
      )}
    </Modal>
  );
}
