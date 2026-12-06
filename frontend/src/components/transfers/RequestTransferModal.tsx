'use client';
import { useMemo, useState } from 'react';
import { IconAlertTriangle } from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { formLabelCls } from '@/components/shared/SectionBar';
import { useProducts, useCreateTransferRequest } from '@/lib/hooks';
import type { Branch } from '@/lib/api/branches';
import type { Product } from '@/lib/api/products';

const field =
  'w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all disabled:opacity-50 disabled:cursor-not-allowed';

function branchLabel(branch: Branch): string {
  return branch.type === 'head_office' ? `${branch.name} (HQ)` : branch.name;
}

interface RequestTransferModalProps {
  branches: Branch[];
  /**
   * The branch the stock should come to. A branch login / cashier always
   * requests into its own branch (the server forces it too); null for a
   * manager asking on a branch's behalf, who picks the destination.
   */
  ownBranchId: string | null;
  /** Source branch preselected (e.g. the other branch being viewed). */
  presetFromBranchId?: string;
  /** Product preselected from the other-branch product view. */
  presetProduct?: Product | null;
  onClose: () => void;
}

/**
 * Ask another branch / HQ to send stock here. The request moves nothing:
 * it waits pending until a `stock:transfer` holder at the source (or a
 * manager/admin) approves it on the Transfers screen.
 *
 * Mounted only while open, so each open starts a fresh draft.
 */
export function RequestTransferModal({
  branches,
  ownBranchId,
  presetFromBranchId,
  presetProduct,
  onClose,
}: RequestTransferModalProps) {
  const activeBranches = branches.filter((b) => b.status === 'active');
  const sourceOptions = activeBranches.filter((b) => b.id !== ownBranchId);
  const [fromBranchId, setFromBranchId] = useState(
    presetFromBranchId && presetFromBranchId !== ownBranchId
      ? presetFromBranchId
      : sourceOptions[0]?.id ?? ''
  );
  const [toBranchId, setToBranchId] = useState(ownBranchId ?? '');
  const [productId, setProductId] = useState(presetProduct?.id ?? '');
  const [search, setSearch] = useState('');
  const [size, setSize] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  // The source branch's units, read-only — the same figures the Products
  // "other branches" view shows.
  const { data: sourceProducts = [], isLoading } = useProducts({
    branchId: fromBranchId || undefined,
    limit: 1000,
    enabled: !!fromBranchId,
  });

  const product = useMemo(() => {
    const found = sourceProducts.find((p) => p.id === productId);
    if (found) return found;
    // Preset product before the source list lands (or if it dropped out).
    return presetProduct && presetProduct.id === productId ? presetProduct : null;
  }, [sourceProducts, productId, presetProduct]);

  const sizeStocks = product?.sizeStocks ?? [];
  const isSized = sizeStocks.length > 0;
  const effectiveSize = isSized
    ? (sizeStocks.some((e) => e.size === size) ? size : sizeStocks[0].size)
    : '';
  const available = !product
    ? 0
    : isSized
      ? sizeStocks.find((e) => e.size === effectiveSize)?.quantity ?? 0
      : product.stock ?? 0;

  const qty = /^\d+$/.test(quantity.trim()) ? Number(quantity.trim()) : null;
  const destinationId = ownBranchId ?? toBranchId;
  const destination = activeBranches.find((b) => b.id === destinationId);
  const source = activeBranches.find((b) => b.id === fromBranchId);

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = term
      ? sourceProducts.filter(
          (p) =>
            p.name.toLowerCase().includes(term) ||
            (p.sku ?? '').toLowerCase().includes(term) ||
            (p.barcode ?? '').toLowerCase().includes(term)
        )
      : sourceProducts;
    return list.slice(0, 50);
  }, [sourceProducts, search]);

  const createRequest = useCreateTransferRequest();

  const handleSubmit = async () => {
    setError(null);
    if (!fromBranchId) return setError('Choose the branch to request from.');
    if (!destinationId) return setError('Choose the branch the stock should come to.');
    if (fromBranchId === destinationId) {
      return setError('Source and destination must be different branches.');
    }
    if (!product) return setError('Choose a product.');
    if (qty === null || qty <= 0) return setError('Quantity must be a whole number of units (at least 1).');
    try {
      await createRequest.mutateAsync({
        fromBranchId,
        ...(ownBranchId ? {} : { toBranchId: destinationId }),
        productId: product.id,
        size: effectiveSize,
        quantity: qty,
        note: note.trim() || undefined,
      });
      onClose();
    } catch (err) {
      const serverMessage = (err as { response?: { data?: { error?: string } } })
        ?.response?.data?.error;
      setError(serverMessage || 'Could not send the request — please try again.');
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Request a transfer"
      footer={
        <>
          <button
            onClick={onClose}
            className="h-9 px-4 rounded-lg text-[13px] font-semibold border border-[var(--border-strong)] bg-[var(--surface-2)] text-muted hover:text-[var(--text)] transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={createRequest.isPending}
            className="h-9 px-4 rounded-lg text-[13px] font-semibold text-white transition-all disabled:opacity-50"
            style={{ background: 'var(--primary)' }}
          >
            {createRequest.isPending ? 'Sending…' : 'Send request'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <p className="text-[12px] text-muted">
          Ask {source ? branchLabel(source) : 'another branch'} to send stock
          {destination ? <> to <strong className="text-[var(--text)]">{branchLabel(destination)}</strong></> : ''}.
          Nothing moves until the source branch or a manager approves it.
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={formLabelCls} htmlFor="request-from">Request from</label>
            <select
              id="request-from"
              className={field}
              value={fromBranchId}
              onChange={(e) => { setFromBranchId(e.target.value); setProductId(''); setSize(''); }}
            >
              {sourceOptions.length === 0 && <option value="">No other branch</option>}
              {sourceOptions.map((branch) => (
                <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>
              ))}
            </select>
          </div>
          {!ownBranchId && (
            <div>
              <label className={formLabelCls} htmlFor="request-to">Send to</label>
              <select
                id="request-to"
                className={field}
                value={toBranchId}
                onChange={(e) => setToBranchId(e.target.value)}
              >
                <option value="">Choose branch…</option>
                {activeBranches
                  .filter((b) => b.id !== fromBranchId)
                  .map((branch) => (
                    <option key={branch.id} value={branch.id}>{branchLabel(branch)}</option>
                  ))}
              </select>
            </div>
          )}
        </div>

        <div>
          <label className={formLabelCls} htmlFor="request-product-search">Product</label>
          <input
            id="request-product-search"
            className={field}
            placeholder="Search products at the source branch…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className={`${field} mt-2`}
            value={productId}
            onChange={(e) => { setProductId(e.target.value); setSize(''); }}
            aria-label="Product to request"
            disabled={isLoading || !fromBranchId}
          >
            <option value="">{isLoading ? 'Loading products…' : 'Choose a product…'}</option>
            {presetProduct && !filteredProducts.some((p) => p.id === presetProduct.id) && (
              <option value={presetProduct.id}>{presetProduct.name}</option>
            )}
            {filteredProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}{p.sku ? ` (${p.sku})` : ''} — {p.stock ?? 0} unit{(p.stock ?? 0) === 1 ? '' : 's'} there
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {isSized && (
            <div>
              <label className={formLabelCls} htmlFor="request-size">
                Size{product?.sex ? ` (${product.sex})` : ''}
              </label>
              <select
                id="request-size"
                className={field}
                value={effectiveSize}
                onChange={(e) => setSize(e.target.value)}
              >
                {sizeStocks.map((entry) => (
                  <option key={entry.size} value={entry.size}>
                    Size {entry.size} — {entry.quantity} there
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className={formLabelCls} htmlFor="request-qty">Quantity</label>
            <input
              id="request-qty"
              className={field}
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>
        </div>

        {product && (
          <p className="text-[12px] text-muted">
            {available} unit{available === 1 ? '' : 's'} of {product.name}
            {effectiveSize ? ` (Size ${effectiveSize})` : ''} at {source ? branchLabel(source) : 'the source'} right now.
          </p>
        )}
        {product && qty !== null && qty > available && (
          <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--warning)]">
            <IconAlertTriangle size={14} className="mt-px flex-shrink-0" />
            <span>
              That is more than the source branch holds right now. You can still
              send the request — it can only be approved once {qty} units are available there.
            </span>
          </div>
        )}

        <div>
          <label className={formLabelCls} htmlFor="request-note">Note (optional)</label>
          <input
            id="request-note"
            className={field}
            placeholder="e.g. Customer waiting for this size"
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        {error && (
          <div className="rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}
