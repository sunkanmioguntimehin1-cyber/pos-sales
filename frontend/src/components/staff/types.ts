import type { StaffClockStatus, LeaveDayStatus } from '@/lib/api/staff';

export type { StaffClockStatus, LeaveDayStatus };

export interface Staff {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  /** The role key — a string naming a role in /api/roles, e.g. 'floor-supervisor'. */
  role: string;
  /** Display name + badge colour for the role, attached at read time by the backend. */
  roleName?: string;
  roleColor?: string;
  status: 'active' | 'inactive';
  branchId: string | null;
  branchName?: string;
  branchType?: 'head_office' | 'branch';
  /** Whether a POS passcode has been set (the hash itself is never sent). */
  hasPin?: boolean;
  /** Current clock state; present on list/member reads. */
  clock?: StaffClockStatus;
  /**
   * Today's leave/off state: approved leave or an off day. The POS
   * picker treats it as not selectable, and the server sale gate blocks
   * it too.
   */
  leaveStatus?: LeaveDayStatus | null;
  createdAt?: string;
}

export interface StaffFormData {
  name: string;
  email?: string;
  role: string;
  phone?: string;
  password?: string;
  /** Must match `password` when a password is set; never sent on its own. */
  confirmPassword?: string;
  pin?: string;
  /** Must match `pin` when a PIN is set; never sent on its own. */
  confirmPin?: string;
  status: 'active' | 'inactive';
  /** Empty means the head office — the location new stock is received at. */
  branchId?: string;
}

export const emptyStaffFormData: StaffFormData = {
  name: '',
  email: '',
  role: 'cashier',
  phone: '',
  password: '',
  confirmPassword: '',
  pin: '',
  confirmPin: '',
  status: 'active',
  branchId: '',
};
