'use client';
import { useState, useMemo } from 'react';
import { IconStore, IconAlertTriangle, IconDownload } from '@/components/ui/Icons';
import api from '@/lib/api/axios';
import { InventoryItem, ReceiveStockFormData, StockAdjustmentFormData, StockLog, isSizedItem, sizeLabel } from './types';
import { InventoryTable } from './InventoryTable';
import { StockAdjustmentForm } from './StockAdjustmentForm';
import { ReceiveStockModal } from './ReceiveStockModal';
import { SidePanel } from '@/components/ui/SidePanel';
import { StockHistoryPanel } from './StockHistoryPanel';
import { useProductsPaged, useStockMovements, useSetStockTarget, useBranches, getProductCategoryName } from '@/lib/hooks';
import { useSizeAwareAdjustStock } from './useSizeAwareAdjustStock';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import toast from 'react-hot-toast';
// A `<select>` needs a value, so "no location" is a sentinel rather than ''.
import { ALL_LOCATIONS_SENTINEL as ALL_LOCATIONS, toBranchQueryId } from '@/lib/utils/branchQuery';
import { useCan } from '@/lib/auth/can';

/** Export-selector value for "every store, one sheet per store". */
const ALL_STORES_EXPORT = '__all_stores__';

/** Filename-safe store slug; never empty, so the download name stays readable. */
function slugifyStoreName(name: string | undefined): string {
  const slug = (name || '')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return slug || 'store';
}

export function InventoryScreen() {
  const { has } = useCan();
  // The backend gates the inventory export behind stock:manage. The export
  // control stays visible without it — disabled, with the reason shown —
  // instead of vanishing and leaving the user to guess it exists.
  const canExport = has('stock:manage');
  const { data: branches = [], isLoading: branchesLoading, isError: branchesFailed } = useBranches();
  const [locationId, setLocationId] = useState<string>(ALL_LOCATIONS);
  const selectedBranch = branches.find((b) => b.id === locationId);

  /**
   * `ALL_LOCATIONS` is a UI sentinel, not a branch id, and must never reach the
   * API — the backend would try to cast it to an ObjectId and reject the
   * request. Omitting `branchId` is what asks for company-wide totals.
   */
  const branchId = toBranchQueryId(locationId);

  /**
   * The Excel export has its own store selector, independent of the table's
   * location filter. It used to borrow the table selection, so on the
   * default "All locations" view there was no export button at all and
   * nothing hinted that picking a location would reveal one. Until the
   * user picks a store here, it defaults to the table's location, else
   * the head office, else the first store — so the control is usable
   * the moment the screen loads.
   */
  const [exportBranchId, setExportBranchId] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const headOffice = branches.find((b) => b.type === 'head_office');
  const effectiveExportBranchId =
    exportBranchId || selectedBranch?.id || headOffice?.id || branches[0]?.id || '';
  const isAllStoresExport = effectiveExportBranchId === ALL_STORES_EXPORT;
  const exportBranch = branches.find((b) => b.id === effectiveExportBranchId);
  const exportDisabledReason = !canExport
    ? 'Exporting needs the stock:manage permission — ask a manager to export, or to grant it to your role.'
    : branchesLoading
      ? 'Loading stores…'
      : branchesFailed
        ? 'Could not load the store list — refresh the page and try again.'
        : branches.length === 0
          ? 'No stores found yet — add a store before exporting its inventory.'
          : exportBranchId && !isAllStoresExport && !exportBranch
            ? 'The selected store no longer exists — select another store.'
            : !effectiveExportBranchId
              ? 'Select a store to export its inventory list.'
              : undefined;

  // `branchId` scopes `stock` to one location, which is also the location an
  // adjustment from this screen would hit.
  const [page, setPage] = useState(1);
  const { data: paged, isLoading, isFetching } = useProductsPaged({ branchId, page, limit: 25 });
  const products = paged?.items ?? [];
  const pagination = paged?.pagination ?? { page, limit: 25, total: products.length, pages: 1 };
  const adjustStock = useSizeAwareAdjustStock();
  const setStockTarget = useSetStockTarget();

  // The Movement Log scoped to the same location as the table: "All locations"
  // reads company-wide, a single branch reads just that shelf. The Movements
  // query shares the branch sentinel handling so "all" never reaches the API.
  const { data: movements = [] } = useStockMovements({ branchId: toBranchQueryId(locationId) });

  const stockLogs: StockLog[] = useMemo(() => movements.map(m => ({
    id: m.id,
    productId: m.productId,
    time: new Date(m.createdAt).toLocaleString(),
    type: m.type,
    product: m.productName,
    size: m.size ?? '',
    sex: m.sex ?? '',
    qty: m.quantity,
    ref: m.ref ?? 'Movement',
    user: m.staffName ?? '—',
    fromBranch: m.fromBranchId?.name,
    toBranch: m.toBranchId?.name,
    note: m.note,
  })), [movements]);

  const [isReceiveModalOpen, setIsReceiveModalOpen] = useState(false);
  const [isAdjustPanelOpen, setIsAdjustPanelOpen] = useState(false);
  const [historyItem, setHistoryItem] = useState<InventoryItem | null>(null);

  const onHandLabel = selectedBranch
    ? `On Hand (${selectedBranch.type === 'head_office' ? 'HQ' : selectedBranch.name})`
    : 'On Hand';

  const inventory: InventoryItem[] = useMemo(() => {
    return products.map(p => {
      const sized = Array.isArray(p.sizeStocks) && p.sizeStocks.length > 0;
      // Sized products: `sizeStocks` quantities are scoped the same way
      // `stock` is (the selected branch, else company-wide), and the
      // on-hand total is their sum.
      const onHand = sized
        ? (p.sizeStocks ?? []).reduce((sum, entry) => sum + (entry.quantity || 0), 0)
        : p.stock || 0;
      // The reorder point is the selected location's per-branch target when a
      // location is chosen (the API scopes `minQuantity` along with `stock`),
      // and the company-wide default otherwise.
      const reorder = p.minQuantity ?? p.lowStockThreshold ?? 0;
      let status: InventoryItem['status'] = 'ok';
      if (onHand === 0) status = 'out';
      else if (sized && reorder > 0) {
        // Per-size low-stock flag: the reorder threshold is applied to
        // each size, not just the total, because one size can sell out
        // while the product total still looks healthy. Any size at or
        // below the threshold flags the row low; any size at or below a
        // quarter of it (including a sold-out size) flags it critical.
        // A threshold of 0 means "never flag" and is honoured above.
        const quantities = (p.sizeStocks ?? []).map((entry) => entry.quantity || 0);
        if (quantities.some((qty) => qty <= reorder * 0.25)) status = 'critical';
        else if (quantities.some((qty) => qty <= reorder)) status = 'low';
      }
      else if (onHand <= reorder * 0.25) status = 'critical';
      else if (onHand <= reorder) status = 'low';

      return {
        id: p.id,
        productCode: p.sku || p.barcode || p.id,
        name: p.name,
        sex: p.sex ?? '',
        sizeStocks: p.sizeStocks ?? [],
        category: getProductCategoryName(p) ?? 'Uncategorized',
        onHand,
        totalStock: p.totalStock ?? p.stock ?? 0,
        reserved: 0,
        available: onHand,
        reorder,
        updated: new Date(p.createdAt).toLocaleDateString(),
        status,
      };
    });
  }, [products]);

  const totalUnits = inventory.reduce((acc, item) => acc + item.onHand, 0);
  const lowStockCount = inventory.filter(item => item.status === 'low' || item.status === 'critical').length;
  const outOfStockCount = inventory.filter(item => item.status === 'out').length;

  /**
   * The form carries its own product dropdown keyed by product ID (codes
   * were not unique historically, so resolving by code could adjust the
   * wrong product), so the target is resolved from the submitted id — not
   * from whichever row last opened the panel.
   *
   * The panel closes only on success. On failure the error propagates to
   * the form, which keeps its values; the API interceptor toasts the
   * reason. Closing on settle (the old behaviour) hid failures behind a
   * panel that looked like it had worked.
   */
  const handleStockAdjustment = async (data: StockAdjustmentFormData) => {
    const target = inventory.find(item => item.id === data.productId);
    if (!target) {
      toast.error('Selected product is no longer in the list — reopen the panel and try again');
      throw new Error('Adjustment target not found');
    }

    const qty = parseInt(data.quantity, 10);
    if (Number.isNaN(qty)) {
      toast.error('Quantity must be a whole number');
      throw new Error('Invalid adjustment quantity');
    }

    // The backend only distinguishes "set to an absolute value" from
    // "add a (possibly negative) delta", so removals must arrive negative.
    let adjustment: number;
    let type: 'set' | 'adjust';

    switch (data.type) {
      case 'correction':
        adjustment = qty;
        type = 'set';
        break;
      case 'damage':
        adjustment = -qty;
        type = 'adjust';
        break;
      default:
        adjustment = qty;
        type = 'adjust';
    }

    // The form doubles as the place to set this location's reorder target
    // for the product. The target is set FIRST: it is idempotent, so if
    // the adjustment then fails and the user resubmits from the still-open
    // panel, re-setting the target is harmless — whereas re-running a
    // successful adjustment would move the stock twice.
    if (data.minQuantity && selectedBranch) {
      await setStockTarget.mutateAsync({
        productId: target.id,
        branchId: selectedBranch.id,
        minQuantity: parseInt(data.minQuantity, 10),
      });
    }

    if (isSizedItem(target) && !data.size) {
      toast.error('Choose which size to adjust');
      throw new Error('Adjustment size missing');
    }

    await adjustStock.mutateAsync({
      productId: target.id,
      adjustment,
      type,
      branchId: selectedBranch?.id,
      size: isSizedItem(target) ? data.size : '',
      // The form's Reason/Note used to be collected and dropped; it now
      // lands on the Movement Log entry.
      note: data.note?.trim() || undefined,
    });

    setIsAdjustPanelOpen(false);
  };

  /**
   * Add Stock receives units of an existing product into one branch — it
   * never creates a product (that is Products → Add Product, once). Goes
   * through the same movement-logged adjustment path as Adjust Stock, with
   * the reason/note recorded on the log entry. Awaited by the modal, which
   * closes only when this resolves and shows the error otherwise.
   * `stock:manage` is enforced by the backend route and gates the button.
   */
  const handleReceiveStock = async (data: ReceiveStockFormData) => {
    await adjustStock.mutateAsync({
      productId: data.productId,
      adjustment: data.quantity,
      type: 'adjust',
      branchId: data.branchId,
      reason: data.reason,
      note: data.note,
      size: data.size ?? '',
    });
  };

  const handleViewHistory = (item: InventoryItem) => {
    setHistoryItem(item);
  };

  /** Prints a single stock label in its own window, not the whole app. */
  const handlePrint = (item: InventoryItem) => {
    const win = window.open('', '_blank', 'width=360,height=320');
    if (!win) {
      toast.error('Pop-up blocked — allow pop-ups to print the label');
      return;
    }
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Label ${esc(item.productCode)}</title>
      <style>@page{margin:6mm}body{font-family:ui-monospace,Menlo,monospace;color:#000;max-width:70mm}
      h1{font-size:15px;margin:0 0 4px}.row{display:flex;justify-content:space-between;font-size:12px;margin:2px 0}</style></head>
      <body><h1>${esc(item.name)}</h1>
      <div class="row"><span>Code</span><span>${esc(item.productCode)}</span></div>
      <div class="row"><span>Category</span><span>${esc(item.category)}</span></div>
      <div class="row"><span>${esc(onHandLabel)}</span><span>${item.onHand}</span></div>
      ${isSizedItem(item) ? (item.sizeStocks ?? []).map((entry) => `<div class="row"><span>${esc(sizeLabel(item.sex, entry.size))}</span><span>${entry.quantity}</span></div>`).join('') : ''}
      <div class="row"><span>Reorder at</span><span>${item.reorder}</span></div>
      </body></html>`);
    win.document.close();
    win.focus();
    win.setTimeout(() => { win.print(); win.close(); }, 150);
  };

  /**
   * Downloads the selected store's inventory list (.xlsx: Product Name,
   * Product Code, Size, Qty — sized products get one row per size). Every outcome is visible: a loading state on the
   * button, a success toast + inline confirmation naming the file, and
   * an inline error carrying the server's reason. Failures used to go
   * to console.error only, so a failed export looked like a dead button
   * (the API interceptor's generic toast could not read the JSON error
   * inside a blob response, which is why the blob is parsed here).
   */
  const handleExportXlsx = async () => {
    if (isExporting) return;
    if (exportDisabledReason) {
      setExportStatus({ kind: 'error', message: exportDisabledReason });
      return;
    }

    const storeLabel = isAllStoresExport ? 'all stores' : exportBranch?.name || 'the selected store';
    setIsExporting(true);
    setExportStatus(null);
    try {
      const response = await api.get(
        `/api/products/export/inventory?branchId=${encodeURIComponent(
          isAllStoresExport ? 'all' : effectiveExportBranchId
        )}`,
        // A full inventory list can take longer than the default 10s
        // API timeout on a slow connection; do not abort it early.
        { responseType: 'blob', timeout: 60000 }
      );

      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      if (blob.size === 0) {
        throw new Error('The server returned an empty file — please try again.');
      }

      const dateStr = new Date().toISOString().slice(0, 10);
      const fileName = isAllStoresExport
        ? `inventory-all-stores-${dateStr}.xlsx`
        : `inventory-${slugifyStoreName(exportBranch?.name)}-${dateStr}.xlsx`;

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Revoking immediately can cancel the download in some browsers
      // before it has read the blob; give it a moment.
      window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);

      const message = `Downloaded the inventory list for ${storeLabel} (${fileName}).`;
      setExportStatus({ kind: 'success', message });
      toast.success(message);
    } catch (error) {
      const err = error as {
        response?: { status?: number; data?: unknown };
        message?: string;
      };
      let message = `Could not generate the inventory list for ${storeLabel}. Please try again.`;
      const data = err.response?.data;
      if (data instanceof Blob) {
        // Error bodies arrive as blobs because the request asked for a
        // file; the JSON { error } inside names the actual problem.
        try {
          const parsed = JSON.parse(await data.text()) as { error?: string };
          if (parsed.error) message = parsed.error;
        } catch {
          // Not JSON — keep the generic message above.
        }
      } else if (data && typeof data === 'object' && 'error' in data) {
        const serverError = (data as { error?: unknown }).error;
        if (typeof serverError === 'string' && serverError) message = serverError;
      } else if (err.response?.status === 403) {
        message = 'You do not have permission to export inventory (stock:manage is required).';
      } else if (!err.response && err.message && err.message !== 'Network Error') {
        message = err.message;
      }
      // Inline, persistent feedback. The API interceptor already toasts
      // a generic message for HTTP failures, so a second toast here
      // would only duplicate it less precisely.
      setExportStatus({ kind: 'error', message });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Stock levels" />
      <div className="grid grid-cols-4 gap-3">
        {[
          { label: 'Total Products', value: pagination.total.toString(), color: 'text-[var(--primary)]'    },
          { label: 'Units (this page)',    value: totalUnits.toLocaleString(), color: 'text-[var(--text)]'   },
          { label: 'Low Stock (this page)',     value: lowStockCount.toString(),    color: 'text-[var(--warning)]'   },
          { label: 'Out of Stock (this page)',  value: outOfStockCount.toString(), color: 'text-[var(--danger)]'     },
        ].map(c => (
          <div key={c.label} className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
            <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">{c.label}</div>
            <div className={`text-[26px] font-extrabold tabular-nums ${c.color}`}>{c.value}</div>
          </div>
        ))}
      </div>

      {/* Per-store Excel export. Always visible — including on the default
          "All locations" table view and without stock:manage (disabled
          with the reason) — with its own store selector listing every
          store, head office included. */}
      <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <div className="text-[13px] font-bold text-[var(--text)]">Export inventory list (Excel)</div>
          <p className="text-[12px] text-subtle mt-0.5">
            Download an .xlsx file for one store with Product Name, Product Code, Size and Qty columns (sized products get one row per size).
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="inventory-export-store" className="text-[10px] text-subtle font-bold uppercase tracking-widest">
            Store
          </label>
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconStore size={14} />
            </span>
            <select
              id="inventory-export-store"
              className="h-9 min-w-[220px] pl-8 pr-8 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] font-semibold outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]"
              value={effectiveExportBranchId}
              onChange={(e) => { setExportBranchId(e.target.value); setExportStatus(null); }}
              disabled={isExporting || branchesLoading || branches.length === 0}
            >
              {branchesLoading && <option value="">Loading stores…</option>}
              {!branchesLoading && branches.length === 0 && <option value="">No stores found</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}{b.type === 'head_office' ? ' (Head office)' : ''}
                </option>
              ))}
              {branches.length > 1 && (
                <option value={ALL_STORES_EXPORT}>All stores (one sheet per store)</option>
              )}
            </select>
          </div>
        </div>
        <button
          onClick={handleExportXlsx}
          disabled={isExporting || !!exportDisabledReason}
          title={exportDisabledReason}
          className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-[var(--primary)]"
        >
          <IconDownload size={12} />
          {isExporting ? 'Generating…' : 'Download Excel'}
        </button>
        {exportStatus ? (
          <p
            role={exportStatus.kind === 'error' ? 'alert' : 'status'}
            className={`basis-full text-[12px] font-semibold ${
              exportStatus.kind === 'error' ? 'text-[var(--danger)]' : 'text-[var(--success)]'
            }`}
          >
            {exportStatus.message}
          </p>
        ) : exportDisabledReason && !branchesLoading ? (
          <p className="basis-full text-[12px] text-subtle">{exportDisabledReason}</p>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <div className="relative">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
            <IconStore size={14} />
          </span>
          <select
            className="h-9 pl-8 pr-8 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] font-semibold outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]"
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              setPage(1);
              // Keep the export selector on the same store the table is
              // showing; "All locations" leaves the export choice alone.
              if (e.target.value !== ALL_LOCATIONS) setExportBranchId(e.target.value);
            }}
            aria-label="Stock location"
          >
            <option value={ALL_LOCATIONS}>All locations (company total)</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}{b.type === 'head_office' ? ' (HQ)' : ''}
              </option>
            ))}
          </select>
        </div>
        {selectedBranch && (
          <span className="flex items-center gap-1 text-[11px] text-subtle">
            <IconAlertTriangle size={12} />
            Stock counts and adjustments are limited to this location.
          </span>
        )}
      </div>

      {isLoading && (
        <div className="text-[13px] text-subtle">Loading inventory…</div>
      )}

      <InventoryTable
        inventory={inventory}
        logs={stockLogs}
        onReceiveStock={() => setIsReceiveModalOpen(true)}
        onAdjustStock={() => setIsAdjustPanelOpen(true)}
        onViewHistory={handleViewHistory}
        onPrint={handlePrint}
        onHandLabel={onHandLabel}
        showTotal={!!selectedBranch}
        adjustDisabledReason={
          selectedBranch ? undefined : 'Select a single location to adjust its stock'
        }
      />

      <div className="overflow-hidden rounded-xl border border-[var(--border)]">
        <Pagination
          pagination={pagination}
          showing={inventory.length}
          noun="products"
          onPageChange={setPage}
          isFetching={isFetching}
        />
      </div>

      <ReceiveStockModal
        isOpen={isReceiveModalOpen}
        onClose={() => setIsReceiveModalOpen(false)}
        branches={branches}
        defaultBranchId={selectedBranch?.id ?? headOffice?.id ?? branches[0]?.id}
        onReceive={handleReceiveStock}
      />

      <SidePanel
        isOpen={isAdjustPanelOpen}
        onClose={() => setIsAdjustPanelOpen(false)}
        title="Stock Adjustment"
        width="420px"
        footer={
          <>
            <button
              onClick={() => setIsAdjustPanelOpen(false)}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                const form = document.getElementById('stock-adjustment-form');
                if (form) form.dispatchEvent(new Event('submit', { bubbles: true }));
              }}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              Apply to {selectedBranch ? (selectedBranch.type === 'head_office' ? 'HQ' : selectedBranch.name) : 'Head Office'}
            </button>
          </>
        }
      >
        <StockAdjustmentForm
          onSubmit={handleStockAdjustment}
          inventory={inventory}
          locationName={selectedBranch?.type === 'head_office' ? 'head office' : selectedBranch?.name}
        />
      </SidePanel>

      <SidePanel
        isOpen={!!historyItem}
        onClose={() => setHistoryItem(null)}
        title={`Stock History — ${historyItem?.name || ''}`}
        width="480px"
      >
        {historyItem && <StockHistoryPanel product={historyItem} logs={stockLogs} />}
      </SidePanel>
    </div>
  );
}
