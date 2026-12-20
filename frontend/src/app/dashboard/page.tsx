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
import { ReportsScreen, SettingsScreen, AccountingScreen } from '@/components/screens/OtherScreens';
import { useAuthStore } from '@/store/authStore';
import { useActiveBranchStore } from '@/store/activeBranchStore';
import { can, canAny } from '@/lib/auth/can';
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
};

/** Sections openable with any one of several permissions (mirrors the backend's requireAnyPermission). */
const TAB_PERMISSION_ANY: Partial<Record<string, PermissionKey[]>> = {
  support: ['support:view-own', 'support:manage'],
  leave: ['leave:apply', 'leave:manage'],
};

function AccessDenied({ tab }: { tab: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--card)] px-6 py-16 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--input-bg)] text-subtle">
        <IconShield size={22} />
      </div>
      <div>
        <div className="text-[15px] font-bold text-[var(--text)]">No access to {tab}</div>
        <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted">
          Your role doesn&apos;t include permission to view this section. Ask your store admin
          to update your role in Roles &amp; Permissions.
        </p>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  // The auth store is persisted, so a refresh keeps `token`; only a genuinely
  // token-less visitor should be bounced to the login screen.
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  // The Shell owns the active tab internally and exposes no setter, so
  // "Open register" remounts it on the POS tab (collapse state is external
  // and survives; only the tab changes).
  const [shellMount, setShellMount] = useState<{ key: number; tab: string }>({ key: 0, tab: 'dashboard' });

  useEffect(() => {
    if (!token) {
      router.replace('/');
    }
  }, [token, router]);

  if (!token) return null;

  return (
    <Shell key={shellMount.key} defaultTab={shellMount.tab}>
      {(active) => {
        const permission = TAB_PERMISSION[active];
        if (permission && !can(user, permission)) {
          return <AccessDenied tab={active === 'orders' ? 'sales' : active} />;
        }
        const anyPermission = TAB_PERMISSION_ANY[active];
        if (anyPermission && !canAny(user, anyPermission)) {
          return <AccessDenied tab={active} />;
        }
        // Inventory is hidden for branch logins (they see stock units via
        // Products and their branch dashboard); block the tab even if tab
        // state is somehow set to it directly.
        if (active === 'inventory' && user?.role === 'branch') {
          return <AccessDenied tab={active} />;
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
          case 'attendance': return <AttendanceScreen />;
          case 'leave':      return <AttendanceScreen />;
          case 'activity':   return <ActivityScreen />;
          case 'roles':      return <RolesScreen />;
          case 'settings':   return <SettingsScreen />;
          default:           return <DashboardScreen onOpenRegister={() => setShellMount((m) => ({ key: m.key + 1, tab: 'pos' }))} />;
        }
      }}
    </Shell>
  );
}