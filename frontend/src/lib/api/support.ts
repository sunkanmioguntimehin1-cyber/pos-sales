import api from './axios';
import { appendPagination, toPagedResult, type PaginationMeta, type PaginationParams, type PagedResult } from './pagination';

/**
 * Support tickets: staff/branch reports and customer product requests.
 * Visibility is branch-scoped server-side (`support:view-own` = own branch
 * + own tickets; `support:manage` = every branch), so the client never
 * filters for privacy — it only sends the user's chosen list filters.
 */

export type SupportType = 'issue' | 'product_request' | 'other';
export type SupportStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
export type SupportPriority = 'low' | 'normal' | 'high' | 'urgent';

export const SUPPORT_TYPE_LABELS: Record<SupportType, string> = {
  issue: 'Report an issue',
  product_request: 'New product request (customer request)',
  other: 'Other',
};

export const SUPPORT_STATUS_LABELS: Record<SupportStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const SUPPORT_PRIORITY_LABELS: Record<SupportPriority, string> = {
  low: 'Low',
  normal: 'Normal',
  high: 'High',
  urgent: 'Urgent',
};

export interface PopulatedRef {
  _id: string;
  id: string;
  name: string;
  role?: string;
  type?: 'head_office' | 'branch';
}

export interface ProductRequestDetails {
  productName: string;
  categorySuggestion?: string;
  sizeStoneNotes?: string;
  quantityWanted?: number;
  customerWaiting?: boolean;
}

export interface SupportComment {
  _id: string;
  id?: string;
  authorId: string;
  authorName?: string;
  authorRole?: string;
  /** Staff member a branch login attributed the comment to, if picked. */
  reportedByStaffId?: string;
  reportedByName?: string;
  body: string;
  createdAt: string;
}

export interface SupportTicket {
  id: string;
  _id?: string;
  type: SupportType;
  title: string;
  description?: string;
  priority: SupportPriority;
  status: SupportStatus;
  branchId: string | PopulatedRef;
  branchName?: string;
  createdBy: string | PopulatedRef;
  createdByName?: string;
  createdByRole?: string;
  reportedByStaffId?: string | PopulatedRef | null;
  reportedByName?: string;
  customerName?: string;
  customerPhone?: string;
  productRequest?: ProductRequestDetails;
  assigneeId?: string | PopulatedRef | null;
  assigneeName?: string;
  resolutionNote?: string;
  resolvedAt?: string;
  closedAt?: string;
  comments: SupportComment[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateSupportTicketData {
  type: SupportType;
  title?: string;
  description?: string;
  priority?: SupportPriority;
  customerName?: string;
  customerPhone?: string;
  productRequest?: ProductRequestDetails;
  /**
   * Branch-login attribution: the staff member raising it. Omit for a
   * personal login (you are the reporter) or to attribute to the branch.
   * The server validates same-branch; the branch itself is auto-filled
   * from the creator and is never sent by staff/branch logins.
   */
  reportedByStaffId?: string;
  /** Admin-only: raise for another branch. Staff/branch never send this. */
  branchId?: string;
}

export interface UpdateSupportTicketData {
  status?: SupportStatus;
  /** Staff id of an admin holder of `support:manage`, or null to unassign. */
  assigneeId?: string | null;
  priority?: SupportPriority;
  resolutionNote?: string;
}

export type SupportListParams = {
  status?: SupportStatus;
  type?: SupportType;
  branchId?: string;
  priority?: SupportPriority;
  search?: string;
} & PaginationParams;

export interface SupportCounts {
  counts: Record<SupportStatus, number>;
  /** Open + in progress — the sidebar badge number. */
  openCount: number;
  canManage: boolean;
}

export interface SupportAssignee {
  id: string;
  name: string;
  role: string;
  roleName: string;
}

function refName(value: string | PopulatedRef | null | undefined, snapshot?: string): string | undefined {
  if (value && typeof value === 'object' && value.name) return value.name;
  return snapshot;
}

export function getTicketBranchName(ticket: SupportTicket): string | undefined {
  return refName(ticket.branchId, ticket.branchName);
}

export function getTicketReporterName(ticket: SupportTicket): string | undefined {
  return refName(ticket.reportedByStaffId, ticket.reportedByName);
}

export function getTicketCreatorName(ticket: SupportTicket): string | undefined {
  return refName(ticket.createdBy, ticket.createdByName);
}

export function getTicketAssigneeName(ticket: SupportTicket): string | undefined {
  return refName(ticket.assigneeId, ticket.assigneeName);
}

export function getTicketRef(ticket: Pick<SupportTicket, 'id' | '_id'>): string {
  return `SUP-${String(ticket.id ?? ticket._id ?? '').slice(0, 8).toUpperCase()}`;
}

export const supportApi = {
  getAll: (params?: SupportListParams): Promise<PagedResult<SupportTicket>> => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set('status', params.status);
    if (params?.type) searchParams.set('type', params.type);
    if (params?.branchId) searchParams.set('branchId', params.branchId);
    if (params?.priority) searchParams.set('priority', params.priority);
    if (params?.search) searchParams.set('search', params.search);
    appendPagination(searchParams, params);
    const query = searchParams.toString();
    return api
      .get<{ tickets: SupportTicket[]; pagination?: PaginationMeta }>(
        `/api/support${query ? `?${query}` : ''}`
      )
      .then((res) => toPagedResult(res.data.tickets ?? [], res.data.pagination, params));
  },

  getById: (ticketId: string) =>
    api.get<{ ticket: SupportTicket }>(`/api/support/${ticketId}`).then((res) => res.data.ticket),

  getCounts: () => api.get<SupportCounts>('/api/support/counts').then((res) => res.data),

  getAssignees: () =>
    api.get<{ assignees: SupportAssignee[] }>('/api/support/assignees').then((res) => res.data.assignees),

  create: (data: CreateSupportTicketData) =>
    api.post<{ ticket: SupportTicket }>('/api/support', data).then((res) => res.data.ticket),

  addComment: (ticketId: string, data: { body: string; reportedByStaffId?: string }) =>
    api
      .post<{ ticket: SupportTicket }>(`/api/support/${ticketId}/comments`, data)
      .then((res) => res.data.ticket),

  update: (ticketId: string, data: UpdateSupportTicketData) =>
    api.patch<{ ticket: SupportTicket }>(`/api/support/${ticketId}`, data).then((res) => res.data.ticket),
};
