import api from './axios';

/**
 * The branch's shared login account (a Staff record with role `branch` tied
 * to this branch). Only sent to `branches:manage` holders — other callers get
 * `login: null` even when a login exists, since a login email is a credential
 * identifier. Never carries a password or hash.
 */
export interface BranchLoginInfo {
  staffId: string;
  email: string | null;
  status: 'active' | 'inactive';
  enabled: boolean;
}

/** Login details sent when creating a branch or adding/resetting its login. */
export interface BranchLoginInput {
  email: string;
  /** Required when creating a login; omit/empty on edit to keep the current one. */
  password?: string;
  /** Must match `password` when a password is sent; the server rejects a mismatch. */
  confirmPassword?: string;
  enabled?: boolean;
}

export interface Branch {
  id: string;
  _id?: string;
  name: string;
  address?: string;
  phone?: string;
  status: 'active' | 'inactive';
  /** Exactly one branch may be the store default; the backend enforces this. */
  isDefault: boolean;
  /**
   * The head office is the central store new stock is booked into. Exactly one
   * exists, it is always the default, and it cannot be deleted — the backend
   * guarantees all three, so this can be trusted rather than inferred.
   */
  type: 'head_office' | 'branch';
  /** Optional display name; a branch does not need a named manager. */
  manager?: string;
  /**
   * The staff member who manages this branch — a label, not a role.
   * `managerName` is the linked staff member's name (null when no one
   * is linked; the client then falls back to the legacy `manager` text).
   */
  managerId?: string | null;
  managerName?: string | null;
  login?: BranchLoginInfo | null;
  createdAt: string;
}

export interface CreateBranchData {
  name: string;
  address?: string;
  phone?: string;
  status?: 'active' | 'inactive';
  manager?: string;
  /** When present, a branch login account is created with the branch. */
  login?: BranchLoginInput;
}

export interface BranchDashboard {
  /**
   * True when a branch-scoped caller (branch/cashier login without
   * `pos:any-branch`) is viewing ANOTHER branch: the server returns a
   * redacted payload — branch facts and stock only, no sales figures,
   * recent orders/transfers, staff list or login email. Those fields are
   * absent (not just empty) in that case, hence optional below. Own-branch
   * and `pos:any-branch` callers always get `readOnly: false` + full data.
   */
  readOnly: boolean;
  redacted: boolean;
  branch: Branch;
  kpis: {
    /** Full payload only — absent in the redacted other-branch view. */
    todayRevenue?: number;
    todayTransactions?: number;
    todayAverageBasket?: number;
    stockUnits: number;
    /** Full payload only. */
    stockValue?: number;
    lowStockCount: number;
    /** Full payload only. */
    staffCount?: number;
    productCount: number;
  };
  /** Products stocked at this branch (name/code/size/quantity, no prices). */
  stockedProducts: Array<{
    productId: string; name: string; code: string; size: string; quantity: number;
  }>;
  /** Full payload only — absent in the redacted other-branch view. */
  recentOrders?: Array<{
    id: string; orderNumber: string; status: string; total: number;
    paymentMethod: string; itemCount: number; createdAt: string;
  }>;
  lowStock: Array<{
    productId: string; name: string; code: string; size: string;
    quantity: number; threshold: number;
  }>;
  /** Full payload only — absent in the redacted other-branch view. */
  recentTransfers?: Array<{
    id: string; direction: 'in' | 'out'; otherBranchName: string; status: string;
    itemCount: number;
    items: Array<{ productName: string; size: string; quantity: number }>;
    createdAt: string;
  }>;
  /** Full payload only — absent in the redacted other-branch view. */
  staff?: Array<{ id: string; name: string; email: string; role: string; status: string }>;
  canViewStaff: boolean;
}

export const branchesApi = {
  getAll: () => {
    return api.get<{ branches: Branch[] }>('/api/branches').then(res => res.data.branches);
  },

  getById: (branchId: string) =>
    api.get<{ branch: Branch }>(`/api/branches/${branchId}`).then(res => res.data.branch),

  getDashboard: (branchId: string) =>
    api
      .get<{ dashboard: BranchDashboard }>(`/api/branches/${branchId}/dashboard`)
      .then(res => res.data.dashboard),

  create: (data: CreateBranchData) =>
    api.post<{ branch: Branch }>('/api/branches', data).then(res => res.data.branch),

  update: (branchId: string, data: Partial<CreateBranchData>) =>
    api.put<{ branch: Branch }>(`/api/branches/${branchId}`, data).then(res => res.data.branch),

  /**
   * Name a staff member the branch manager (super admin only) — or
   * clear it with staffId null. A label, not a role: it changes no
   * permissions. The staff member must be active and work at the branch.
   */
  setManager: (branchId: string, staffId: string | null) =>
    api
      .put<{ branch: Branch }>(`/api/branches/${branchId}/manager`, { staffId })
      .then(res => res.data.branch),

  delete: (branchId: string) =>
    api.delete<{ message: string }>(`/api/branches/${branchId}`).then(res => res.data),
};
