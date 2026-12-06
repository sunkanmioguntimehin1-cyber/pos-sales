import api from './axios';
import type { PaginationMeta } from './pagination';

/** One staff-activity entry. The log is super-admin only (server-enforced). */
export interface ActivityEntry {
  id: string;
  actorId: string | null;
  actorName?: string;
  actorRole?: string;
  branchId: string | null;
  branchName?: string;
  type: string;
  summary: string;
  entityType?: string;
  entityId?: string;
  entityRef?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface ActivityParams {
  staffId?: string;
  branchId?: string;
  /** Exact type or a family prefix, e.g. `support.` or `attendance.`. */
  type?: string;
  from?: string;
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export const activityApi = {
  getAll: (params: ActivityParams = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    const text = search.toString();
    return api
      .get<{ activity: ActivityEntry[]; pagination: PaginationMeta; types: string[] }>(
        `/api/activity${text ? `?${text}` : ''}`
      )
      .then((res) => res.data);
  },
};

/** Friendly labels for the known activity types; unknown types show as-is. */
export const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  'auth.login': 'Sign in',
  'attendance.clock_in': 'Clock in',
  'attendance.clock_out': 'Clock out',
  'attendance.corrected': 'Attendance corrected',
  'attendance.manual_entry': 'Manual attendance entry',
  'sale.completed': 'Sale completed',
  'order.refunded': 'Order refunded',
  'order.cancelled': 'Order cancelled',
  'order.status_changed': 'Order status changed',
  'stock.received': 'Stock received',
  'stock.adjusted': 'Stock adjusted',
  'transfer.created': 'Transfer created',
  'transfer.requested': 'Transfer requested',
  'transfer.approved': 'Transfer approved',
  'transfer.rejected': 'Transfer rejected',
  'product.created': 'Product created',
  'product.updated': 'Product edited',
  'product.deleted': 'Product deleted',
  'customer.created': 'Customer added',
  'customer.updated': 'Customer edited',
  'customer.deleted': 'Customer deleted',
  'staff.created': 'Staff added',
  'staff.updated': 'Staff edited',
  'staff.deleted': 'Staff deleted',
  'staff.passcode_reset': 'Passcode reset',
  'branch.created': 'Branch created',
  'branch.updated': 'Branch edited',
  'branch.deleted': 'Branch deleted',
  'support.ticket_created': 'Support ticket opened',
  'support.ticket_updated': 'Support ticket updated',
  'support.ticket_resolved': 'Support ticket resolved',
};
