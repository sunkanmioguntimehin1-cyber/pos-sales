import api from './axios';
import { appendPagination, toPagedResult, type PaginationMeta, type PaginationParams, type PagedResult } from './pagination';

export interface OrderItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  /** Chosen size for sized products; '' (or absent on old orders) when unsized. */
  size?: string;
  /** Size range the size belongs to; ''/absent when unsized. */
  sex?: '' | 'female' | 'male';
}

/** Shape the backend returns after `.populate('customerId', 'name email')`. */
export interface PopulatedCustomerRef {
  _id: string;
  id: string;
  name: string;
  email?: string;
}

/** Shape the backend returns after `.populate('staffId'|'branchId', 'name')`. */
export interface PopulatedNameRef {
  _id: string;
  id: string;
  name: string;
}

/** One recorded leg of how a sale was paid (server-validated). */
export interface OrderPayment {
  method: 'cash' | 'transfer' | 'pos';
  amount: number;
  bankId?: string;
  bankName?: string;
  terminalId?: string;
  terminalName?: string;
  reference?: string;
  changeDue?: number;
}

export interface Order {
  id: string;
  _id?: string;
  orderNumber: string;
  items: OrderItem[];
  subtotal: number;
  /**
   * Recorded tax amount: the portion inside the selling prices when
   * `taxIncluded`, otherwise tax added on top (₦0 when the POS toggle
   * was off, which is the default).
   */
  tax: number;
  /** Tax rate (%) snapshot at sale time; absent on pre-snapshot orders. */
  taxRate?: number;
  /** Whether selling prices included tax at sale time; absent on old orders. */
  taxIncluded?: boolean;
  /** Amount deducted from the tax-inclusive total. */
  discount?: number;
  /** The approved discount request's rate (%) that produced `discount`. */
  discountRate?: number;
  /** Approved discount request this sale spent, if any. */
  discountRequestId?: string;
  total: number;
  paymentMethod?: string;
  /** Recorded payment legs; absent/empty on orders placed before Pass A. */
  payments?: OrderPayment[];
  changeDue?: number;
  receiptEmailedAt?: string;
  receiptEmailRecipient?: string;
  status: 'pending' | 'completed' | 'cancelled' | 'refunded';
  /**
   * Populated into these three fields by the backend, so they arrive as objects
   * (with just `name` selected) rather than ids.
   */
  customerId?: string | PopulatedCustomerRef | null;
  staffId: string | PopulatedNameRef;
  branchId?: string | PopulatedNameRef | null;
  notes?: string;
  createdAt: string;
}

/**
 * Checkout payload (Pass A): intent only. The server prices the sale from
 * real product prices + store tax/discount settings and validates the
 * payment lines against its own total — client money figures are not sent.
 */
export interface CreateOrderData {
  /** `size` is the chosen size for sized products, '' for unsized ones. */
  items: { productId: string; quantity: number; size: string }[];
  /** One line per payment method; split sales send every line. */
  payments: {
    method: 'cash' | 'transfer' | 'pos';
    amount: number;
    bankId?: string;
    terminalId?: string;
    reference?: string;
  }[];
  /**
   * Apply the discount from an approved discount request. The server
   * only discounts a sale backed by an approved, unexpired, unused
   * request for this branch, and uses the request's rate — a discount
   * intent without `discountRequestId` is rejected with a 400.
   */
  applyDiscount?: boolean;
  /** Approved discount request this sale spends (required when discounting). */
  discountRequestId?: string;
  /**
   * Add tax on top for this sale. Only meaningful when selling prices
   * exclude tax (Settings → Tax Settings); the toggle starts off, and
   * switching it on needs pos:discount. When prices include tax the
   * server ignores this, extracts the tax portion for the receipt, and
   * never adds tax on top.
   */
  taxEnabled?: boolean;
  /** One UUID per checkout attempt; retries reuse it, a new sale mints one. */
  idempotencyKey?: string;
  /** Attributes the sale to this staff member instead of the logged-in user. */
  staffId?: string;
  customerId?: string;
  branchId?: string;
  notes?: string;
}

function nameOf(value: string | { name: string } | null | undefined): string | undefined {
  if (!value) return undefined;
  return typeof value === 'string' ? undefined : value.name;
}

export function getOrderCustomerName(order: Pick<Order, 'customerId'>): string | undefined {
  return nameOf(order.customerId);
}

export function getOrderStaffName(order: Pick<Order, 'staffId'>): string | undefined {
  return nameOf(order.staffId);
}

export function getOrderBranchName(order: Pick<Order, 'branchId'>): string | undefined {
  return nameOf(order.branchId);
}

/**
 * Completed-sale totals for the Sales summary header, computed server-side
 * over the whole filtered set (not just the visible page). The payment
 * breakdown sums recorded payments[] legs net of cash change, falling back
 * to the legacy paymentMethod label for pre-Pass-A orders ('other' when
 * the label names no known method).
 */
export interface OrderSummary {
  revenue: number;
  transactions: number;
  averageBasket: number;
  byPaymentMethod: { method: 'cash' | 'transfer' | 'pos' | 'other'; amount: number; legs: number }[];
}

export type OrderListParams = {
  status?: string;
  branchId?: string;
  customerId?: string;
  /** Seller of record; 'me' = the signed-in staff member, 'all' = no filter. Server-enforced per caller (see reportScope.service.js). */
  staffId?: string;
  startDate?: string;
  endDate?: string;
  /** 'cash' | 'transfer' | 'pos'; matches payments[] legs or the legacy label. */
  paymentMethod?: string;
  /** Matches order number, customer name, or item product name. */
  search?: string;
  /** Ask the backend for the completed-sale summary alongside the list. */
  summary?: boolean;
} & PaginationParams;

function ordersQuery(params?: OrderListParams): string {
  const searchParams = new URLSearchParams();
  if (params?.status) searchParams.set('status', params.status);
  if (params?.branchId) searchParams.set('branchId', params.branchId);
  if (params?.customerId) searchParams.set('customerId', params.customerId);
  if (params?.staffId) searchParams.set('staffId', params.staffId);
  if (params?.startDate) searchParams.set('startDate', params.startDate);
  if (params?.endDate) searchParams.set('endDate', params.endDate);
  if (params?.paymentMethod) searchParams.set('paymentMethod', params.paymentMethod);
  if (params?.search) searchParams.set('search', params.search);
  if (params?.summary) searchParams.set('summary', '1');
  appendPagination(searchParams, params);
  const query = searchParams.toString();
  return `/api/orders${query ? `?${query}` : ''}`;
}

export const ordersApi = {
  getAll: (params?: OrderListParams) =>
    api.get<{ orders: Order[]; pagination?: PaginationMeta }>(ordersQuery(params)).then(res => res.data.orders),

  /** Same list, with the pagination metadata (and optional summary) the Sales UI needs. */
  getAllPaged: (params?: OrderListParams): Promise<PagedResult<Order> & { summary?: OrderSummary }> =>
    api.get<{ orders: Order[]; pagination?: PaginationMeta; summary?: OrderSummary }>(ordersQuery(params))
      .then(res => ({ ...toPagedResult(res.data.orders, res.data.pagination, params), summary: res.data.summary })),
  
  getById: (orderId: string) => 
    api.get<{ order: Order }>(`/api/orders/${orderId}`).then(res => res.data.order),
  
  create: (data: CreateOrderData) => 
    api.post<{ order: Order }>('/api/orders', data).then(res => res.data.order),
  
  emailReceipt: (orderId: string, email?: string) =>
    api
      .post<{ message: string; recipient: string; emailedAt: string; order: Order }>(
        `/api/orders/${orderId}/email-receipt`,
        email ? { email } : {},
      )
      .then(res => res.data),

  updateStatus: (orderId: string, status: Order['status']) => 
    api.put<{ order: Order }>(`/api/orders/${orderId}/status`, { status }).then(res => res.data.order),
};
