import api from './axios';
import type { PaginationMeta } from './pagination';

/**
 * Requests module API. Mirrors backend/src/controllers/requests.controller.js.
 *
 * One unified, read-only list of every request and approval in the app —
 * leave, discount, transfer, role deletion, off days — per branch. This
 * module decides nothing: approving / rejecting from here calls each
 * kind's own endpoint (leaveApi, discountRequestsApi, transfersApi,
 * rolesApi) with their existing permission and scope checks.
 */

export type RequestKind = 'leave' | 'discount' | 'transfer' | 'role-delete' | 'off-day';

export type RequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'used'
  | 'withdrawn'
  | 'active';

export interface UnifiedRequest {
  /** Unique across kinds: `${kind}:${recordId}`. */
  id: string;
  kind: RequestKind;
  kindLabel: string;
  branchId?: string | null;
  branchName?: string;
  requestedBy?: string | null;
  requestedByName?: string;
  summary: string;
  status: RequestStatus;
  /** True when an approved discount's hour has run out. */
  expired?: boolean;
  decidedBy?: string | null;
  decidedByName?: string;
  decidedAt?: string;
  note?: string;
  /** The underlying record's id — what the decide endpoints take. */
  entityId: string;
  /** Branch whose admin decides the item (source branch for a transfer);
      only present where it differs from branchId. */
  decideBranchId?: string | null;
  /** In-app path to the request's own screen. */
  link: string;
  createdAt: string;
}

export const REQUEST_KIND_LABELS: Record<RequestKind, string> = {
  leave: 'Leave',
  discount: 'Discount',
  transfer: 'Transfer',
  'role-delete': 'Role deletion',
  'off-day': 'Off day',
};

export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  pending: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  used: 'Used',
  withdrawn: 'Withdrawn',
  active: 'Off day',
};

export interface RequestsListParams {
  branchId?: string;
  type?: RequestKind;
  status?: RequestStatus;
  search?: string;
  page?: number;
  limit?: number;
}

export const requestsApi = {
  getAll: (params?: RequestsListParams) =>
    api
      .get<{ requests: UnifiedRequest[]; pagination: PaginationMeta }>('/api/requests', { params })
      .then((res) => res.data),
};
