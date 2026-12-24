import api from './axios';
import type { PaginationMeta } from './pagination';

/**
 * Discount requests API. Mirrors backend/src/controllers/discountRequests.controller.js.
 *
 * Discounts are by approval, never by toggle: the till asks for a
 * percentage for one sale and a super admin / admin (`discounts:manage`)
 * approves or rejects it. The server enforces the branch scope and that
 * only an approved, unexpired, unused request discounts a sale.
 */

export type DiscountRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'used';

export interface DiscountRequest {
  id: string;
  requestedBy?: string | null;
  requestedByName?: string;
  branchId?: string | null;
  branchName?: string;
  /** Discount percentage the till asked for. */
  requestedRate: number;
  reason?: string;
  /** Till snapshot at request time, for the approver's context only. */
  saleTotal?: number;
  itemCount?: number;
  status: DiscountRequestStatus;
  /** True when an approved request's hour has run out. */
  expired?: boolean;
  decidedBy?: string | null;
  decidedByName?: string;
  decisionNote?: string;
  decidedAt?: string;
  expiresAt?: string;
  usedByOrderId?: string;
  createdAt: string;
  updatedAt?: string;
}

export const DISCOUNT_REQUEST_STATUS_LABELS: Record<DiscountRequestStatus, string> = {
  pending: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  used: 'Used on a sale',
};

export const discountRequestsApi = {
  create: (data: {
    requestedRate: number;
    reason?: string;
    /** PIN-verified staff member asking — required (server 400 without it). */
    staffId: string;
    branchId?: string;
    saleTotal?: number;
    itemCount?: number;
  }) =>
    api
      .post<{ request: DiscountRequest }>('/api/discount-requests', data)
      .then((res) => res.data.request),

  getAll: (params?: { status?: DiscountRequestStatus; branchId?: string; page?: number; limit?: number }) => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set('status', params.status);
    if (params?.branchId) searchParams.set('branchId', params.branchId);
    if (params?.page !== undefined) searchParams.set('page', String(params.page));
    if (params?.limit !== undefined) searchParams.set('limit', String(params.limit));
    const query = searchParams.toString();
    return api
      .get<{ requests: DiscountRequest[]; pagination?: PaginationMeta }>(
        `/api/discount-requests${query ? `?${query}` : ''}`
      )
      .then((res) => ({ requests: res.data.requests ?? [], pagination: res.data.pagination }));
  },

  getById: (requestId: string) =>
    api
      .get<{ request: DiscountRequest }>(`/api/discount-requests/${requestId}`)
      .then((res) => res.data.request),

  approve: (requestId: string, note?: string) =>
    api
      .post<{ request: DiscountRequest }>(`/api/discount-requests/${requestId}/approve`, note ? { note } : {})
      .then((res) => res.data.request),

  reject: (requestId: string, note: string) =>
    api
      .post<{ request: DiscountRequest }>(`/api/discount-requests/${requestId}/reject`, { note })
      .then((res) => res.data.request),

  cancel: (requestId: string) =>
    api
      .post<{ request: DiscountRequest }>(`/api/discount-requests/${requestId}/cancel`, {})
      .then((res) => res.data.request),
};
