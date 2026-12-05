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
  notes?: string;
  createdAt: string;
}

export interface CreateCustomerData {
  name: string;
  email: string;
  phone?: string;
  address?: string;
  weddingAnniversary?: string;
  proposalAnniversary?: string;
  notes?: string;
}

export type CustomerListParams = { tier?: string; search?: string } & PaginationParams;

function customersQuery(params?: CustomerListParams): string {
  const searchParams = new URLSearchParams();
  if (params?.tier) searchParams.set('tier', params.tier);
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
  
  create: (data: CreateCustomerData) => 
    api.post<{ customer: Customer }>('/api/customers', data).then(res => res.data.customer),
  
  update: (customerId: string, data: Partial<CreateCustomerData>) => 
    api.put<{ customer: Customer }>(`/api/customers/${customerId}`, data).then(res => res.data.customer),
  
  delete: (customerId: string) => 
    api.delete<{ message: string }>(`/api/customers/${customerId}`).then(res => res.data),
};
