'use client';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { IconPrinter } from '@/components/ui/Icons';
import { useProducts } from '@/lib/hooks';
import { printBarcodeLabels } from '@/lib/utils/barcodeLabel';

interface PrintBarcodesModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Current search text on the Products screen ('' = no search). */
  search: string;
  /** Current category filter id on the Products screen, or 'All'. */
  categoryId: string;
  /** Plain-language label for the current filter, e.g. 'Jewellery › Rings'. */
  filterLabel: string;
}

/**
 * Print barcodes for the products the Products screen is showing: the
 * chooser fetches every product matching the screen's current search text
 * and category filter (not just the one page on screen), says plainly how
 * many labels that is, skips products with no barcode, and prints one
 * label per product — sizes share the product's barcode, so a sized
 * product still gets a single label.
 */
export function PrintBarcodesModal({ isOpen, onClose, search, categoryId, filterLabel }: PrintBarcodesModalProps) {
  const [copies, setCopies] = useState(1);
  const [error, setError] = useState<string | null>(null);

  // Only fetch while the chooser is open: up to 1,000 matching products,
  // server-filtered by the same search + category the screen shows.
  const { data: matching = [], isLoading } = useProducts({
    category: categoryId !== 'All' ? categoryId : undefined,
    search: search || undefined,
    limit: 1000,
    enabled: isOpen,
  });

  const withBarcode = matching.filter((p) => p.barcode?.trim());
  const skipped = matching.length - withBarcode.length;

  const handleCopiesChange = (value: string) => {
    const n = Math.floor(Number(value));
    setCopies(Number.isNaN(n) ? 1 : Math.min(10, Math.max(1, n)));
  };

  const handlePrint = () => {
    setError(null);
    if (withBarcode.length === 0) {
      setError('No products with a barcode to print.');
      return;
    }
    const result = printBarcodeLabels(
      withBarcode.map((p) => ({ name: p.name, price: p.price, barcode: p.barcode! })),
      copies,
    );
    if (!result.opened) {
      setError(
        result.printed === 0
          ? 'No labels could be rendered — check the barcodes and try again.'
          : 'The print window was blocked — allow pop-ups for this site and try again.',
      );
      return;
    }
    toast.success(
      `Printing ${result.printed} barcode label${result.printed === 1 ? '' : 's'}` +
        (result.skipped > 0 ? ` (${result.skipped} without a barcode skipped)` : ''),
    );
    onClose();
  };

  const handleClose = () => {
    setError(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Print barcodes"
      width="sm"
      footer={
        <>
          <button
            onClick={handleClose}
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handlePrint}
            disabled={isLoading || withBarcode.length === 0}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            <IconPrinter size={13} /> Print labels
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 py-1 text-[13px] text-muted">
        {isLoading ? (
          <p>Finding the products to print…</p>
        ) : matching.length === 0 ? (
          <p>No products match the current filters — change the search or category and try again.</p>
        ) : (
          <>
            <p>
              <strong className="text-[var(--text)]">{withBarcode.length} product{withBarcode.length === 1 ? '' : 's'}</strong>
              {' '}will print{filterLabel ? <> from <strong className="text-[var(--text)]">{filterLabel}</strong></> : null}
              {search ? <> matching “<strong className="text-[var(--text)]">{search}</strong>”</> : ' (all products)'}
              , one label each.
            </p>
            {skipped > 0 && (
              <p className="rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-[var(--warning)]">
                {skipped} product{skipped === 1 ? '' : 's'} {skipped === 1 ? 'has' : 'have'} no barcode and will be skipped.
              </p>
            )}
            <label className="flex items-center gap-2">
              <span className="font-semibold text-[var(--text)]">Copies per label</span>
              <input
                type="number"
                min={1}
                max={10}
                value={copies}
                onChange={(e) => handleCopiesChange(e.target.value)}
                className="h-9 w-20 rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-3 text-[13px] text-[var(--text)] outline-none focus:border-[var(--primary)]"
              />
              <span className="text-[12px] text-subtle">1–10</span>
            </label>
            <p className="text-[12px] text-subtle">
              {withBarcode.length * copies} label{withBarcode.length * copies === 1 ? '' : 's'} in total. Labels print in one window, two across the page — check your printer has labels loaded.
            </p>
          </>
        )}
        {error && (
          <p className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-[var(--danger)]">{error}</p>
        )}
      </div>
    </Modal>
  );
}
