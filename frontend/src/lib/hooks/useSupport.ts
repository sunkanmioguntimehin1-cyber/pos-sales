import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  supportApi,
  type CreateSupportTicketData,
  type SupportListParams,
  type UpdateSupportTicketData,
} from '@/lib/api/support';

export type {
  SupportTicket,
  SupportComment,
  SupportType,
  SupportStatus,
  SupportPriority,
  CreateSupportTicketData,
  UpdateSupportTicketData,
  SupportCounts,
  SupportAssignee,
} from '@/lib/api/support';
export {
  SUPPORT_TYPE_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_PRIORITY_LABELS,
  getTicketBranchName,
  getTicketReporterName,
  getTicketCreatorName,
  getTicketAssigneeName,
  getTicketRef,
} from '@/lib/api/support';

const SUPPORT = ['support'] as const;

export function useSupportTickets(filters?: SupportListParams, enabled = true) {
  return useQuery({
    queryKey: ['support', 'list', filters ?? {}],
    queryFn: () => supportApi.getAll(filters),
    enabled,
    staleTime: 15 * 1000,
  });
}

export function useSupportTicket(ticketId: string | null) {
  return useQuery({
    queryKey: ['support', 'ticket', ticketId],
    queryFn: () => supportApi.getById(ticketId as string),
    enabled: !!ticketId,
    staleTime: 10 * 1000,
  });
}

/**
 * Scoped open/in-progress count for the sidebar badge. Only fetched for
 * users who can see support at all; the server scopes it (admin = all
 * branches, staff/branch = own branch), and the sidebar only badges
 * admins. Refetched on an interval so a new ticket shows up without a
 * reload — no email/push dependency.
 */
export function useSupportCounts(enabled = true) {
  return useQuery({
    queryKey: ['support', 'counts'],
    queryFn: () => supportApi.getCounts(),
    enabled,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
  });
}

export function useSupportAssignees(enabled = true) {
  return useQuery({
    queryKey: ['support', 'assignees'],
    queryFn: () => supportApi.getAssignees(),
    enabled,
    staleTime: 60 * 1000,
  });
}

function useInvalidateSupport() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: SUPPORT });
}

export function useCreateSupportTicket() {
  const invalidate = useInvalidateSupport();
  return useMutation({
    mutationFn: (data: CreateSupportTicketData) => supportApi.create(data),
    onSuccess: (ticket) => {
      toast.success(
        ticket.type === 'product_request'
          ? 'Product request sent to admin'
          : 'Support ticket sent to admin'
      );
    },
    onSettled: invalidate,
  });
}

export function useAddSupportComment() {
  const invalidate = useInvalidateSupport();
  return useMutation({
    mutationFn: ({ ticketId, body, reportedByStaffId }: {
      ticketId: string;
      body: string;
      reportedByStaffId?: string;
    }) => supportApi.addComment(ticketId, { body, reportedByStaffId }),
    onSettled: invalidate,
  });
}

export function useUpdateSupportTicket() {
  const invalidate = useInvalidateSupport();
  return useMutation({
    mutationFn: ({ ticketId, data }: { ticketId: string; data: UpdateSupportTicketData }) =>
      supportApi.update(ticketId, data),
    onSuccess: () => toast.success('Support ticket updated'),
    onSettled: invalidate,
  });
}
