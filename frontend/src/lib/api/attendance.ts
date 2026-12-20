import api from './axios';
import type { PaginationMeta } from './pagination';
import type { StaffClockStatus } from './staff';
import type { LeaveDayStatus } from './leave';

export type { StaffClockStatus };
export type { LeaveDayStatus };

export type AttendanceStatus = 'present' | 'still-clocked-in' | 'missing-clock-out';

export interface AttendanceCorrection {
  editedBy?: string;
  editedByName?: string;
  reason: string;
  previousClockInAt?: string;
  previousClockOutAt?: string | null;
  clockInAt?: string;
  clockOutAt?: string | null;
  at: string;
}

export interface AttendanceRecord {
  id: string;
  staffId: string;
  staffName?: string;
  staffRole?: string;
  branchId: string;
  branchName?: string;
  clockInAt: string;
  clockOutAt: string | null;
  /** Closed: worked minutes. Open: minutes so far. */
  durationMinutes: number;
  hoursWorked: number;
  status: AttendanceStatus;
  isOpen: boolean;
  /** Open from a previous day or >16h: does not count for sales today. */
  isStale: boolean;
  staleReason: 'previous-day' | 'over-16-hours' | 'future-clock-in' | null;
  source: 'self' | 'till' | 'admin';
  clockOutSource?: 'self' | 'till' | 'admin';
  notes?: string;
  editedBy?: string;
  editedByName?: string;
  editReason?: string;
  corrections: AttendanceCorrection[];
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceRosterEntry {
  staffId: string;
  staffName: string;
  staffRole: string;
  branchId: string | null;
  branchName?: string;
  /** 'off' = weekly/ad-hoc off day, 'on-leave' = approved leave — neither counts as absent. */
  status: AttendanceStatus | 'not-in' | 'off' | 'on-leave';
  /** Today's leave/off state for this member, or null when available. */
  leaveStatus?: LeaveDayStatus | null;
  record: AttendanceRecord | null;
  /** Current clock state vs the member's assigned branch. */
  clock: StaffClockStatus;
}

export interface AttendanceToday {
  date: string;
  records: AttendanceRecord[];
  roster: AttendanceRosterEntry[];
  summary: { inNow: number; present: number; missingClockOut: number; notIn: number; off: number; onLeave: number };
  scope: 'all' | 'branch' | 'own';
}

export interface ClockData {
  /**
   * Omit to clock yourself in/out with your own login. Naming a staff
   * member (even yourself) is till clocking and requires their passcode.
   */
  staffId?: string;
  /** The selected staff member's POS passcode (till clocking only). */
  pin?: string;
  branchId?: string;
  notes?: string;
  /** Super-admin only: clocking at a branch other than the assigned one. */
  overrideReason?: string;
}

export interface AttendanceHistoryParams {
  from?: string;
  to?: string;
  branchId?: string;
  staffId?: string;
  status?: AttendanceStatus;
  page?: number;
  limit?: number;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const attendanceApi = {
  clockIn: (data: ClockData = {}) =>
    api.post<{ record: AttendanceRecord }>('/api/attendance/clock-in', data).then((res) => res.data.record),

  clockOut: (data: ClockData = {}) =>
    api.post<{ record: AttendanceRecord }>('/api/attendance/clock-out', data).then((res) => res.data.record),

  getMine: () =>
    api
      .get<{
        isBranchLogin: boolean;
        open: AttendanceRecord | null;
        today: AttendanceRecord[];
        /** Today's leave/off state for the My clock card (null = available). */
        leaveStatus?: LeaveDayStatus | null;
        clock: StaffClockStatus;
      }>('/api/attendance/me')
      .then((res) => res.data),

  getToday: (params: { date?: string; branchId?: string; staffId?: string } = {}) =>
    api.get<AttendanceToday>(`/api/attendance/today${query(params)}`).then((res) => res.data),

  getHistory: (params: AttendanceHistoryParams = {}) =>
    api
      .get<{ records: AttendanceRecord[]; pagination: PaginationMeta; scope: string }>(
        `/api/attendance${query({ ...params })}`
      )
      .then((res) => res.data),

  correct: (
    id: string,
    data: { clockInAt?: string; clockOutAt?: string | null; reason: string; notes?: string }
  ) =>
    api
      .put<{ record: AttendanceRecord }>(`/api/attendance/${id}/correct`, data)
      .then((res) => res.data.record),

  createManual: (data: {
    staffId: string;
    branchId?: string;
    clockInAt: string;
    clockOutAt?: string;
    reason: string;
    notes?: string;
  }) =>
    api.post<{ record: AttendanceRecord }>('/api/attendance/manual', data).then((res) => res.data.record),
};
