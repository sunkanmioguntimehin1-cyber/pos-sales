'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Shell } from '@/components/layout/Shell';
import { DashboardScreen } from '@/components/dashboard/DashboardScreen';
import { POSTerminalScreen } from '@/components/pos/POSTerminalScreen';
import { ProductsScreen } from '@/components/products/ProductsScreen';
import { CategoriesScreen } from '@/components/categories/CategoriesScreen';
import { InventoryScreen } from '@/components/inventory/InventoryScreen';
import { TransfersScreen } from '@/components/transfers/TransfersScreen';
import { OrdersScreen } from '@/components/orders/OrdersScreen';
import { CustomersScreen as BaseCustomersScreen } from '@/components/customers/CustomersScreen';
import { SupportScreen } from '@/components/support/SupportScreen';
import { AttendanceScreen } from '@/components/attendance/AttendanceScreen';
import { ActivityScreen } from '@/components/activity/ActivityScreen';
import { BranchesScreen } from '@/components/branches/BranchesScreen';
import { StaffScreen } from '@/components/staff/StaffScreen';
import { RolesScreen } from '@/components/roles/RolesScreen';
import { RequestsScreen } from '@/components/requests/RequestsScreen';
import { ReportsScreen, SettingsScreen, AccountingScreen } from '@/components/screens/OtherScreens';
import { useAuthStore } from '@/store/authStore';
import { useAuthHydrated } from '@/lib/hooks/useAuth';
import { useActiveBranchStore } from '@/store/activeBranchStore';
import { can, canAny, canOpenSettings, canOpenTill } from '@/lib/auth/can';
import type { PermissionKey } from '@/lib/api/roles';
import { IconShield } from '@/components/ui/Icons';

function CustomersScreen() {
  return <BaseCustomersScreen />;
}

/**
 * Minimum permission to open each section. The shell gating mirrors the
 * backend's `requirePermission`, so a denied user sees the card immediately
 * instead of a 403 toast once the request is in flight.
 */
const TAB_PERMISSION: Partial<Record<string, PermissionKey>> = {
  pos: 'pos',
  orders: 'orders:view',
  products: 'products:view',
  categories: 'products:view',
  inventory: 'stock:view',
  transfers: 'stock:view',
  customers: 'customers:view',
  reports: 'reports:view',
  accounting: 'accounting:view',
  branches: 'branches:view',
  staff: 'staff:view',
  roles: 'staff:view',
  attendance: 'attendance:view',
  // Leave & Off Days opens the Attendance screen (Leave panel).
  leave: 'attendance:view',
  // Super-admin only: activity:view seeds only on the system roles and
  // the API re-checks the role.
  activity: 'activity:view',
  // Requests module: super admin, general admin and manager hold
  // `requests:view` (see role.service.js); the API scopes everyone.
  requests: 'requests:view',
};

/** Sections openable with any one of several permissions (mirrors the backend's requireAnyPermission). */
const TAB_PERMISSION_ANY: Partial<Record<string, PermissionKey[]>> = {
  support: ['support:view-own', 'support:manage'],
  leave: ['leave:apply', 'leave:manage'],
};

const KNOWN_TABS = [
  'dashboard', 'pos', 'orders', 'products', 'categories', 'inventory',
  'transfers', 'customers', 'support', 'reports', 'accounting',
  'branches', 'staff', 'attendance', 'leave', 'activity', 'roles',
  'settings', 'requests',
];

/** URL for a tab: the Dashboard is the bare /dashboard, the rest carry ?section=. */
const urlForTab = (tab: string) =>
  tab === 'dashboard' ? '/dashboard' : `/dashboard?section=${tab}`;

function AccessDenied({ tab, note }: { tab: string; note?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--card)] px-6 py-16 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--input-bg)] text-subtle">
        <IconShield size={22} />
      </div>
      <div>
        <div className="text-[15px] font-bold text-[var(--text)]">No access to {tab}</div>
        <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted">
          {note ?? (
            <>
              Your role doesn&apos;t include permission to view this section. Ask your store admin
              to update your role in Roles &amp; Permissions.
            </>
          )}
        </p>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  // The auth store is persisted, so a refresh keeps `token`; only a genuinely
  // token-less visitor should be bounced to the login screen. Wait for Zustand's
  // async rehydration first — before that, `token` is null even for a signed-in
  // user, and redirecting to `/` on a refresh would drop `?section=` and remount
  // the whole workspace back on the Dashboard.
  const hydrated = useAuthHydrated();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  // The Shell owns the active tab internally and exposes no setter, so
  // "Open register" remounts it on the POS tab (collapse state is external
  // and survives; only the tab changes).
  // The active screen lives in the URL as ?section=<tab>: switching
  // screens writes it (pushState, so Back walks back through screens)
  // and a refresh re-reads it here, reopening the same screen instead
  // of the Dashboard. Notification links are /dashboard?section=<tab>
  // — open that tab on arrival (e.g. clicking a clock-in notification
  // opens Attendance). Leave links also carry ?requestId=: open the
  // Leave panel's Requests tab with that request highlighted (see
  // LeavePanel). Derived in the state initialiser (not an effect) so
  // there is no cascading render; unknown sections are ignored
  // (dashboard default).
  // Only the one-time highlight params (requestId, discountRequestId)
  // are stripped after being consumed — ?section= stays in the address
  // so a refresh re-reads it. (Stripping the whole query was the old
  // behaviour, and the reason a refresh always landed on Dashboard.)
  const [shellMount, setShellMount] = useState<{ key: number; tab: string; leaveRequestId?: string | null; discountRequestId?: string | null }>(() => {
    const fallback = { key: 0, tab: 'dashboard' };
    if (typeof window === 'undefined') return fallback;
    const params = new URLSearchParams(window.location.search);
    const section = params.get('section');
    if (!section || !KNOWN_TABS.includes(section)) return fallback;
    return {
      key: 0,
      tab: section,
      leaveRequestId: params.get('requestId'),
      discountRequestId: params.get('discountRequestId'),
    };
  });

  // Keep ?section=, drop only the one-time highlight params. Done in an effect
  // rather than the state initialiser so render stays side-effect free (and
  // StrictMode doesn't run it twice).
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('requestId') && !params.has('discountRequestId')) return;
    const section = params.get('section');
    window.history.replaceState(
      null,
      '',
      section && KNOWN_TABS.includes(section) ? urlForTab(section) : '/dashboard',
    );
  }, []);

  /** User switched screen in the sidebar / mobile nav: push a history
      entry so Back walks back through screens. */
  const handleTabChange = (tab: string) => {
    if (typeof window === 'undefined') return;
    window.history.pushState(null, '', urlForTab(tab));
  };

  // Programmatic navigation (setShellMount remounts, e.g. "Open register"
  // or a branch panel's "View sales"): keep the URL in step with the tab
  // without adding a history entry — the remount itself is the navigation.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const current = `${window.location.pathname}${window.location.search}`;
    const target = urlForTab(shellMount.tab);
    if (current !== target) window.history.replaceState(null, '', target);
  }, [shellMount.tab]);

  // Browser Back/Forward: a pushed ?section= entry reopens that screen
  // (remounting the Shell, like any other programmatic navigation).
  // Permission gating is unchanged — a tab the user may not open still
  // renders AccessDenied below.
  useEffect(() => {
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const section = params.get('section') ?? 'dashboard';
      if (!KNOWN_TABS.includes(section)) return;
      setShellMount((m) => ({ key: m.key + 1, tab: section }));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  // Which Settings tab to open when navigating there from elsewhere
  // (e.g. the Leave panel's "Settings → Leave" link). Lives on the page
  // so it survives the Shell remount that changes tabs.
  const [settingsTab, setSettingsTab] = useState<string | undefined>(undefined);
  const goToSettingsTab = (tab: string) => {
    setSettingsTab(tab);
    setShellMount((m) => ({ key: m.key + 1, tab: 'settings' }));
  };

  useEffect(() => {
    if (hydrated && !token) {
      router.replace('/');
    }
  }, [hydrated, token, router]);

  if (!hydrated || !token) return null;

  return (
    <Shell key={shellMount.key} defaultTab={shellMount.tab} onTabChange={handleTabChange}>
      {(active) => {
        const permission = TAB_PERMISSION[active];
        if (permission && !can(user, permission)) {
          return <AccessDenied tab={active === 'orders' ? 'sales' : active} />;
        }
        const anyPermission = TAB_PERMISSION_ANY[active];
        if (anyPermission && !canAny(user, anyPermission)) {
          return <AccessDenied tab={active} />;
        }
        // Settings is admin-only: super admin (system roles), the
        // `administrator` role, or a holder of `settings:manage`
        // (see canOpenSettings). Non-admins never see the sidebar entry;
        // this blocks the tab even if tab state is set to it directly.
        // Staff change their own password from the Topbar user menu
        // instead ("Change password"), not from Settings → Security.
        if (active === 'settings' && !canOpenSettings(user)) {
          return (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--card)] px-6 py-16 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--input-bg)] text-subtle">
                <IconShield size={22} />
              </div>
              <div>
                <div className="text-[15px] font-bold text-[var(--text)]">Only admins can open Settings</div>
                <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted">
                  Settings is only for super admins, administrators, and roles with the
                  settings permission. To change your own password, use Change password
                  in the account menu at the top right.
                </p>
              </div>
            </div>
          );
        }
        // Inventory is hidden for branch logins (they see stock units via
        // Products and their branch dashboard); block the tab even if tab
        // state is somehow set to it directly.
        if (active === 'inventory' && user?.role === 'branch') {
          return <AccessDenied tab={active} />;
        }
        // POS Terminal and Attendance are till-level screens: only a
        // branch login, a super admin, or the general admin may open
        // them (see canOpenTill). Every other staff account is refused
        // here too — hiding the sidebar entry alone is not enough, since
        // the tab can be reached directly (?section=pos / ?section=
        // attendance), from "Open register", or from a notification link.
        // The Leave tab below is separate: it renders only the Leave
        // panel, so staff keep applying for leave.
        if ((active === 'pos' || active === 'attendance') && !canOpenTill(user)) {
          return (
            <AccessDenied
              tab={active === 'pos' ? 'POS Terminal' : 'Attendance'}
              note="The till and Attendance are only open to branch logins, super admins and general admins. Clock in and sell from your branch's login instead."
            />
          );
        }

        switch (active) {
          case 'dashboard':  return <DashboardScreen onOpenRegister={() => setShellMount((m) => ({ key: m.key + 1, tab: 'pos' }))} />;
          case 'pos':        return <POSTerminalScreen onGoToAttendance={() => setShellMount((m) => ({ key: m.key + 1, tab: 'attendance' }))} />;
          case 'products':   return <ProductsScreen onOpenCategories={() => setShellMount((m) => ({ key: m.key + 1, tab: 'categories' }))} />;
          case 'categories': return <CategoriesScreen />;
          case 'inventory':  return <InventoryScreen />;
          case 'transfers':  return <TransfersScreen />;
          case 'orders':     return <OrdersScreen />;
          case 'customers':  return <CustomersScreen />;
          case 'support':    return <SupportScreen />;
          case 'reports':    return <ReportsScreen />;
          case 'accounting': return <AccountingScreen />;
          case 'branches':   return (
            <BranchesScreen
              onNavigate={(tab, branchId) => {
                useActiveBranchStore.getState().setActiveBranchId(branchId);
                setShellMount((m) => ({ key: m.key + 1, tab }));
              }}
            />
          );
          case 'staff':      return <StaffScreen />;
          case 'attendance': return <AttendanceScreen onGoToSettings={() => goToSettingsTab('leave')} highlightLeaveRequestId={shellMount.leaveRequestId} />;
          // Leave & Off Days shares the Attendance screen's component, but
          // staff must keep applying for leave without seeing the board:
          // leaveOnly renders just the Leave panel (no till clocking, no
          // today board, no history). The Attendance tab above keeps the
          // full screen for branch logins, super admins and general admins.
          case 'leave':      return <AttendanceScreen leaveOnly onGoToSettings={() => goToSettingsTab('leave')} highlightLeaveRequestId={shellMount.leaveRequestId} />;
          case 'activity':   return <ActivityScreen />;
          case 'requests':   return <RequestsScreen highlightDiscountRequestId={shellMount.discountRequestId} />;
          case 'roles':      return <RolesScreen />;
          case 'settings':   return <SettingsScreen initialTab={settingsTab} />;
          default:           return <DashboardScreen onOpenRegister={() => setShellMount((m) => ({ key: m.key + 1, tab: 'pos' }))} />;
        }
      }}
    </Shell>
  );
}