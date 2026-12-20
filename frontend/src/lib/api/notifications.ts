import api from './axios';

/**
 * In-app notifications (leave decisions, approvals, etc.). No email/SMS
 * here — those are a separate delivery channel, not part of this client.
 *
 * Contract: GET /api/notifications?unreadOnly&limit →
 * { notifications: [{ id, type, title, body, link, read, createdAt }], total };
 * GET /api/notifications/unread-count → { unreadCount };
 * POST /api/notifications/:id/read; POST /api/notifications/read-all.
 */

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body?: string;
  /** Dashboard tab to open when the notification is tapped, if any. */
  link?: string | null;
  read: boolean;
  createdAt: string;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export type SalesMode = 'immediate' | 'digest';

export interface NotificationToggles {
  clockInOut: boolean;
  sales: boolean;
  refunds: boolean;
  transfers: boolean;
  leave: boolean;
}

export interface NotificationPreferences {
  staffId?: string;
  /** 'digest' = one hourly sales summary per branch (default); 'immediate' = one message per sale. */
  salesMode: SalesMode;
  /** Naira. A sale at or above this total always notifies straight away, even in digest mode. */
  largeSaleThreshold: number;
  toggles: NotificationToggles;
}

export interface NotificationPreferencesInput {
  salesMode?: SalesMode;
  largeSaleThreshold?: number;
  toggles?: Partial<NotificationToggles>;
}

export const notificationsApi = {
  getUnreadCount: () =>
    api
      .get<{ unreadCount: number }>('/api/notifications/unread-count')
      .then((res) => res.data.unreadCount),

  getPreferences: () =>
    api
      .get<{ preferences: NotificationPreferences }>('/api/notifications/preferences')
      .then((res) => res.data.preferences),

  updatePreferences: (input: NotificationPreferencesInput) =>
    api
      .put<{ preferences: NotificationPreferences }>('/api/notifications/preferences', input)
      .then((res) => res.data.preferences),

  runDigest: (input: { branchId?: string; hourStart?: string } = {}) =>
    api
      .post<{ sent: { branchId: string; hourStart: string; saleCount: number; total: number }[] }>(
        '/api/notifications/digest/run',
        input
      )
      .then((res) => res.data.sent),

  list: (params: { unreadOnly?: boolean; limit?: number } = {}) =>
    api
      .get<{ notifications: AppNotification[]; total: number }>(
        `/api/notifications${query(params)}`
      )
      .then((res) => res.data),

  markRead: (id: string) =>
    api.post<{ notification: AppNotification }>(`/api/notifications/${id}/read`, {}).then((res) => res.data.notification),

  markAllRead: () =>
    api.post<{ updated: number }>('/api/notifications/read-all', {}).then((res) => res.data),
};
