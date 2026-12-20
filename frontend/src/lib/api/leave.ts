import api from './axios';
import type { PaginationMeta } from './pagination';

/**
 * Leave & off days API. Mirrors backend/src/controllers/leave.controller.js.
 *
 * Permissions (see backend/src/constants/permissions.js): `leave:manage`
 * sets allowances / off-day patterns and approves/rejects; `leave:apply`
 * applies for own leave and marks own off days. The server enforces
 * "own record only" and the branch-login read-only rule; this client
 * only hides controls.
 */

/** A staff member's leave/off state on one date (leave.service.js shape). */
export interface LeaveDayStatus {
  kind: 'off' | 'on-leave';
  /** 'pattern' = weekly off day from the leave rules; 'adhoc' = a marked-off day. */
  source?: 'pattern' | 'adhoc';
  reason: string;
  /** Last day of the approved leave (on-leave only). */
  endDate?: string;
  requestId?: string;
  offDayId?: string;
}

export interface LeaveSetting {
  id?: string;
  /** null = the store default every staff member without an override inherits. */
  staffId: string | null;
  staffName?: string;
  /** Annual days — kept for compat; mirrors allowances.annual. */
  annualDaysAllowed: number;
  /** Per-type yearly allowances. Unpaid has no allowance (no limit). */
  allowances?: { annual: number; sick: number };
  /** Weekday numbers, 0 = Sunday … 6 = Saturday. */
  offDays: number[];
  offDayNames: string[];
  setBy?: string;
  setByName?: string;
  setAt?: string;
  updatedAt?: string;
}

/** One leave type's slice of a balance: allowed / used / planned / remaining. */
export interface LeaveTypeBalance {
  /** null = no limit (unpaid leave). */
  allowed: number | null;
  used: number;
  planned: number;
  /** null when there is no limit to count down from. */
  remaining: number | null;
}

export interface LeaveBalance {
  staffId: string;
  year: number;
  /** Per-type balances. */
  types: {
    annual: LeaveTypeBalance;
    sick: LeaveTypeBalance;
    unpaid: LeaveTypeBalance;
  };
  /** Annual leave days allowed by the effective rules (top level = annual, for compat). */
  allowed: number;
  /** Calendar days of approved annual leave overlapping the year. */
  used: number;
  /** Calendar days of pending annual requests overlapping the year. */
  planned: number;
  /** allowed − used − planned: what a new annual request may still ask for. */
  remaining: number;
  /** The staff member's weekly off days (for context, not deducted). */
  offDays: number[];
}

export type LeaveRequestType = 'annual' | 'sick' | 'unpaid';

export const LEAVE_TYPE_LABELS: Record<LeaveRequestType, string> = {
  annual: 'Annual',
  sick: 'Sick',
  unpaid: 'Unpaid',
};

export type LeaveHalfDay = 'morning' | 'afternoon';

export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn' | 'cancelled';

export interface LeaveRequest {
  id: string;
  staffId: string;
  staffName?: string;
  branchId?: string;
  branchName?: string;
  type: LeaveRequestType;
  /** null = full days; otherwise only that half of the day is leave. */
  halfDay: LeaveHalfDay | null;
  startDate: string;
  endDate: string;
  days: number;
  reason: string;
  status: LeaveRequestStatus;
  decidedBy?: string;
  decidedByName?: string;
  decisionNote?: string;
  decidedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OffDay {
  id: string;
  staffId: string;
  staffName?: string;
  branchId?: string;
  branchName?: string;
  date: string;
  reason?: string;
  source: 'self' | 'admin';
  createdByName?: string;
  createdAt: string;
}

export interface LeaveCalendarEntry {
  staffId: string;
  staffName: string;
  branchId: string | null;
  branchName?: string;
  date: string;
  kind: 'off' | 'on-leave';
  source?: 'pattern' | 'adhoc';
  /** Leave type, for on-leave entries. */
  type?: LeaveRequestType;
  /** Which half of the day, for half-day leave. */
  halfDay?: LeaveHalfDay | null;
  reason: string;
  requestId?: string;
  endDate?: string;
  offDayId?: string;
}

export const WEEKDAYS = [
  { value: 0, label: 'Sunday' },
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
];

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const leaveApi = {
  getSettings: () =>
    api
      .get<{ storeDefault: LeaveSetting; overrides: LeaveSetting[] }>('/api/leave/settings')
      .then((res) => res.data),

  setSetting: (data: {
    staffId?: string | null;
    annualDaysAllowed?: number;
    allowances?: { annual?: number; sick?: number };
    offDays?: number[];
  }) =>
    api
      .put<{ setting: LeaveSetting }>('/api/leave/settings', data)
      .then((res) => res.data.setting),

  getMyBalance: (year?: number) =>
    api
      // Contract: GET /api/leave/balance returns the balance itself
      // (no wrapper); tolerate the old { balance } wrapper too.
      .get<LeaveBalance | { balance: LeaveBalance }>(`/api/leave/balance${query({ year })}`)
      .then((res) => ('balance' in res.data ? res.data.balance : res.data)),

  getBalanceForStaff: (staffId: string, year?: number) =>
    api
      .get<{ balance: LeaveBalance; staff: { id: string; name: string } }>(
        `/api/leave/balance/${staffId}${query({ year })}`
      )
      .then((res) => res.data),

  markOffDay: (data: { date?: string; reason?: string; staffId?: string }) =>
    api
      .post<{ offDay: OffDay | null; alreadyOff?: boolean; status: LeaveDayStatus; date: string }>(
        '/api/leave/off-days',
        data
      )
      .then((res) => res.data),

  cancelOffDay: (date: string, staffId?: string) =>
    api
      .delete<{ cancelled: boolean; date: string; source?: 'adhoc' | 'pattern' }>(
        `/api/leave/off-days/${date}${query({ staffId })}`
      )
      .then((res) => res.data),

  getOffDays: (params: { staffId?: string; branchId?: string; from?: string; to?: string } = {}) =>
    api
      .get<{ offDays: OffDay[]; pagination: PaginationMeta }>(`/api/leave/off-days${query(params)}`)
      .then((res) => res.data),

  applyForLeave: (data: {
    startDate: string;
    days: number;
    type: LeaveRequestType;
    halfDay?: LeaveHalfDay | null;
    reason: string;
  }) =>
    api
      .post<{ request: LeaveRequest; balance: LeaveBalance }>('/api/leave/requests', data)
      .then((res) => res.data),

  getRequests: (
    params: {
      status?: LeaveRequestStatus;
      staffId?: string;
      branchId?: string;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
    } = {}
  ) =>
    api
      .get<{ requests: LeaveRequest[]; pagination?: PaginationMeta }>(
        `/api/leave/requests${query(params)}`
      )
      .then((res) => res.data),

  getRequest: (id: string) =>
    api.get<{ request: LeaveRequest }>(`/api/leave/requests/${id}`).then((res) => res.data.request),

  approveRequest: (id: string, note?: string) =>
    api
      .post<{ request: LeaveRequest }>(`/api/leave/requests/${id}/approve`, { note })
      .then((res) => res.data.request),

  rejectRequest: (id: string, note: string) =>
    api
      .post<{ request: LeaveRequest }>(`/api/leave/requests/${id}/reject`, { note })
      .then((res) => res.data.request),

  /** Take back your own request (pending, or approved and not yet started). */
  withdrawRequest: (id: string) =>
    api
      .post<{ request: LeaveRequest }>(`/api/leave/requests/${id}/withdraw`, {})
      .then((res) => res.data.request),

  /** An admin cancels an approved request in scope. */
  cancelRequest: (id: string, note?: string) =>
    api
      .post<{ request: LeaveRequest }>(`/api/leave/requests/${id}/cancel`, { note })
      .then((res) => res.data.request),

  getCalendar: (params: { from?: string; to?: string; branchId?: string; staffId?: string } = {}) =>
    api
      .get<{ from?: string; to?: string; entries: LeaveCalendarEntry[] }>(
        `/api/leave/calendar${query(params)}`
      )
      .then((res) => res.data),
};
