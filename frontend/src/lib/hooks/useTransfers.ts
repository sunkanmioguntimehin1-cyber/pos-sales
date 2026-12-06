import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  transfersApi, transferRequestsApi, CreateTransferData, CreateTransferRequestData,
  TransferStatus, TransferRequestStatus,
} from '@/lib/api/transfers';
import { toBranchQueryId } from '@/lib/utils/branchQuery';
import { MOVEMENTS_KEY } from './useStockMovements';

export type {
  StockTransfer, TransferItem, CreateTransferData, TransferStatus,
  TransferRequest, TransferRequestStatus, CreateTransferRequestData,
} from '@/lib/api/transfers';
export {
  getTransferFromName, getTransferToName, getTransferStaffName, getTransferCounterparty,
  getTransferRef,
} from '@/lib/api/transfers';

const TRANSFERS = ['transfers'] as const;

export function useTransfers(filters?: {
  branchId?: string;
  status?: TransferStatus;
  startDate?: string;
  endDate?: string;
}) {
  /**
   * A UI sentinel like "all" must not reach the API — the backend would try to
   * cast it to an ObjectId and reject the request. Sanitised before it reaches
   * the query, and the same object feeds the cache key so the two cannot drift.
   * No memo needed: TanStack hashes the key, so a fresh object is harmless.
   */
  const params = { ...filters, branchId: toBranchQueryId(filters?.branchId) };

  return useQuery({
    queryKey: ['transfers', params],
    queryFn: () => transfersApi.getAll(params),
    staleTime: 30 * 1000,
  });
}

export function useCreateTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateTransferData) => transfersApi.create(data),
    onSuccess: (transfer) => {
      // An idempotent replay can hand back a transfer that is still
      // 'pending' (its first attempt crashed mid-move) or 'failed' (its
      // rollback failed). Only a completed transfer moved stock, so only
      // that earns a success toast — the modal explains the other states
      // inline and stays open.
      if (transfer.status !== 'completed') return;
      const from = (transfer.fromBranchId as { name?: string })?.name ?? 'the source';
      const to = (transfer.toBranchId as { name?: string })?.name ?? 'the destination';
      const units = transfer.items.reduce((sum, item) => sum + item.quantity, 0);
      toast.success(`Moved ${units} unit${units === 1 ? '' : 's'} from ${from} to ${to}`);
    },
    // No optimistic insert: a transfer is all-or-nothing server-side, and
    // showing a row that a validation error will later retract reads as a
    // phantom movement.
    onSettled: () => {
      // Stock moved between locations, so every product's per-location figures,
      // the company-wide totals, and the movement log are all stale now.
      queryClient.invalidateQueries({ queryKey: TRANSFERS });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: MOVEMENTS_KEY });
    },
  });
}


const TRANSFER_REQUESTS = ['transfer-requests'] as const;

/**
 * Transfer requests visible to the caller. The server scopes the list:
 * a branch login / cashier sees requests involving its branch, a
 * manager/admin sees all of them.
 */
export function useTransferRequests(filters?: { status?: TransferRequestStatus }) {
  return useQuery({
    queryKey: ['transfer-requests', filters],
    queryFn: () => transferRequestsApi.getAll(filters),
    staleTime: 15 * 1000,
  });
}

export function useCreateTransferRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTransferRequestData) => transferRequestsApi.create(data),
    onSuccess: ({ warning }) => {
      if (warning) {
        toast(warning, { icon: '⚠️', duration: 6000 });
      } else {
        toast.success('Transfer request sent');
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: TRANSFER_REQUESTS });
    },
  });
}

/** Approving moves the stock, so products/transfers/movements all go stale. */
export function useApproveTransferRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => transferRequestsApi.approve(requestId),
    onSuccess: ({ request, alreadyApproved }) => {
      if (!alreadyApproved) {
        toast.success(`Approved — ${request.quantity} × ${request.productName} on its way`);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: TRANSFER_REQUESTS });
      queryClient.invalidateQueries({ queryKey: TRANSFERS });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: MOVEMENTS_KEY });
    },
  });
}

export function useRejectTransferRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, reason }: { requestId: string; reason: string }) =>
      transferRequestsApi.reject(requestId, reason),
    onSuccess: () => toast.success('Transfer request rejected'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: TRANSFER_REQUESTS });
    },
  });
}

export function useCancelTransferRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => transferRequestsApi.cancel(requestId),
    onSuccess: () => toast.success('Transfer request cancelled'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: TRANSFER_REQUESTS });
    },
  });
}
