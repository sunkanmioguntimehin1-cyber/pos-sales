import api from './axios';
import { Staff } from './staff';

/**
 * Single source of truth for every capability the app can gate on. Keys are
 * `noun:verb` and mirror the backend catalogue (`backend/src/constants/permissions.js`).
 */
export type PermissionKey =
  | 'pos' | 'pos:discount' | 'pos:any-branch' | 'discounts:manage'
  | 'products:view' | 'products:manage' | 'products:cost'
  | 'stock:view' | 'stock:manage' | 'stock:transfer' | 'transfers:request'
  | 'orders:view' | 'orders:manage'
  | 'customers:view' | 'customers:manage'
  | 'branches:view' | 'branches:manage'
  | 'staff:view' | 'staff:manage'
  | 'roles:manage'
  | 'reports:view'
  | 'accounting:view' | 'accounting:manage' | 'expenses:manage'
  | 'settings:manage'
  | 'support:create' | 'support:view-own' | 'support:manage'
  | 'attendance:view' | 'attendance:manage'
  | 'leave:manage' | 'leave:apply'
  | 'activity:view'
  | 'requests:view';

export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
}

export const ALL_PERMISSIONS: PermissionDefinition[] = [
  { key: 'pos', label: 'Ring up sales (use the POS)' },
  { key: 'pos:discount', label: 'Add tax on top at POS (when selling prices exclude tax)' },
  { key: 'pos:any-branch', label: 'Sell from any branch (not just your assigned branch)' },
  { key: 'discounts:manage', label: 'Approve or reject discount requests' },
  { key: 'products:view', label: 'View products and categories' },
  { key: 'products:manage', label: 'Create, edit and delete products and categories' },
  { key: 'products:cost', label: 'View and edit product cost, overhead and operating costs' },
  { key: 'stock:view', label: 'View inventory, stock levels and transfers' },
  { key: 'stock:manage', label: 'Adjust stock and set per-branch stock targets' },
  { key: 'stock:transfer', label: 'Create stock transfers between locations' },
  { key: 'transfers:request', label: 'Request a stock transfer from another branch' },
  { key: 'orders:view', label: 'View orders' },
  { key: 'orders:manage', label: 'Update order status, cancel and refund orders' },
  { key: 'customers:view', label: 'View customers' },
  { key: 'customers:manage', label: 'Create, edit and delete customers' },
  { key: 'branches:view', label: 'View branches and their locations' },
  { key: 'branches:manage', label: 'Create, edit and delete branches' },
  { key: 'staff:view', label: 'View the staff list and their locations' },
  { key: 'staff:manage', label: 'Create, edit and delete staff and assign their roles' },
  { key: 'roles:manage', label: 'Create and edit roles and their permissions (role deletion is super-admin approved)' },
  { key: 'reports:view', label: 'View reports and dashboard analytics' },
  { key: 'accounting:view', label: 'View accounting, profit & loss, tax and journal' },
  { key: 'accounting:manage', label: 'Manage the chart of accounts, backfill and reverse journal entries' },
  { key: 'expenses:manage', label: 'Record, edit and delete expenses' },
  { key: 'settings:manage', label: 'Edit store settings' },
  { key: 'support:create', label: 'Raise support tickets and product requests' },
  { key: 'support:view-own', label: 'View support tickets for your branch' },
  { key: 'support:manage', label: 'Manage support tickets for all branches (status, assignee)' },
  { key: 'attendance:view', label: 'View attendance (own records; branch login: its branch)' },
  { key: 'attendance:manage', label: 'View all attendance and correct clock times' },
  { key: 'leave:manage', label: 'Set leave allowances and off-day patterns; approve or reject leave' },
  { key: 'leave:apply', label: 'Apply for own leave and mark own off days' },
  { key: 'activity:view', label: 'View the staff activity log (super admin only)' },
];

export const ALL_PERMISSION_KEYS = ALL_PERMISSIONS.map((permission) => permission.key);

/** Grouped by noun, so the Roles screen renders a tidy permission matrix. */
export const PERMISSION_GROUPS: { label: string; permissions: PermissionKey[] }[] = [
  { label: 'Sales', permissions: ['pos', 'pos:discount', 'pos:any-branch'] },
  { label: 'Discounts', permissions: ['discounts:manage'] },
  { label: 'Products', permissions: ['products:view', 'products:manage', 'products:cost'] },
  { label: 'Stock & Inventory', permissions: ['stock:view', 'stock:manage', 'stock:transfer', 'transfers:request'] },
  { label: 'Orders', permissions: ['orders:view', 'orders:manage'] },
  { label: 'Customers', permissions: ['customers:view', 'customers:manage'] },
  { label: 'Branches', permissions: ['branches:view', 'branches:manage'] },
  { label: 'Staff', permissions: ['staff:view', 'staff:manage'] },
  { label: 'Roles', permissions: ['roles:manage'] },
  { label: 'Reports', permissions: ['reports:view'] },
  { label: 'Accounting', permissions: ['accounting:view', 'accounting:manage', 'expenses:manage'] },
  { label: 'Settings', permissions: ['settings:manage'] },
  { label: 'Leave & Off Days', permissions: ['leave:manage', 'leave:apply'] },
  { label: 'Support', permissions: ['support:create', 'support:view-own', 'support:manage'] },
  { label: 'Attendance & Activity', permissions: ['attendance:view', 'attendance:manage', 'activity:view'] },
];

const LABELS = new Map(ALL_PERMISSIONS.map((permission) => [permission.key, permission.label]));

export function permissionLabel(key: PermissionKey): string {
  return LABELS.get(key) ?? key;
}

export interface Role {
  id: string;
  key: string;
  name: string;
  description?: string;
  permissions: PermissionKey[];
  /** `false` means "works at any branch" and is the POS picker's location exemption. */
  locationBound: boolean;
  /** Built-in roles cannot be deleted or re-permissioned; they seed every install. */
  isSystem: boolean;
  color: string;
  /** Number of staff currently holding this role, from the list endpoint. */
  memberCount: number;
  createdAt: string;
  /** Last edit (any save) — the Roles screen shows it beside new-permission warnings. */
  updatedAt?: string;
}

/** A role carry-over on a staff member (badge colour + display name) attached at read time. */
export interface RoleSummary {
  roleName?: string;
  roleColor?: string;
}

export type CreateRoleData = {
  key: string;
  name: string;
  description?: string;
  permissions: PermissionKey[];
  locationBound?: boolean;
  color?: string;
};

export type UpdateRoleData = Partial<CreateRoleData>;

/**
 * An admin asking a super admin to delete a role. Only a super admin
 * deletes a role: an admin with `roles:manage` submits one of these with a
 * reason, and the super admin approves (role deleted) or rejects it with a
 * note the requester sees. A role still assigned to staff can be
 * requested; approval is what the in-use guard blocks.
 */
export type RoleDeleteRequestStatus = 'pending' | 'approved' | 'rejected';

export interface RoleDeleteRequest {
  id: string;
  roleId: string;
  roleKey: string;
  roleName: string;
  requestedBy: string;
  requestedByName?: string;
  reason: string;
  status: RoleDeleteRequestStatus;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewNote?: string;
  reviewedAt?: string;
  /** Staff currently holding the role; approval is blocked while > 0. */
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export const rolesApi = {
  getAll: () =>
    api.get<{ roles: Role[] }>('/api/roles').then(res => res.data.roles),

  getById: (roleId: string) =>
    api.get<{ role: Role }>(`/api/roles/${roleId}`).then(res => res.data.role),

  create: (data: CreateRoleData) =>
    api.post<{ role: Role }>('/api/roles', data).then(res => res.data.role),

  update: (roleId: string, data: UpdateRoleData) =>
    api.put<{ role: Role }>(`/api/roles/${roleId}`, data).then(res => res.data.role),

  /** Super-admin only on the server; an admin gets a 403 and must request. */
  delete: (roleId: string) =>
    api.delete<{ message: string }>(`/api/roles/${roleId}`).then(res => res.data),

  /**
   * The delete-request queue: a super admin sees every request, an admin
   * only their own (which is how they see the outcome).
   */
  getDeleteRequests: () =>
    api
      .get<{ requests: RoleDeleteRequest[]; pendingCount: number }>('/api/roles/delete-requests')
      .then(res => res.data),

  requestDelete: (roleId: string, reason: string) =>
    api
      .post<{ request: RoleDeleteRequest }>(`/api/roles/${roleId}/delete-requests`, { reason })
      .then(res => res.data.request),

  approveDeleteRequest: (requestId: string, reviewNote?: string) =>
    api
      .post<{ request: RoleDeleteRequest; message: string }>(
        `/api/roles/delete-requests/${requestId}/approve`,
        { reviewNote }
      )
      .then(res => res.data),

  rejectDeleteRequest: (requestId: string, reviewNote: string) =>
    api
      .post<{ request: RoleDeleteRequest }>(`/api/roles/delete-requests/${requestId}/reject`, {
        reviewNote,
      })
      .then(res => res.data.request),
};

export function roleLabel(staff: Pick<Staff, 'role' | 'roleName'>): string {
  // A branch login is a shared location account, not a person.
  if (staff.role === 'branch') return 'Branch Login';
  return staff.roleName ?? staff.role;
}