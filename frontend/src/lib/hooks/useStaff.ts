import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { staffApi, authApi, Staff, CreateStaffData, UpdateStaffData } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { snapshotLists, patchLists, restoreLists } from './optimistic';
import { toBranchQueryId } from '@/lib/utils/branchQuery';

export type { Staff } from '@/lib/api/staff';

const STAFF = ['staff'] as const;

export function useStaff(filters?: { role?: string; status?: string; search?: string; branchId?: string; page?: number; limit?: number; enabled?: boolean }) {
  // `enabled` only controls whether the query runs (used by the Branch Details
  // panel, which may lack the permission to fetch a section). It must not leak
  // into the API call.
  const { enabled = true, ...query } = filters || {};
  // The sentinel must not reach the API — the backend would try to cast it to
  // an ObjectId. Note the query key keeps the raw filters so a caller's cached
  // entry is keyed on exactly what it asked for.
  const branchId = toBranchQueryId(query.branchId);

  return useQuery({
    queryKey: ['staff', query],
    queryFn: () => staffApi.getAll({ ...query, branchId }),
    staleTime: 60 * 1000,
    enabled,
  });
}

/** Paged variant: same filters, but data is { items, pagination } for pager UI. */
export function useStaffPaged(filters?: { role?: string; status?: string; search?: string; branchId?: string; page?: number; limit?: number; enabled?: boolean }) {
  const { enabled = true, ...query } = filters || {};
  const branchId = toBranchQueryId(query.branchId);
  return useQuery({
    queryKey: ['staff', 'paged', query],
    queryFn: () => staffApi.getAllPaged({ ...query, branchId }),
    staleTime: 60 * 1000,
    enabled,
    placeholderData: (previous) => previous,
  });
}

export function useStaffById(staffId: string) {
  return useQuery({
    // Singular key: list queries live under ['staff', filters], and sharing a
    // prefix would make list mutations overwrite this single-object cache.
    queryKey: ['staffMember', staffId],
    queryFn: () => staffApi.getById(staffId),
    enabled: !!staffId,
  });
}

export function useCreateStaff() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateStaffData) => staffApi.create(data),
    onMutate: async (newStaff) => {
      const previous = await snapshotLists<Staff>(queryClient, STAFF);

      patchLists<Staff>(queryClient, STAFF, (old) => [
        ...old,
        {
          ...newStaff,
          id: `temp-${Date.now()}`,
          createdAt: new Date().toISOString(),
          status: newStaff.status || 'active',
          // An empty selection means head office, so the placeholder row is
          // honestly "unassigned" until the refetch resolves the real branch.
          branchId: newStaff.branchId || null,
        } as Staff,
      ]);

      return { previous };
    },
    onSuccess: () => {
      toast.success('Staff member added successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Staff>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: STAFF });
      // Branch dashboards list/count staff per branch — a create, move or
      // delete must reflect there immediately, not after cache expiry.
      queryClient.invalidateQueries({ queryKey: ['branch-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
    },
  });
}

export function useUpdateStaff() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ staffId, data }: { staffId: string; data: UpdateStaffData }) =>
      staffApi.update(staffId, data),
    onMutate: async ({ staffId, data }) => {
      const previous = await snapshotLists<Staff>(queryClient, STAFF);

      patchLists<Staff>(queryClient, STAFF, (old) =>
        old.map((staff) =>
          staff.id === staffId ? { ...staff, ...data } : staff
        )
      );

      return { previous };
    },
    onSuccess: (updated) => {
      // Patch every cached list (including paged {items} caches, which the
      // optimistic patch skips) with the server record so the Location
      // column shows the new branch immediately; invalidation then refetches.
      queryClient.setQueriesData({ queryKey: STAFF }, (current: unknown) => {
        if (Array.isArray(current)) {
          return current.map((member) => (member?.id === updated.id ? { ...member, ...updated } : member));
        }
        if (current && typeof current === 'object' && Array.isArray((current as { items?: unknown }).items)) {
          const paged = current as { items: Staff[] };
          return {
            ...paged,
            items: paged.items.map((member) => (member.id === updated.id ? { ...member, ...updated } : member)),
          };
        }
        return current;
      });
      toast.success('Staff member updated successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Staff>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: STAFF });
      // Branch dashboards list/count staff per branch — a create, move or
      // delete must reflect there immediately, not after cache expiry.
      queryClient.invalidateQueries({ queryKey: ['branch-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
    },
  });
}

export function useDeleteStaff() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (staffId: string) => staffApi.delete(staffId),
    onMutate: async (staffId) => {
      const previous = await snapshotLists<Staff>(queryClient, STAFF);

      patchLists<Staff>(queryClient, STAFF, (old) =>
        old.filter((staff) => staff.id !== staffId)
      );

      return { previous };
    },
    onSuccess: () => {
      toast.success('Staff member deleted successfully');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Staff>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: STAFF });
      // Branch dashboards list/count staff per branch — a create, move or
      // delete must reflect there immediately, not after cache expiry.
      queryClient.invalidateQueries({ queryKey: ['branch-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
    },
  });
}

export function useVerifyPin() {
  return useMutation({
    mutationFn: ({ staffId, pin, branchId }: { staffId: string; pin: string; branchId?: string }) =>
      staffApi.verifyPin(staffId, pin, branchId),
  });
}

/**
 * Admin set/reset of a staff member's POS passcode from Staff management.
 * `hadPin` only picks the toast wording ("set" vs "reset"); the backend
 * decides authority (`staff:manage` + role ceiling) and the caller keeps the
 * modal open on error, so there is deliberately no onError toast here — the
 * modal shows the server's message inline.
 */
export function useResetStaffPin() {
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ staffId, pin, confirmPin }: { staffId: string; pin: string; confirmPin?: string; staffName?: string; hadPin?: boolean }) =>
      staffApi.resetPin(staffId, pin, confirmPin),
    onSuccess: async (_data, variables) => {
      const who = variables.staffName ? ` for ${variables.staffName}` : '';
      toast.success(
        variables.hadPin === false
          ? `Passcode set${who}. They can now complete sales at the POS.`
          : `Passcode reset${who}. The old passcode no longer works.`
      );
      // Resetting your own passcode (the super-admin recovery case) flips
      // `hasPin` on the auth user, which drives Settings > Security.
      if (user && variables.staffId === user.id) {
        try {
          const { user: refreshed } = await authApi.getMe();
          setUser(refreshed);
        } catch {
          // The passcode did save; a failed refresh is not worth surfacing.
        }
      }
      queryClient.invalidateQueries({ queryKey: STAFF });
    },
  });
}

export function useSetMyPin() {
  const setUser = useAuthStore((state) => state.setUser);
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: { pin: string; currentPin?: string; confirmPin?: string }) => staffApi.setMyPin(data),
    onSuccess: async () => {
      toast.success('Passcode updated successfully!');
      // The passcode flag lives on the auth user, so refresh it to flip the
      // Settings > Security form between "set" and "change" states.
      try {
        const { user } = await authApi.getMe();
        setUser(user);
      } catch {
        // The passcode did save; a failed refresh is not worth surfacing.
      }
      queryClient.invalidateQueries({ queryKey: STAFF });
    },
  });
}

export function useChangeMyPassword() {
  return useMutation({
    mutationFn: (data: { currentPassword: string; newPassword: string; confirmPassword?: string }) =>
      staffApi.changeMyPassword(data),
    onSuccess: () => {
      toast.success('Password updated successfully!');
    },
  });
}
