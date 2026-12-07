import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { rolesApi, Role, CreateRoleData, UpdateRoleData } from '@/lib/api';
import { snapshotLists, patchLists, restoreLists } from './optimistic';

export type {
  Role,
  CreateRoleData,
  UpdateRoleData,
  PermissionKey,
  RoleDeleteRequest,
  RoleDeleteRequestStatus,
} from '@/lib/api/roles';

const ROLES = ['roles'] as const;
const ROLE_DELETE_REQUESTS = ['roles', 'delete-requests'] as const;

export function useRoles() {
  return useQuery({
    queryKey: ROLES,
    queryFn: () => rolesApi.getAll(),
    staleTime: 60 * 1000,
  });
}

export function useCreateRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: CreateRoleData) => rolesApi.create(data),
    onMutate: async (newRole) => {
      const previous = await snapshotLists<Role>(queryClient, ROLES);

      patchLists<Role>(queryClient, ROLES, (old) => [
        ...old,
        {
          ...newRole,
          id: `temp-${Date.now()}`,
          isSystem: false,
          locationBound: newRole.locationBound !== false,
          memberCount: 0,
          createdAt: new Date().toISOString(),
        } as Role,
      ]);

      return { previous };
    },
    onSuccess: () => {
      toast.success('Role created successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Role>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLES });
      // A new role can already be assigned to staff, so the staff role picker
      // must see it too.
      queryClient.invalidateQueries({ queryKey: ['staff'] });
    },
  });
}

export function useUpdateRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ roleId, data }: { roleId: string; data: UpdateRoleData }) =>
      rolesApi.update(roleId, data),
    onMutate: async ({ roleId, data }) => {
      const previous = await snapshotLists<Role>(queryClient, ROLES);

      patchLists<Role>(queryClient, ROLES, (old) =>
        old.map((role) => (role.id === roleId ? { ...role, ...data } : role))
      );

      return { previous };
    },
    onSuccess: () => {
      toast.success('Role updated successfully!');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Role>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLES });
      // The role's badge colour and display name are read off staff responses,
      // so a rename must refresh both lists.
      queryClient.invalidateQueries({ queryKey: ['staff'] });
    },
  });
}

export function useDeleteRole() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (roleId: string) => rolesApi.delete(roleId),
    onMutate: async (roleId) => {
      const previous = await snapshotLists<Role>(queryClient, ROLES);

      patchLists<Role>(queryClient, ROLES, (old) =>
        old.filter((role) => role.id !== roleId)
      );

      return { previous };
    },
    onSuccess: () => {
      toast.success('Role deleted successfully');
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) restoreLists<Role>(queryClient, context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLES });
      queryClient.invalidateQueries({ queryKey: ['staff'] });
      // A direct super-admin delete also closes any pending delete
      // request for the role as approved.
      queryClient.invalidateQueries({ queryKey: ROLE_DELETE_REQUESTS });
    },
  });
}

/**
 * The role delete-request queue. Only fetch it for `roles:manage` holders:
 * a super admin gets every request to review, an admin gets their own and
 * sees the outcome on each.
 */
export function useRoleDeleteRequests(enabled: boolean) {
  return useQuery({
    queryKey: ROLE_DELETE_REQUESTS,
    queryFn: () => rolesApi.getDeleteRequests(),
    enabled,
    staleTime: 30 * 1000,
  });
}

export function useRequestRoleDelete() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ roleId, reason }: { roleId: string; reason: string }) =>
      rolesApi.requestDelete(roleId, reason),
    onSuccess: () => {
      toast.success('Delete requested — a super admin will review it');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLE_DELETE_REQUESTS });
    },
  });
}

export function useApproveRoleDeleteRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ requestId, reviewNote }: { requestId: string; reviewNote?: string }) =>
      rolesApi.approveDeleteRequest(requestId, reviewNote),
    onSuccess: () => {
      toast.success('Request approved — role deleted');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLE_DELETE_REQUESTS });
      queryClient.invalidateQueries({ queryKey: ROLES });
      queryClient.invalidateQueries({ queryKey: ['staff'] });
    },
  });
}

export function useRejectRoleDeleteRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ requestId, reviewNote }: { requestId: string; reviewNote: string }) =>
      rolesApi.rejectDeleteRequest(requestId, reviewNote),
    onSuccess: () => {
      toast.success('Delete request rejected');
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ROLE_DELETE_REQUESTS });
    },
  });
}

