'use client';
import { useMemo, useRef, useState } from 'react';
import {
  IconSearch, IconPlus, IconMinus, IconTrash, IconRefresh,
  IconAlertTriangle, IconCheck, IconChevronRight, IconPackage, IconUser,
} from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { useProducts, useCreateTransfer } from '@/lib/hooks';
import type { Branch } from '@/lib/api/branches';
import type { Product } from '@/lib/api/products';
import type { TransferStatus } from '@/lib/api/transfers';

/**
 * One draft line. The product name/sku are snapshotted when the line is
 * added so the row still reads correctly if a refetch after a failed
 * submit drops the product from the source list (e.g. its stock just hit
 * zero). Quantity stays a string while typing so the field can be emptied
 * and retyped instead of snapping to 0.
 */
interface DraftLine {
  productId: string;
  productName: string;
  sku?: string;
  isActive: boolean;
  quantity: string;
}

const field =
  'w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const label = formLabelCls;

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `transfer-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function branchLabel(branch: Branch): string {
  return branch.type === 'head_office' ? `${branch.name} (HQ)` : branch.name;
}

/** Whole units typed into a quantity field, or null when not a valid count. */
function parseQuantity(raw: string): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return value > 0 ? value : null;
}

/** Server/network failure wording for the inline error box. */
function submitErrorMessage(error: unknown): string {
  const err = error as {
    response?: { status?: number; data?: { error?: string } };
    request?: unknown;
  };
  const serverMessage = err?.response?.data?.error;
  if (serverMessage?.includes('idempotencyKey was already used')) {
    return (
      'This transfer was already submitted with different details, so it was not sent again. ' +
      'Close this and check the Transfers list before creating a new one.'
    );
  }
  if (serverMessage) return serverMessage;
  if (err?.request) {
    // No answer came back: the transfer may or may not have landed. The
    // idempotency key is kept, so pressing Move again is safe — the server
    // returns the original transfer instead of moving stock twice.
    return (
      'No response from the server, so this transfer could not be confirmed. ' +
      'Press Move again to retry safely — the stock will not be moved twice.'
    );
  }
  return 'Something went wrong. No stock was moved — please try again.';
}

interface NewTransferModalProps {
  /** All branches; inactive ones are filtered out here. */
  branches: Branch[];
  /** Where the till is set — the usual source. May be inactive/missing. */
  defaultFromBranchId?: string;
  onClose: () => void;
}

/**
 * Add-transfer popup. Mounted only while open, so mounting mints the
 * idempotency key for this attempt: it is kept across a failed submit
 * (the corrected retry is recognised as the same transfer) and a fresh
 * key is minted next time the popup opens.
 */
export function NewTransferModal({ branches, defaultFromBranchId, onClose }: NewTransferModalProps) {
  const createTransfer = useCreateTransfer();
  const isPending = createTransfer.isPending;

  // The backend rejects transfers to/from inactive branches, so they are
  // not offered at all instead of failing at submit time.
  const activeBranches = useMemo(
    () => branches.filter((b) => b.status === 'active'),
    [branches]
  );

  const [fromBranchId, setFromBranchId] = useState<string>(() => {
    if (defaultFromBranchId && activeBranches.some((b) => b.id === defaultFromBranchId)) {
      return defaultFromBranchId;
    }
    return (
      activeBranches.find((b) => b.type === 'head_office')?.id ??
      activeBranches[0]?.id ??
      ''
    );
  });
  const [toBranchId, setToBranchId] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [notes, setNotes] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Set when the server hands back a transfer that did not complete
  // (pending/failed replay): the form freezes so the same key is never
  // resent with edited details, and the user is pointed at the list.
  const [blockedStatus, setBlockedStatus] = useState<TransferStatus | null>(null);
  const idempotencyKeyRef = useRef<string>(newIdempotencyKey());
  const submittingRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const formLocked = isPending || blockedStatus !== null;

  const fromBranch = activeBranches.find((b) => b.id === fromBranchId);
  const toBranch = activeBranches.find((b) => b.id === toBranchId);
  const destinationOptions = activeBranches.filter((b) => b.id !== fromBranchId);

  // Scoped to the source: `stock` is that location's quantity, so the
  // picker only offers goods actually sitting on that shelf. Inactive
  // products are included (badged) — discontinuing a product must not
  // strand its remaining units at a branch. Only fetched once a source
  // is chosen; before that the figures would be company-wide totals.
  const {
    data: sourceProducts = [],
    isLoading: productsLoading,
    isError: productsError,
    refetch: refetchProducts,
  } = useProducts({ branchId: fromBranchId, limit: 1000, enabled: !!fromBranchId });

  const stockAtSource = useMemo(
    () => new Map(sourceProducts.map((p) => [p.id, p.stock ?? 0])),
    [sourceProducts]
  );

  const pickerProducts = useMemo(() => {
    const term = productSearch.trim().toLowerCase();
    return sourceProducts
      .filter((p) => (p.stock ?? 0) > 0)
      .filter(
        (p) =>
          !term ||
          p.name.toLowerCase().includes(term) ||
          (p.sku ?? '').toLowerCase().includes(term) ||
          (p.barcode ?? '').toLowerCase().includes(term)
      )
      .sort((a, b) =>
        a.isActive === b.isActive
          ? a.name.localeCompare(b.name)
          : a.isActive
            ? -1
            : 1
      );
  }, [sourceProducts, productSearch]);

  const lineError = (line: DraftLine): string | null => {
    const quantity = parseQuantity(line.quantity);
    if (quantity === null) return 'Enter a whole-number quantity of at least 1.';
    const available = stockAtSource.get(line.productId) ?? 0;
    if (quantity > available) {
      return `Only ${available} available at ${fromBranch?.name ?? 'the source'} — reduce the quantity.`;
    }
    return null;
  };

  const totalUnits = lines.reduce(
    (sum, line) => sum + (parseQuantity(line.quantity) ?? 0),
    0
  );

  const blockingReason: string | null = !fromBranchId
    ? 'Choose where the stock is moving from.'
    : !toBranchId
      ? 'Choose where the stock is moving to.'
      : lines.length === 0
        ? `Add at least one product with stock at ${fromBranch?.name ?? 'the source'}.`
        : lines.some((line) => lineError(line))
          ? 'Fix the highlighted quantities before moving stock.'
          : null;
  const isValid = blockingReason === null;

  const summary = useMemo(() => {
    if (lines.length === 0) {
      return 'Your transfer summary will appear here once you add products.';
    }
    const parts = lines.map((line) => {
      const quantity = parseQuantity(line.quantity);
      return `${quantity ?? '?'} × ${line.productName}`;
    });
    const listed =
      parts.length <= 3
        ? parts.join(', ')
        : `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more`;
    return `Move ${listed} from ${fromBranch?.name ?? '…'} to ${toBranch?.name ?? '…'}.`;
  }, [lines, fromBranch, toBranch]);

  const clearError = () => setSubmitError(null);

  const handleFromChange = (nextFromId: string) => {
    setFromBranchId(nextFromId);
    // Keep the destination when it is still a different location.
    if (toBranchId === nextFromId) setToBranchId('');
    // Quantities were chosen against the old shelf.
    setLines([]);
    setProductSearch('');
    clearError();
  };

  /** Adds a product, or bumps its line by one — never a duplicate line. */
  const addProduct = (product: Product) => {
    clearError();
    setLines((prev) => {
      const existing = prev.find((line) => line.productId === product.id);
      if (existing) {
        const available = product.stock ?? 0;
        const next = Math.min((parseQuantity(existing.quantity) ?? 0) + 1, available);
        return prev.map((line) =>
          line.productId === product.id ? { ...line, quantity: String(next) } : line
        );
      }
      return [
        ...prev,
        {
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          isActive: product.isActive,
          quantity: '1',
        },
      ];
    });
    setProductSearch('');
    searchInputRef.current?.focus();
  };

  const setLineQuantity = (productId: string, quantity: string) => {
    clearError();
    setLines((prev) =>
      prev.map((line) => (line.productId === productId ? { ...line, quantity } : line))
    );
  };

  const stepLineQuantity = (line: DraftLine, delta: number) => {
    const available = stockAtSource.get(line.productId) ?? 0;
    const next = Math.min(
      Math.max((parseQuantity(line.quantity) ?? 0) + delta, 1),
      Math.max(available, 1)
    );
    setLineQuantity(line.productId, String(next));
  };

  const removeLine = (productId: string) => {
    clearError();
    setLines((prev) => prev.filter((line) => line.productId !== productId));
  };

  const handleClose = () => {
    // Never close mid-submit: the result (success, or a reason to fix
    // something) belongs in this popup.
    if (!isPending) onClose();
  };

  const handleSubmit = async () => {
    if (!isValid || submittingRef.current || blockedStatus) return;
    submittingRef.current = true;
    setSubmitError(null);
    try {
      const transfer = await createTransfer.mutateAsync({
        fromBranchId,
        toBranchId,
        items: lines.map((line) => ({
          productId: line.productId,
          productName: line.productName,
          quantity: parseQuantity(line.quantity) as number,
        })),
        notes: notes.trim() || undefined,
        idempotencyKey: idempotencyKeyRef.current,
      });
      if (transfer.status === 'completed') {
        // Closes only on success; the toast is raised by the hook.
        onClose();
        return;
      }
      // A replayed pending/failed transfer: stock may already have moved
      // (or be split), so this must not read as success or be resent.
      setBlockedStatus(transfer.status);
      setSubmitError(
        transfer.status === 'failed'
          ? 'This transfer failed earlier and could not be fully rolled back. ' +
            'It is recorded as failed in the Transfers list — check stock at both locations before creating a new transfer.'
          : 'This transfer was already submitted and is still marked pending, so its stock may already have moved. ' +
            'It has not been sent again — check the Transfers list before creating a new transfer.'
      );
    } catch (error) {
      // Stay open with the draft intact and the same idempotency key, so
      // correcting the problem and resubmitting cannot double-move stock.
      setSubmitError(submitErrorMessage(error));
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <Modal
      isOpen
      onClose={handleClose}
      title="New Stock Transfer"
      width="lg"
      footer={
        <>
          <button
            onClick={handleClose}
            disabled={isPending}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {blockedStatus ? 'Close' : 'Cancel'}
          </button>
          <button
            onClick={handleSubmit}
            disabled={!isValid || formLocked}
            className="flex items-center gap-2 h-9 px-4 rounded-lg text-[13px] font-semibold text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            style={{ background: 'var(--primary)' }}
          >
            {isPending && <IconRefresh size={14} className="animate-spin" />}
            {isPending
              ? 'Moving stock…'
              : totalUnits > 0
                ? `Move ${totalUnits} unit${totalUnits === 1 ? '' : 's'}`
                : 'Move stock'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div>
          <SectionBar title="Locations" />
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] sm:items-end gap-3">
            <div>
              <label htmlFor="transfer-from" className={label}>From</label>
              <select
                id="transfer-from"
                className={field}
                value={fromBranchId}
                disabled={formLocked}
                onChange={(e) => handleFromChange(e.target.value)}
              >
                <option value="">Select source…</option>
                {activeBranches.map((b) => (
                  <option key={b.id} value={b.id}>{branchLabel(b)}</option>
                ))}
              </select>
            </div>
            <span className="hidden sm:flex h-9 items-center text-subtle" aria-hidden="true">
              <IconChevronRight size={16} />
            </span>
            <div>
              <label htmlFor="transfer-to" className={label}>To</label>
              <select
                id="transfer-to"
                className={field}
                value={toBranchId}
                disabled={formLocked || !fromBranchId}
                onChange={(e) => {
                  setToBranchId(e.target.value);
                  clearError();
                }}
              >
                <option value="">
                  {fromBranchId ? 'Select destination…' : 'Select a source first…'}
                </option>
                {destinationOptions.map((b) => (
                  <option key={b.id} value={b.id}>{branchLabel(b)}</option>
                ))}
              </select>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-subtle">
            Only active locations are listed, and the destination cannot be the source.
          </p>
        </div>

        <div>
          <SectionBar
            title="Products to move"
            action={
              totalUnits > 0 ? (
                <span className="text-[11px] font-semibold">
                  {totalUnits} unit{totalUnits === 1 ? '' : 's'} total
                </span>
              ) : undefined
            }
          />

          <div
            className="mt-3"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setPickerOpen(false);
            }}
          >
            <label htmlFor="transfer-product-search" className={label}>
              Add a product{fromBranch ? ` from ${fromBranch.name}` : ''}
            </label>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
                <IconSearch size={14} />
              </span>
              <input
                id="transfer-product-search"
                ref={searchInputRef}
                className={`${field} pl-8`}
                placeholder={
                  fromBranch
                    ? `Search by name, SKU or barcode — stock at ${fromBranch.name}…`
                    : 'Select a source location first…'
                }
                value={productSearch}
                disabled={formLocked || !fromBranchId}
                onFocus={() => setPickerOpen(true)}
                onChange={(e) => {
                  setProductSearch(e.target.value);
                  setPickerOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && productSearch.trim() && pickerProducts.length > 0) {
                    e.preventDefault();
                    addProduct(pickerProducts[0]);
                  }
                }}
              />
            </div>

            {pickerOpen && fromBranchId && (
              <div className="mt-2 rounded-xl border border-[var(--border)] overflow-hidden">
                <div className="max-h-52 overflow-y-auto scroll-area">
                  {productsLoading ? (
                    <div className="flex items-center gap-2 px-3 py-4 text-[12px] text-subtle">
                      <IconRefresh size={13} className="animate-spin" />
                      Loading stock at {fromBranch?.name}…
                    </div>
                  ) : productsError ? (
                    <div className="flex flex-wrap items-center gap-2 px-3 py-4 text-[12px] text-[var(--danger)]">
                      <IconAlertTriangle size={13} />
                      <span className="flex-1">Could not load stock at {fromBranch?.name}.</span>
                      <button
                        onClick={() => refetchProducts()}
                        className="font-semibold underline"
                        style={{ color: 'var(--primary)' }}
                      >
                        Retry
                      </button>
                    </div>
                  ) : pickerProducts.length === 0 ? (
                    <div className="px-3 py-4 text-[12px] text-subtle">
                      {productSearch.trim()
                        ? `No products matching “${productSearch.trim()}” have stock at ${fromBranch?.name}.`
                        : `Nothing is in stock at ${fromBranch?.name} to transfer.`}
                    </div>
                  ) : (
                    pickerProducts.slice(0, 50).map((product) => {
                      const added = lines.find((line) => line.productId === product.id);
                      return (
                        <button
                          key={product.id}
                          type="button"
                          disabled={formLocked}
                          onClick={() => addProduct(product)}
                          className="flex w-full items-center gap-3 px-3 py-2 text-left border-b border-[var(--border)] last:border-0 hover:bg-[var(--surface-2)] transition-colors disabled:opacity-50"
                        >
                          <span className="flex-1 min-w-0">
                            <span className="flex items-center gap-2 text-[13px] font-medium text-[var(--text)]">
                              <span className="truncate">{product.name}</span>
                              {!product.isActive && (
                                <span className="badge badge-warning flex-shrink-0">Inactive</span>
                              )}
                            </span>
                            <span className="block text-[11px] text-subtle truncate">
                              {[product.sku, product.barcode].filter(Boolean).join(' · ') ||
                                'No SKU/barcode'}
                              {added ? ' · tap to add one more' : ''}
                            </span>
                          </span>
                          {added ? (
                            <span
                              className="flex items-center gap-1 flex-shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold text-white"
                              style={{ background: 'var(--primary)' }}
                            >
                              <IconCheck size={11} /> ×{parseQuantity(added.quantity) ?? 0}
                            </span>
                          ) : (
                            <span className="flex-shrink-0 rounded-full bg-[var(--surface-2)] border border-[var(--border)] px-2 py-0.5 text-[11px] font-semibold text-muted">
                              {product.stock} available
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
                {pickerProducts.length > 50 && (
                  <div className="border-t border-[var(--border)] px-3 py-1.5 text-[11px] text-subtle">
                    Showing the first 50 — keep typing to narrow the search.
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-col gap-2">
            {lines.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-dashed border-[var(--border-strong)] px-3 py-3 text-[12px] text-subtle">
                <IconPackage size={14} className="flex-shrink-0" />
                {fromBranch
                  ? `No products yet — search above to add stock from ${fromBranch.name}.`
                  : 'Choose a source location, then add the products to move.'}
              </div>
            ) : (
              lines.map((line) => {
                const available = stockAtSource.get(line.productId) ?? 0;
                const quantity = parseQuantity(line.quantity);
                const error = lineError(line);
                return (
                  <div
                    key={line.productId}
                    className="rounded-xl border border-[var(--border)] px-3 py-2.5"
                    style={{ backgroundColor: 'var(--surface)' }}
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <div className="flex-1 min-w-[160px]">
                        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
                          <span className="truncate">{line.productName}</span>
                          {!line.isActive && (
                            <span className="badge badge-warning flex-shrink-0">Inactive</span>
                          )}
                        </div>
                        <div className="text-[11px] text-subtle">
                          {line.sku ? `${line.sku} · ` : ''}
                          {available} available at {fromBranch?.name ?? 'source'}
                          {quantity !== null && !error
                            ? ` · leaves ${available - quantity} behind`
                            : ''}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label={`Decrease quantity of ${line.productName}`}
                          disabled={formLocked || (quantity ?? 0) <= 1}
                          onClick={() => stepLineQuantity(line, -1)}
                          className="icon-btn icon-btn-sm disabled:opacity-40"
                        >
                          <IconMinus size={13} />
                        </button>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={available}
                          step={1}
                          aria-label={`Quantity of ${line.productName} to move`}
                          aria-invalid={!!error}
                          disabled={formLocked}
                          className={`${field} w-[72px] px-2 text-center [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${error ? 'border-[var(--danger)]' : ''}`}
                          value={line.quantity}
                          onChange={(e) => setLineQuantity(line.productId, e.target.value)}
                        />
                        <button
                          type="button"
                          aria-label={`Increase quantity of ${line.productName}`}
                          disabled={formLocked || (quantity ?? 0) >= available}
                          onClick={() => stepLineQuantity(line, 1)}
                          className="icon-btn icon-btn-sm disabled:opacity-40"
                        >
                          <IconPlus size={13} />
                        </button>
                      </div>

                      <button
                        type="button"
                        aria-label={`Remove ${line.productName} from transfer`}
                        disabled={formLocked}
                        onClick={() => removeLine(line.productId)}
                        className="icon-btn icon-btn-sm flex-shrink-0 disabled:opacity-40"
                      >
                        <IconTrash size={13} />
                      </button>
                    </div>
                    {error && (
                      <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--danger)]">
                        <IconAlertTriangle size={12} className="flex-shrink-0" />
                        {error}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div>
          <label htmlFor="transfer-notes" className={label}>
            Notes <span className="text-subtle font-normal">(optional)</span>
          </label>
          <input
            id="transfer-notes"
            className={field}
            placeholder="e.g. Restock for the weekend"
            value={notes}
            maxLength={500}
            disabled={formLocked}
            onChange={(e) => {
              setNotes(e.target.value);
              clearError();
            }}
          />
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-subtle">
            <span className="flex items-center gap-1">
              <IconUser size={11} /> Recorded as the signed-in user
            </span>
            {notes.length > 400 && <span>{notes.length}/500</span>}
          </div>
        </div>

        <div
          className="rounded-xl border px-3.5 py-3"
          style={{
            backgroundColor: 'var(--section-bar-bg)',
            borderColor: 'var(--section-bar-border)',
          }}
        >
          <div
            className="text-[10px] font-bold uppercase tracking-widest"
            style={{ color: 'var(--section-bar-text)' }}
          >
            Summary
          </div>
          <p className="mt-1 text-[13px] font-medium text-[var(--text)]">{summary}</p>
          {blockingReason && !blockedStatus && (
            <p className="mt-1 text-[11px] text-subtle">{blockingReason}</p>
          )}
        </div>

        {submitError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-[var(--danger)] bg-[var(--danger-soft)] px-3.5 py-3 text-[12px] font-medium text-[var(--danger)]"
          >
            <IconAlertTriangle size={14} className="flex-shrink-0 mt-px" />
            <span>{submitError}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
