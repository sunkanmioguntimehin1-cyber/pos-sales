'use client';
import { SidePanel } from '@/components/ui/SidePanel';
import { formatMoney } from '@/lib/utils/currency';
import { Order, getOrderCustomerName, getOrderStaffName, getOrderBranchName, useStore } from '@/lib/hooks';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { IconPrinter } from '@/components/ui/Icons';
import { printReceipt } from '@/lib/utils/printReceipt';
import toast from 'react-hot-toast';

const STATUS_BADGE_CLASS: Record<Order['status'], string> = {
  completed: 'badge-success',
  pending: 'badge-warning',
  refunded: 'badge-neutral',
  cancelled: 'badge-danger',
};

const currency = (value: number) => formatMoney(value);

/** "Female · Size 42" for a sized order item, '' when unsized. */
const itemSizeLabel = (item: { size?: string; sex?: string }): string =>
  item.size
    ? `${item.sex ? `${item.sex[0].toUpperCase()}${item.sex.slice(1)} · ` : ''}Size ${item.size}`
    : '';

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className={formLabelCls}>{label}</div>
      <div className="mt-0.5 text-[13px] font-medium">{value}</div>
    </div>
  );
}

function Collapsible({ title, children, defaultOpen = false }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <details
      className="card overflow-hidden [&_summary::-webkit-details-marker]:hidden"
      open={defaultOpen}
    >
      <summary className="section-bar cursor-pointer list-none rounded-none border-0">
        <span className="section-bar-title">{title}</span>
        <span className="section-bar-chevron">⌄</span>
      </summary>
      <div className="border-t px-4 py-3.5" style={{ borderColor: 'var(--border)' }}>
        {children}
      </div>
    </details>
  );
}

interface OrderDetailPanelProps {
  isOpen: boolean;
  onClose: () => void;
  order: Order | null;
  /** The single-order fetch is still running — show a loading state, not a blank panel. */
  isLoading?: boolean;
  /**
   * The single-order fetch failed. `denied` is a 403: the sale exists but
   * is outside the caller's branch/staff scope, so the panel explains
   * that instead of showing a blank panel or a bare error.
   */
  loadError?: { denied: boolean; message: string } | null;
}

export function OrderDetailPanel({ isOpen, onClose, order, isLoading = false, loadError = null }: OrderDetailPanelProps) {
  const { data: store } = useStore();
  if (!isOpen) return null;
  if (!order && !isLoading && !loadError) return null;

  const handlePrint = () => {
    // The print button only renders when an order is loaded; this is a
    // type guard, not a branch the UI can reach.
    if (!order) return;
    const opened = printReceipt({
      storeName: store?.name,
      orderNumber: order.orderNumber,
      customerName: getOrderCustomerName(order),
      staffName: getOrderStaffName(order),
      paymentMethod: order.paymentMethod,
      lines: order.items.map((item) => ({
        name: item.productName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        size: item.size ?? '',
        sex: item.sex ?? '',
      })),
      subtotal: order.subtotal,
      tax: order.tax,
      taxRate: order.taxRate,
      taxIncluded: order.taxIncluded,
      // A reprint is a customer receipt, so it follows the same setting.
      // The on-screen order detail above keeps showing tax — it is a
      // staff record, not the receipt.
      showTax: store?.settings?.tax?.showOnReceiptAndCheckout ?? true,
      discount: order.discount ?? 0,
      discountRate: order.discountRate ?? 0,
      total: order.total,
    });
    if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
  };

  const paid = order && order.status === 'completed' ? order.total : 0;
  const balanceDue = order && order.status === 'pending' ? order.total : 0;

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={onClose}
      title={order ? `Sale #${order.orderNumber}` : 'Sale details'}
      width="560px"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary">
            Close
          </button>
          {order && (
            <button onClick={handlePrint} className="btn btn-primary flex items-center gap-2">
              <IconPrinter size={14} /> Print Receipt
            </button>
          )}
        </>
      }
    >
      {isLoading ? (
        <p className="py-8 text-center text-[13px] text-muted">Loading sale…</p>
      ) : loadError ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[20px] font-bold text-[var(--warning)]">
            !
          </div>
          {loadError.denied ? (
            <>
              <p className="text-[14px] font-semibold">This sale is not available for your branch or role</p>
              <p className="max-w-[380px] text-[13px] text-muted">
                {loadError.message} Sales outside your branch — or recorded by another member of
                staff, when your role only sees your own sales — cannot be opened here.
              </p>
            </>
          ) : (
            <>
              <p className="text-[14px] font-semibold">Could not load this sale</p>
              <p className="max-w-[380px] text-[13px] text-muted">{loadError.message}</p>
            </>
          )}
        </div>
      ) : order ? (
      <div className="flex flex-col gap-4">
        <SectionBar title="Sale summary" />
        {/* Header fields */}
        <div className="card p-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <span className={`badge ${STATUS_BADGE_CLASS[order.status]}`}>{order.status}</span>
            <span className="text-[12px] text-subtle">
              {new Date(order.createdAt).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Customer" value={getOrderCustomerName(order) ?? 'Walk-in'} />
            <Field label="Cashier" value={getOrderStaffName(order) ?? '—'} />
            <Field label="Branch" value={getOrderBranchName(order) ?? '—'} />
            <Field label="Payment method" value={order.paymentMethod ? order.paymentMethod : '—'} />
          </div>
        </div>

        {/* Line items */}
        <div className="card overflow-hidden">
          <SectionBar title="Items" className="rounded-none" />
          <div className="scroll-area overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Size</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Unit price</th>
                  <th className="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {order.items.map((item, i) => (
                  <tr key={`${item.productId}-${item.size ?? ''}-${i}`}>
                    <td className="font-medium">{item.productName}</td>
                    <td>
                      {itemSizeLabel(item) ? (
                        <span className="inline-flex rounded-md bg-[var(--primary-soft)] px-1.5 py-0.5 text-[10px] font-extrabold text-[var(--primary)]">
                          {itemSizeLabel(item)}
                        </span>
                      ) : (
                        <span className="text-subtle">—</span>
                      )}
                    </td>
                    <td className="text-right tabular-nums">{item.quantity}</td>
                    <td className="text-right tabular-nums">{currency(item.unitPrice)}</td>
                    <td className="text-right font-semibold tabular-nums">{currency(item.totalPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Totals, journal style */}
        <div className="card overflow-hidden">
          <SectionBar title="Totals" className="rounded-none" />
          <div className="p-4">
          <div className="ml-auto flex w-full max-w-[280px] flex-col gap-1.5">
            <div className="flex justify-between text-[13px] text-muted">
              <span>{order.taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal'}</span>
              <span className="tabular-nums">{currency(order.taxIncluded ? order.subtotal - order.tax : order.subtotal)}</span>
            </div>
            <div className="flex justify-between text-[13px] text-muted">
              <span>Tax{order.taxRate !== undefined ? ` (${order.taxRate}%${order.taxIncluded ? ' included' : ''})` : ''}</span>
              <span className="tabular-nums">{currency(order.tax)}</span>
            </div>
            {!!order.discount && order.discount > 0 && (
              <div className="flex justify-between text-[13px] text-[var(--warning)]">
                <span>Discount{order.discountRate ? ` (${order.discountRate.toFixed(2)}%)` : ''}</span>
                <span className="tabular-nums">-{currency(order.discount)}</span>
              </div>
            )}
            <div className="my-1 h-px" style={{ backgroundColor: 'var(--border)' }} />
            <div className="flex justify-between text-[16px] font-bold">
              <span>Total</span>
              <span className="tabular-nums">{currency(order.total)}</span>
            </div>
            <div className="flex justify-between text-[13px] text-muted">
              <span>Amount paid</span>
              <span className="tabular-nums">{currency(paid)}</span>
            </div>
            <div className="flex justify-between text-[13px] font-semibold" style={{ color: balanceDue > 0 ? 'var(--warning)' : 'var(--success)' }}>
              <span>Balance due</span>
              <span className="tabular-nums">{currency(balanceDue)}</span>
            </div>
          </div>
          </div>
        </div>

        {/* Collapsible sections, in the reference's style */}
        <Collapsible title="Reference">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Order number" value={<span className="font-mono text-[12px]">{order.orderNumber}</span>} />
            <Field label="Status" value={order.status} />
            <Field label="Created" value={new Date(order.createdAt).toLocaleString()} />
            <Field label="Items" value={`${order.items.length} line${order.items.length !== 1 ? 's' : ''}`} />
          </div>
        </Collapsible>

        <Collapsible title="Payment history">
          {order.status === 'pending' ? (
            <p className="text-[13px] text-muted">No payment recorded yet — this order is still pending.</p>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] font-medium capitalize">{order.paymentMethod ?? 'Payment'}</div>
                <div className="text-[11.5px] text-subtle">
                  {new Date(order.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                </div>
              </div>
              <span className="text-[13px] font-semibold tabular-nums">{currency(paid)}</span>
            </div>
          )}
        </Collapsible>

        <Collapsible title="More information">
          <div className="grid grid-cols-1 gap-y-3">
            <Field label="Notes" value={order.notes ? order.notes : 'No notes on this order.'} />
            <Field label="Branch" value={getOrderBranchName(order) ?? '—'} />
          </div>
        </Collapsible>
      </div>
      ) : null}
    </SidePanel>
  );
}
