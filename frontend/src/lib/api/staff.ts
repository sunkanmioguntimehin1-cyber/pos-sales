import api from './axios';
import { appendPagination, toPagedResult, type PaginationMeta, type PaginationParams, type PagedResult } from './pagination';
import type { LeaveDayStatus } from './leave';

export type { LeaveDayStatus } from './leave';

/**
 * A staff member's current clock state, as judged by the server
 * (clockGate.service.js) against the branch the list was read for:
 * - 'clocked-in': open record today at this branch — may sell.
 * - 'not-clocked-in': no open record — the POS picker shows them
 *   disabled and refers them to the Attendance page to clock in.
 * - 'clocked-in-elsewhere' / 'stale-clock-in' (previous day or >16h) /
 *   'future-clock-in': an open record exists but does not count here —
 *   sale blocked; clock out / correct it on the Attendance page first.
 */
export interface StaffClockStatus {
  status:
    | 'clocked-in'
    | 'not-clocked-in'
    | 'clocked-in-elsewhere'
    | 'stale-clock-in'
    | 'future-clock-in';
  isClockedIn: boolean;
  isValidForSale: boolean;
  isStale: boolean;
  staleReason: 'previous-day' | 'over-16-hours' | 'future-clock-in' | null;
  clockInAt: string | null;
  branchId: string | null;
  branchName?: string;
}

export interface Staff {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  /**
   * The role key stored on the record — a string naming a role in /api/roles
   * (e.g. 'cashier'), not a foreign key. See `roleName` for the display name.
   */
  role: string;
  roleName?: string;
  roleColor?: string;
  status: 'active' | 'inactive';
  /**
   * The location this person works at. `null` on a database that predates
   * branch assignment and has not been backfilled since — the backend never
   * treats it as "works everywhere", it files those at the head office on boot.
   */
  branchId: string | null;
  /** Present only when the list was read with the branch populated. */
  branchName?: string;
  branchType?: 'head_office' | 'branch';
  /** Whether a POS passcode has been set (the hash itself is never sent). */
  hasPin?: boolean;
  /** Current clock state; present on list/member reads. */
  clock?: StaffClockStatus;
  /**
   * Today's leave/off state (leave.service.js shape): approved leave or
   * an off day. Present on list/member reads. The POS picker treats it
   * as not selectable, and the server sale gate blocks it too.
   */
  leaveStatus?: LeaveDayStatus | null;
  createdAt: string;
}

export interface CreateStaffData {
  name: string;
  email?: string;
  phone?: string;
  password?: string;
  /** Must match `password` when a password is sent; the server rejects a mismatch. */
  confirmPassword?: string;
  pin?: string;
  /** Must match `pin` when a PIN is sent; the server rejects a mismatch. */
  confirmPin?: string;
  /** A role key that must exist — the backend validates it against /api/roles. */
  role: string;
  status?: 'active' | 'inactive';
  /** Omit to file this person at the head office. */
  branchId?: string;
}

export type UpdateStaffData = Partial<CreateStaffData>;

export type StaffListParams = {
  role?: string; status?: string; search?: string; branchId?: string;
} & PaginationParams;

function staffQuery(params?: StaffListParams): string {
  const searchParams = new URLSearchParams();
  if (params?.role) searchParams.set('role', params.role);
  if (params?.status) searchParams.set('status', params.status);
  if (params?.search) searchParams.set('search', params.search);
  // Narrows to staff who work at this location, plus admins, who are not
  // location-bound. Used by the POS so a sale cannot be rung up by someone
  // based at a different branch.
  if (params?.branchId) searchParams.set('branchId', params.branchId);
  appendPagination(searchParams, params);
  const query = searchParams.toString();
  return `/api/staff${query ? `?${query}` : ''}`;
}

export const staffApi = {
  getAll: (params?: StaffListParams) =>
    api.get<{ staff: Staff[]; pagination?: PaginationMeta }>(staffQuery(params)).then(res => res.data.staff),

  /** Same list, with the pagination metadata the pager UI needs. */
  getAllPaged: (params?: StaffListParams): Promise<PagedResult<Staff>> =>
    api.get<{ staff: Staff[]; pagination?: PaginationMeta }>(staffQuery(params))
      .then(res => toPagedResult(res.data.staff, res.data.pagination, params)),

  getById: (staffId: string) =>
    api.get<{ staff: Staff }>(`/api/staff/${staffId}`).then(res => res.data.staff),

  create: (data: CreateStaffData) =>
    api.post<{ staff: Staff }>('/api/staff', data).then(res => res.data.staff),

  update: (staffId: string, data: UpdateStaffData) =>
    api.put<{ staff: Staff }>(`/api/staff/${staffId}`, data).then(res => res.data.staff),

  delete: (staffId: string) =>
    api.delete<{ message: string }>(`/api/staff/${staffId}`).then(res => res.data),

  verifyPin: (staffId: string, pin: string, branchId?: string) =>
    api.post<{ success: boolean; staff: { id: string; name: string; role: string } }>(
      '/api/staff/verify-pin',
      { staffId, pin, branchId }
    ).then(res => res.data),

  /**
   * Admin set/reset of a staff member's POS passcode (`staff:manage`, and the
   * backend refuses anyone whose role outranks the caller). No current
   * passcode is sent — this is the forgotten-passcode recovery path. The
   * response is the public staff record (`hasPin: true`); the PIN/hash are
   * never returned.
   */
  resetPin: (staffId: string, pin: string, confirmPin?: string) =>
    api.put<{ success: boolean; staff: Staff }>(`/api/staff/${staffId}/pin`, { pin, confirmPin })
      .then(res => res.data),

  /** Set the signed-in user's own POS passcode. `currentPin` is required when one already exists. */
  setMyPin: (data: { pin: string; currentPin?: string; confirmPin?: string }) =>
    api.put<{ success: boolean }>('/api/staff/me/pin', data).then(res => res.data),

  /** Change the signed-in user's own login password; the current one is always required. */
  changeMyPassword: (data: { currentPassword: string; newPassword: string; confirmPassword?: string }) =>
    api.put<{ success: boolean }>('/api/staff/me/password', data).then(res => res.data),
};
