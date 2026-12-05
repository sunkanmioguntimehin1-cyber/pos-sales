import api from './axios';
import { PermissionKey } from './roles';

export interface LoginData {
  email: string;
  password: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  /** The role key (e.g. 'cashier') — see `roleName` for the display name. */
  role: string;
  /** Human name of the role key, attached at read time by the backend. */
  roleName?: string;
  /**
   * The user's current permissions as returned by login/getMe. The backend
   * re-validates status/role/permissions against the database on every
   * request, so this list is for UI gating only — the server is authoritative.
   */
  permissions?: PermissionKey[];
  /** Assigned branch id, if any. Null/absent means head-office staff. */
  branchId?: string | null;
  /** Whether the user's role binds them to their assigned branch at the POS. */
  locationBound?: boolean;
  /** Whether this user has set a POS passcode. Drives the Settings > Security UI. */
  hasPin?: boolean;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export const authApi = {
  login: (data: LoginData) =>
    api.post<LoginResponse>('/api/auth/login', data).then(res => res.data),

  getMe: () =>
    api.get<{ user: User }>('/api/auth/me').then(res => res.data),
};
