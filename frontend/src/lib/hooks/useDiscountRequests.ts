import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  discountRequestsApi,
  type DiscountRequestStatus,
} from '@/lib/api/discountRequests';

export type { DiscountRequest, DiscountRequestStatus } from '@/lib/api/discountRequests';
export { DISCOUNT_REQUEST_STATUS_LABELS } from '@/lib/api/discountRequests';

const DISCOUNT_REQUESTS_KEY = ['discount-requests'] as const;

/** One request, polled while it is pending (see useDiscountRequest). */
export function useDiscountRequest(requestId: string | null, { pollWhilePending = false } = {}) {
  return useQuery({
    queryKey: ['discount-request', requestId],
    queryFn: () => discountRequestsApi.getById(requestId as string),
    enabled: !!requestId,
    // While the till waits on an approval, check every 5 seconds so the
    // discount lands on the sale the moment an admin approves it. The
    // query stops polling once the request leaves pending (the key below
    // only refetches while pending).
    refetchInterval: (query) =>
      pollWhilePending && query.state.data?.status === 'pending' ? 5000 : false,
  });
}

export function useDiscountRequests(params?: {
  status?: DiscountRequestStatus;
  branchId?: string;
  enabled?: boolean;
  /** Re-poll while the approvals panel is open, so new requests appear. */
  refetchInterval?: number | false;
}) {
  const { enabled = true, refetchInterval = false, ...query } = params || {};
  return useQuery({
    queryKey: [...DISCOUNT_REQUESTS_KEY, query],
    queryFn: () => discountRequestsApi.getAll(query),
    enabled,
    staleTime: 15 * 1000,
    refetchInterval,
  });
}

export function useCreateDiscountRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      requestedRate: number;
      reason?: string;
      staffId: string;
      branchId?: string;
      saleTotal?: number;
      itemCount?: number;
    }) => discountRequestsApi.create(data),
    onSuccess: (request) => {
      toast.success(`Discount request sent — ${request.requestedRate}% waiting for approval`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: DISCOUNT_REQUESTS_KEY });
    },
  });
}

export function useApproveDiscountRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note?: string }) =>
      discountRequestsApi.approve(requestId, note),
    onSuccess: (request) => {
      toast.success(`Discount approved — ${request.requestedRate}% for this sale`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: DISCOUNT_REQUESTS_KEY });
      queryClient.invalidateQueries({ queryKey: ['discount-request'] });
    },
  });
}

export function useRejectDiscountRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note: string }) =>
      discountRequestsApi.reject(requestId, note),
    onSuccess: () => toast.success('Discount request rejected'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: DISCOUNT_REQUESTS_KEY });
      queryClient.invalidateQueries({ queryKey: ['discount-request'] });
    },
  });
}

export function useCancelDiscountRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => discountRequestsApi.cancel(requestId),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: DISCOUNT_REQUESTS_KEY });
      queryClient.invalidateQueries({ queryKey: ['discount-request'] });
    },
  });
}
