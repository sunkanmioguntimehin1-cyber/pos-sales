import { useQuery } from '@tanstack/react-query';
import { requestsApi, type RequestsListParams } from '@/lib/api/requests';

export type { UnifiedRequest, RequestKind, RequestStatus, RequestsListParams } from '@/lib/api/requests';
export { REQUEST_KIND_LABELS, REQUEST_STATUS_LABELS } from '@/lib/api/requests';

const REQUESTS_KEY = ['requests'] as const;

/**
 * The unified Requests list: every request and approval in the app,
 * per branch, pending first. Re-polls while open so a decision made
 * elsewhere (or a new request arriving) shows up without a refresh.
 */
export function useRequests(params?: RequestsListParams & { refetchInterval?: number | false }) {
  const { refetchInterval = 30000, ...query } = params || {};
  return useQuery({
    queryKey: [...REQUESTS_KEY, query],
    queryFn: () => requestsApi.getAll(query),
    staleTime: 15 * 1000,
    refetchInterval,
  });
}
