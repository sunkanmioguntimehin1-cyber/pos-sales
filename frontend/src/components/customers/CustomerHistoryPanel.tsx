'use client';
import { IconReceipt, IconCreditCard, IconStore, IconUser } from '@/components/ui/Icons';
import { Customer } from '@/lib/api/customers';
import { useOrders, getOrderStaffName, getOrderBranchName } from '@/lib/hooks';

interface CustomerHistoryPanelProps {
  customer: Customer | null;
}

interface OrderItem {
  name: string;
  quantity: number;
  unitPrice: number;
  total: number;
}

interface OrderData {
  id: string;
  orderId: string;
  date: string;
  time: string;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  paymentMethod: string;
  cashier: string;
  branch: string;
}

export function CustomerHistoryPanel({ customer }: CustomerHistoryPanelProps) {
  // Hook must run unconditionally, so it is called before the null guard; the
  // query is only enabled once a customer is actually selected.
  const { data: orders = [], isLoading } = useOrders({
    customerId: customer?.id,
    enabled: !!customer,
  });

  if (!customer) return null;

  const orderData: OrderData[] = orders.map((order) => {
    const created = new Date(order.createdAt);
    return {
      id: order.id,
      orderId: order.orderNumber,
      date: created.toLocaleDateString(),
      time: created.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      items: order.items.map((item) => ({
        name: item.productName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        total: item.totalPrice,
      })),
      subtotal: order.subtotal,
      tax: order.tax,
      discount: order.discount ?? 0,
      total: order.total,
      paymentMethod: order.paymentMethod || '-',
      cashier: getOrderStaffName(order) || '-',
      branch: getOrderBranchName(order) || '-',
    };
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
        <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-3">Customer Summary</div>
        <div className="grid grid-cols-2 gap-3">
          <div className="text-center p-3 bg-[var(--card)] rounded-lg border border-[var(--border)]">
            <div className="text-[10px] text-subtle mb-1">Total Orders</div>
            <div className="text-lg font-extrabold text-[var(--text)]">{customer.visitCount || 0}</div>
          </div>
          <div className="text-center p-3 bg-[var(--card)] rounded-lg border border-[var(--border)]">
            <div className="text-[10px] text-subtle mb-1">Total Spent</div>
            <div className="text-lg font-extrabold text-[var(--success)]">₦{(customer.totalSpent || 0).toLocaleString()}</div>
          </div>
        </div>
        {customer.branches && customer.branches.length > 0 && (
          <div className="mt-3 flex items-center gap-2 text-[11px] text-subtle">
            <IconStore size={12} />
            <span>Branches: <span className="text-muted">{customer.branches.join(', ')}</span></span>
          </div>
        )}
      </div>

      <div>
        <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-3 flex items-center gap-2">
          <IconReceipt size={12} />
          Purchase History
        </div>
        {isLoading ? (
          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-8 text-center">
            <div className="text-subtle text-[13px]">Loading purchase history…</div>
          </div>
        ) : orderData.length === 0 ? (
          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-8 text-center">
            <div className="text-subtle text-[13px]">No purchase history found</div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {orderData.map(order => (
              <OrderCard key={order.id} order={order} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function OrderCard({ order }: { order: OrderData }) {
  return (
    <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] text-[var(--primary)] font-semibold">{order.orderId}</span>
          <span className="text-[10px] text-subtle">·</span>
          <span className="text-[11px] text-muted">{order.date} at {order.time}</span>
        </div>
        <span className="text-[13px] font-bold text-[var(--success)]">₦{order.total.toFixed(2)}</span>
      </div>
      
      <div className="px-4 py-3 border-b border-[var(--border)]">
        <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-2">Items Purchased</div>
        <div className="flex flex-col gap-1.5">
          {order.items.map((item, index) => (
            <div key={index} className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-muted">{item.name}</span>
                <span className="text-[10px] text-subtle">x{item.quantity}</span>
              </div>
              <span className="text-[12px] text-muted">₦{item.total.toFixed(2)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="px-4 py-3 flex items-center justify-between bg-[var(--card)]/50">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5 text-[10px] text-subtle">
            <IconCreditCard size={12} />
            <span>{order.paymentMethod}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-subtle">
            <IconUser size={12} />
            <span>{order.cashier}</span>
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-subtle">
            <IconStore size={12} />
            <span>{order.branch}</span>
          </div>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-subtle">
          {order.discount > 0 && <span className="text-[var(--warning)]">-₦{order.discount.toFixed(2)}</span>}
          <span>Tax: ₦{order.tax.toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
}
