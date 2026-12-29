import { useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { authApi, ForgotPasswordData, LoginData, ResetPasswordData } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';

/**
 * True once Zustand's persisted auth state has been read from localStorage.
 * Rehydration is async (a microtask), so the first client render after a full
 * page load sees `token: null` even for a signed-in user. Auth guards must wait
 * for this before redirecting, or a refresh bounces through `/` and loses the
 * current URL (e.g. `/dashboard?section=pos`).
 */
export function useAuthHydrated() {
  return useSyncExternalStore(
    useAuthStore.persist.onFinishHydration,
    () => useAuthStore.persist.hasHydrated(),
    () => false,
  );
}

export function useLogin() {
  const { setUser, setToken } = useAuthStore();

  return useMutation({
    mutationFn: (data: LoginData) => authApi.login(data),
    onSuccess: (data) => {
      localStorage.setItem('token', data.token);
      setUser(data.user);
      setToken(data.token);
      toast.success(`Welcome back, ${data.user.name}!`);
    },
  });
}

export function useLogout() {
  const { logout } = useAuthStore();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async () => {
      return new Promise<void>((resolve) => {
        resolve();
      });
    },
    onSuccess: () => {
      localStorage.removeItem('token');
      logout();
      // Without this, the previous user's cached products/orders/customers stay
      // in memory and are served to whoever logs in next.
      queryClient.clear();
      toast.success('Logged out successfully');
      window.location.href = '/';
    },
  });
}

export function useForgotPassword() {
  return useMutation({
    mutationFn: (data: ForgotPasswordData) => authApi.forgotPassword(data),
  });
}

export function useVerifyResetToken(token: string | null) {
  return useQuery({
    queryKey: ['auth', 'reset-password', 'verify', token],
    queryFn: () => authApi.verifyResetToken(token as string),
    enabled: Boolean(token),
    retry: false,
    staleTime: 0,
  });
}

export function useResetPassword() {
  return useMutation({
    mutationFn: (data: ResetPasswordData) => authApi.resetPassword(data),
  });
}
