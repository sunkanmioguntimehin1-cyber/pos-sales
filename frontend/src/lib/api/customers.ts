import api from './axios';
import { appendPagination, toPagedResult, type PaginationMeta, type PaginationParams, type PagedResult } from './pagination';

export interface Customer {
  id: string;
  name: string;
  email: string;
  phone?: string;
  address?: string;
  tier: 'bronze' | 'silver' | 'gold' | 'platinum';
  totalSpent: number;
  visitCount: number;
  lastVisit?: string;
  weddingAnniversary?: string;
  proposalAnniversary?: string;
  /** Branch(es) this customer has bought from, derived from their orders. */
  branches?: string[];
  /**
   * Home branch — where the customer was created / first served. Null for
   * legacy unassigned customers (admin/manager visible only). A branch
   * login only ever receives its own branch's customers; the server scopes
   * the list, detail and writes.
   */
  branchId?: string | null;
  branchName?: string | null;
  notes?: string;
  createdAt: string;
}

export interface CreateCustomerData {
  name: string;
  /**
   * Home branch for the new customer. Branch-scoped callers always create
   * into their own branch (server-forced); a manager covering another
   * till may name that till's branch.
   */
  branchId?: string;
  email: string;
  phone?: string;
  address?: string;
  weddingAnniversary?: string;
  proposalAnniversary?: string;
  notes?: string;
}

export type CustomerListParams = {
  tier?: string;
  search?: string;
  /** Branch filter (admin/manager); 'unassigned' = legacy no-branch customers. */
  branchId?: string;
} & PaginationParams;

/**
 * One customer's spend split by seller, from
 * GET /api/customers/analytics/spend-by-staff. Aggregated server-side over
 * every matching order, so the per-staff figures sum to `totalSpent` in
 * scope (not just to the 1,000 orders the browser fetches). `staffId`
 * null with name "Unknown" is a legacy order with no seller recorded.
 */
export interface CustomerSpendByStaffRow {
  customerId: string;
  customerName: string;
  /** Spend in scope (pending + completed orders), the figure the split sums to. */
  totalSpent: number;
  sales: number;
  byStaff: { staffId: string | null; staffName: string; sales: number; revenue: number }[];
}

export type CustomerSpendByStaffParams = {
  /** Branch filter; 'all' = every branch the caller may see. */
  branchId?: string;
  /** Staff filter; 'all' = every seller, 'me' = the signed-in staff member. */
  staffId?: string;
};

function customersQuery(params?: CustomerListParams): string {
  const searchParams = new URLSearchParams();
  if (params?.tier) searchParams.set('tier', params.tier);
  if (params?.branchId) searchParams.set('branchId', params.branchId);
  if (params?.search) searchParams.set('search', params.search);
  appendPagination(searchParams, params);
  const query = searchParams.toString();
  return `/api/customers${query ? `?${query}` : ''}`;
}

export const customersApi = {
  getAll: (params?: CustomerListParams) =>
    api.get<{ customers: Customer[]; pagination?: PaginationMeta }>(customersQuery(params)).then(res => res.data.customers),

  /** Same list, with the pagination metadata the pager UI needs. */
  getAllPaged: (params?: CustomerListParams): Promise<PagedResult<Customer>> =>
    api.get<{ customers: Customer[]; pagination?: PaginationMeta }>(customersQuery(params))
      .then(res => toPagedResult(res.data.customers, res.data.pagination, params)),
  
  getById: (customerId: string) => 
    api.get<{ customer: Customer }>(`/api/customers/${customerId}`).then(res => res.data.customer),

  /**
   * Customer Analytics staff split: each customer's spend broken down by
   * seller, under the same branch/staff scoping as Reports. The Reports
   * screen wires this to its branch/staff filters; the scope the server
   * actually applied comes back in `scope`.
   */
  getSpendByStaff: (params?: CustomerSpendByStaffParams) => {
    const searchParams = new URLSearchParams();
    if (params?.branchId) searchParams.set('branchId', params.branchId);
    if (params?.staffId) searchParams.set('staffId', params.staffId);
    const query = searchParams.toString();
    return api
      .get<{ rows: CustomerSpendByStaffRow[]; scope: { branchId: string | null; staffId: string | null } }>(
        `/api/customers/analytics/spend-by-staff${query ? `?${query}` : ''}`,
      )
      .then((res) => res.data);
  },
  
  create: (data: CreateCustomerData) => 
    api.post<{ customer: Customer }>('/api/customers', data).then(res => res.data.customer),
  
  update: (customerId: string, data: Partial<CreateCustomerData>) => 
    api.put<{ customer: Customer }>(`/api/customers/${customerId}`, data).then(res => res.data.customer),
  
  delete: (customerId: string) => 
    api.delete<{ message: string }>(`/api/customers/${customerId}`).then(res => res.data),
};
