import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { branchesApi, Branch, CreateBranchData } from '@/lib/api';
import { snapshotLists, patchLists, restoreLists } from './optimistic';
import { useActiveBranchStore } from '@/store/activeBranchStore';

export type { Branch, CreateBranchData, BranchDashboard } from '@/lib/api/branches';

const BRANCHES = ['branches'] as const;

export function useBranches() {
  return useQuery({
    queryKey: ['branches'],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60 * 1000,
  });
}

/**
 * The location the POS is currently set to.
 *
 * Falls back to the head office when nothing is stored, when the branch list
 * is still loading, or when the stored choice refers to a branch that has been
 * deleted. The fallback is written back to the store so the choice converges
 * instead of being recomputed on every render.
 */
export function useActiveBranch() {
  const { data: branches = [], isLoading } = useBranches();
  const activeBranchId = useActiveBranchStore((s) => s.activeBranchId);
  const setActiveBranchId = useActiveBranchStore((s) => s.setActiveBranchId);

  const activeBranch = (() => {
    if (branches.length === 0) return null;
    return (
      branches.find((branch) => branch.id === activeBranchId) ??
      branches.find((branch) => branch.type === 'head_office') ??
      branches.find((branch) => branch.isDefault) ??
      branches[0]
    );
  })();

  useEffect(() => {
    if (!isLoading && activeBranch && activeBranch.id !== activeBranchId) {
      setActiveBranchId(activeBranch.id);
    }
  }, [isLoading, activeBranch, activeBranchId, setActiveBranchId]);

  return { activeBranch, branches, isLoading, setActiveBranchId };
}

export function useBranch(branchId: string) {
  return useQuery({
    // Singular key: the list lives under ['branches'], and sharing a prefix
    // would make list mutations overwrite this single-object cache.
    queryKey: ['branch', branchId],
    queryFn: () => branchesApi.getById(branchId),
    enabled: !!branchId,
  });
}

export function useCreateBranch() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateBranchData) => branchesApi.create(data),
    onMutate: async (newBranch) => {
      const previous = await snapshotLists<Branch>(queryClient, BRANCHES);

      // Never spread the raw login input into the cache: it carries the
      // password. The optimistic branch shows the login email/status only,
      // in the same shape the API returns.
      const { login, ...branchFields } = newBranch;
      patchLists<Branch>(queryClient, BRANCHES, (old) => [
        ...old,
        {
          ...branchFields,
          login: login
            ? {
                staffId: '',
                email: login.email,
                status: login.enabled === false ? 'inactive' : 'active',
                enabled: login.enabled !== false,
              }
            : null,
          id: `temp-${Date.now()}`,
          isDefault: false,
          type: 'branch',
          status: newBranch.status || 'active',
          createdAt: new Date().toISOString(),
        } as Branch,
      ]);

      return { previous };
    },
    onSuccess: () => {
      toast.success('Branch added successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Branch>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: BRANCHES });
    },
  });
}

export function useUpdateBranch() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ branchId, data }: { branchId: string; data: Partial<CreateBranchData> }) =>
      branchesApi.update(branchId, data),
    onMutate: async ({ branchId, data }) => {
      const previous = await snapshotLists<Branch>(queryClient, BRANCHES);

      // Same rule as create: the login password must not land in the cache.
      const { login, ...branchFields } = data;
      patchLists<Branch>(queryClient, BRANCHES, (old) =>
        old.map((branch) =>
          branch.id === branchId
            ? {
                ...branch,
                ...branchFields,
                login: login
                  ? {
                      staffId: branch.login?.staffId ?? '',
                      email: login.email,
                      status:
                        login.enabled === undefined
                          ? branch.login?.status ?? 'active'
                          : login.enabled
                            ? 'active'
                            : 'inactive',
                      enabled: login.enabled ?? branch.login?.enabled ?? true,
                    }
                  : branch.login,
              }
            : branch
        )
      );

      return { previous };
    },
    onSuccess: () => {
      toast.success('Branch updated successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Branch>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: BRANCHES });
    },
  });
}

export function useDeleteBranch() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (branchId: string) => branchesApi.delete(branchId),
    onMutate: async (branchId) => {
      const previous = await snapshotLists<Branch>(queryClient, BRANCHES);

      patchLists<Branch>(queryClient, BRANCHES, (old) =>
        old.filter((branch) => branch.id !== branchId)
      );

      return { previous };
    },
    onSuccess: () => {
      toast.success('Branch deleted successfully');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Branch>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: BRANCHES });
    },
  });
}


export function useBranchDashboard(branchId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['branch-dashboard', branchId],
    queryFn: () => branchesApi.getDashboard(branchId as string),
    enabled: enabled && !!branchId,
  });
}
