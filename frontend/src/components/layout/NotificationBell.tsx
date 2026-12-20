'use client';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { IconBell } from '@/components/ui/Icons';
import { notificationsApi, type NotificationPreferences, type SalesMode } from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { canOpenSettings } from '@/lib/auth/can';

/**
 * Notifications bell for the Topbar. No email/SMS here — in-app only.
 *
 * - Badge: GET /api/notifications/unread-count, refreshed every minute.
 * - Panel: GET /api/notifications (newest first) when opened.
 * - Clicking a notification marks just that one read; "Mark all read"
 *   clears the badge. Empty state: "No notifications yet".
 * - Settings is admin-only (same rule as Settings itself — super admin,
 *   administrator, or a settings:manage holder). Everyone else gets the
 *   list only, with a note that notification settings are admin-only.
 */
export function NotificationBell() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'list' | 'settings'>('list');
  const panelRef = useRef<HTMLDivElement>(null);
  const user = useAuthStore((s) => s.user);
  // Notification settings are admin-only, by the same rule as
  // Settings itself (super admin, administrator, or a
  // settings:manage holder — see canOpenSettings). A manager who
  // decides leave still gets leave notifications about their branch,
  // but they do not decide how notifications are sent, so they get
  // the bell list only, with a note saying so. The server re-checks
  // on every preferences call; this only hides the entry.
  const isAdmin = canOpenSettings(user);

  const countQuery = useQuery({
    queryKey: ['notifications-unread-count'],
    queryFn: () => notificationsApi.getUnreadCount(),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const listQuery = useQuery({
    queryKey: ['notifications'],
    queryFn: () => notificationsApi.list({ limit: 50 }),
    enabled: open,
  });
  const preferencesQuery = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: () => notificationsApi.getPreferences(),
    enabled: open && view === 'settings',
  });

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open ]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  const markRead = useMutation({
    mutationFn: (id: string) => notificationsApi.markRead(id),
    onSuccess: refresh,
  });
  const markAllRead = useMutation({
    mutationFn: () => notificationsApi.markAllRead(),
    onSuccess: refresh,
  });

  const unreadCount = countQuery.data ?? 0;
  const notifications = listQuery.data?.notifications ?? [];

  return (
    <div className="relative" ref={panelRef}>
      <button
        className="icon-btn relative"
        title="Notifications"
        aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <IconBell size={16} />
        {unreadCount > 0 && (
          <span
            className="absolute right-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9px] font-bold text-white"
            style={{ backgroundColor: 'var(--danger)', border: '2px solid var(--topbar-bg)' }}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="animate-scale-in scroll-area absolute right-0 top-[calc(100%+8px)] z-50 max-h-[calc(100dvh-5rem)] w-80 overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border"
          style={{
            backgroundColor: 'var(--card)',
            borderColor: 'var(--border)',
            boxShadow: 'var(--shadow-lg)',
          }}
          role="region"
          aria-label="Notifications"
        >
          <div
            className="flex items-center justify-between border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border)' }}
          >
            <span className="text-[13px] font-bold">
              {view === 'settings' ? 'Notification settings' : 'Notifications'}
            </span>
            <div className="flex items-center gap-3">
              {view === 'list' && (
                <button
                  type="button"
                  className="text-[12px] font-semibold text-[var(--primary)] disabled:opacity-40"
                  disabled={unreadCount === 0 || markAllRead.isPending}
                  onClick={() => markAllRead.mutate()}
                >
                  {markAllRead.isPending ? 'Marking…' : 'Mark all read'}
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  className="text-[12px] font-semibold text-[var(--primary)]"
                  onClick={() => setView(view === 'settings' ? 'list' : 'settings')}
                >
                  {view === 'settings' ? 'Back to list' : 'Settings'}
                </button>
              )}
            </div>
          </div>

          {view === 'settings' && isAdmin && (
            <NotificationSettings
              preferences={preferencesQuery.data ?? null}
              isLoading={preferencesQuery.isLoading}
              onSaved={() => {
                queryClient.invalidateQueries({ queryKey: ['notification-preferences'] });
                refresh();
              }}
            />
          )}
          {view === 'list' && (<>
          

          {listQuery.isLoading && (
            <p className="px-4 py-4 text-[12.5px] text-muted">Loading notifications…</p>
          )}
          {!listQuery.isLoading && notifications.length === 0 && (
            <p className="px-4 py-6 text-center text-[12.5px] text-muted">No notifications yet</p>
          )}
          {notifications.map((notification) => (
            <button
              key={notification.id}
              type="button"
              onClick={() => {
                if (!notification.read) markRead.mutate(notification.id);
                setOpen(false);
                // Notifications carry an in-app link (e.g.
                // /dashboard?section=leave&requestId=…) — follow it so
                // the bell opens the thing it is about, not just marks
                // read. Full navigation, not router.push: the dashboard
                // reads ?section= (and ?requestId=) in a mount-only
                // initialiser and the Shell takes its tab only on
                // mount, so a client-side push while already on the
                // dashboard would open nothing. Links are server-set
                // to in-app paths only.
                if (notification.link?.startsWith('/dashboard?section=')) {
                  window.location.assign(notification.link);
                }
              }}
              className="flex w-full flex-col gap-0.5 border-b px-4 py-3 text-left last:border-b-0"
              style={{
                borderColor: 'var(--border)',
                backgroundColor: notification.read ? 'transparent' : 'var(--primary-soft)',
              }}
            >
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text)]">
                {!notification.read && (
                  <span
                    className="h-2 w-2 flex-shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--primary)' }}
                    aria-label="Unread"
                  />
                )}
                {notification.title}
              </span>
              {notification.body && (
                <span className="text-[12px] leading-snug text-muted">{notification.body}</span>
              )}
              <span className="text-[11px] text-subtle">
                {new Date(notification.createdAt).toLocaleString(undefined, {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </button>
          ))}
          {!isAdmin && (
            <p className="px-4 py-3 text-[11.5px] text-subtle">
              Notification settings are admin-only. You only get notified about your own
              leave — ask an admin if you want that changed.
            </p>
          )}
          </>)}
        </div>
      )}
    </div>
  );
}

const TOGGLE_LABELS: { key: keyof NotificationPreferences['toggles']; label: string; hint: string }[] = [
  { key: 'clockInOut', label: 'Clock in / out', hint: 'When a staff member clocks in or out' },
  { key: 'sales', label: 'Sales', hint: 'Sales summaries and large sales' },
  { key: 'refunds', label: 'Refunds', hint: 'When a sale is refunded or cancelled' },
  { key: 'transfers', label: 'Stock transfers', hint: 'When stock is transferred or requested' },
  { key: 'leave', label: 'Leave decisions', hint: 'When your leave is approved, rejected or cancelled' },
];

/**
 * Per-person notification settings (see notificationPreference.model.js).
 * Admin-only (the bell hides this view for everyone else, and the
 * server refuses admin-facing fields from non-admins): the sales mode,
 * the large-sale threshold and every toggle. Plain words, no jargon:
 * digest means one summary each hour instead of a message for every sale.
 */
function NotificationSettings({
  preferences,
  isLoading,
  onSaved,
}: {
  preferences: NotificationPreferences | null;
  isLoading: boolean;
  onSaved: () => void;
}) {
  const [salesMode, setSalesMode] = useState<SalesMode>('digest');
  const [threshold, setThreshold] = useState(50000);
  const [toggles, setToggles] = useState<NotificationPreferences['toggles']>({
    clockInOut: true,
    sales: true,
    refunds: true,
    transfers: true,
    leave: true,
  });
  const [initialised, setInitialised] = useState(false);

  // Seed the form once, from the server.
  if (preferences && !initialised) {
    setInitialised(true);
    setSalesMode(preferences.salesMode);
    setThreshold(preferences.largeSaleThreshold);
    setToggles(preferences.toggles);
  }

  const save = useMutation({
    mutationFn: () =>
      notificationsApi.updatePreferences({
        salesMode,
        largeSaleThreshold: threshold,
        toggles,
      }),
    onSuccess: () => {
      toast.success('Notification settings saved');
      onSaved();
    },
    onError: () => toast.error('Could not save notification settings'),
  });

  if (isLoading) {
    return <p className="px-4 py-4 text-[12.5px] text-muted">Loading settings…</p>;
  }

  return (
    <div className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-bold text-[var(--text)]">Sales notifications</span>
        <label className="flex items-start gap-2 text-[12.5px] text-muted">
          <input
            type="radio"
            name="sales-mode"
            checked={salesMode === 'digest'}
            onChange={() => setSalesMode('digest')}
            className="mt-0.5"
          />
          <span>
            <span className="font-semibold text-[var(--text)]">Hourly summary (recommended)</span>
            <br />
            One summary each hour instead of a message for every sale. Large sales and refunds
            still come straight away.
          </span>
        </label>
        <label className="flex items-start gap-2 text-[12.5px] text-muted">
          <input
            type="radio"
            name="sales-mode"
            checked={salesMode === 'immediate'}
            onChange={() => setSalesMode('immediate')}
            className="mt-0.5"
          />
          <span>
            <span className="font-semibold text-[var(--text)]">Every sale</span>
            <br />
            One message for every sale, as it happens.
          </span>
        </label>
        <label className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
          Large sale — always sent straight away from
          <span className="flex items-center gap-1">
            ₦
            <input
              type="number"
              className="input w-28"
              min={0}
              step={1000}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              aria-label="Large sale threshold in naira"
            />
          </span>
        </label>
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-[12px] font-bold text-[var(--text)]">What you get notified about</span>
        {TOGGLE_LABELS.map(({ key, label, hint }) => (
          <label key={key} className="flex items-start gap-2 text-[12.5px] text-muted">
            <input
              type="checkbox"
              checked={toggles[key]}
              onChange={(e) => setToggles((prev) => ({ ...prev, [key]: e.target.checked }))}
              className="mt-0.5"
            />
            <span>
              <span className="font-semibold text-[var(--text)]">{label}</span>
              <br />
              {hint}
            </span>
          </label>
        ))}
      </div>
      <div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </div>
  );
}
