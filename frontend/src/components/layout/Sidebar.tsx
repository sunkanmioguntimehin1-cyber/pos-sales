'use client';
import { useStore } from '@/lib/hooks';
import { useLogout } from '@/lib/hooks/useAuth';
import { useAuthStore } from '@/store/authStore';
import {
  IconDashboard, IconOrders, IconProducts, IconCategories, IconInventory,
  IconCustomers, IconReports, IconSettings, IconPOS, IconStore, IconUser,
  IconShield, IconChevronRight, IconX, IconUpload, IconSupport, IconClock, IconActivity, IconBank,
  IconCheck,
} from '@/components/ui/Icons';
import { can, canAny, canOpenSettings, canOpenTill } from '@/lib/auth/can';
import { useSupportCounts } from '@/lib/hooks/useSupport';
import type { PermissionKey } from '@/lib/api/roles';

type NavItem =
  | { section: string }
  | {
      id: string;
      label: string;
      /** Short label shown under the icon in the slim rail; defaults to label. */
      railLabel?: string;
      Icon: React.ComponentType<{ size?: number; className?: string }>;
      live?: boolean;
      permission?: PermissionKey;
      /** Any one of these opens the section (e.g. Support: view-own or manage). */
      permissions?: PermissionKey[];
      /**
       * Extra visibility rule beyond permissions. Settings uses this:
       * it renders ONLY for a super admin (system roles `super-admin` /
       * `admin`), the `administrator` role, or a holder of
       * `settings:manage` — see canOpenSettings in lib/auth/can. Everyone
       * else sees no Settings entry at all (the dashboard guard blocks
       * the tab directly too, and the server re-checks every call).
       */
      visible?: (user: { role?: string; permissions?: PermissionKey[] } | null | undefined) => boolean;
      /**
       * Hidden from the shared branch login even when it holds the
       * permission: Inventory is hidden for a branch login (its stock
       * units live on Products / its branch dashboard instead), while a
       * cashier keeps it. The mobile bottom bar has no Inventory entry,
       * and this sidebar is the mobile drawer too, so hiding here is
       * what removes the section from branch-login navigation entirely.
       */
      hideForBranchLogin?: boolean;
    };

const nav: NavItem[] = [
  { section: 'Overview' },
  { id: 'dashboard',  label: 'Dashboard',    Icon: IconDashboard },
  // POS Terminal and Attendance are till-level screens: they render ONLY
  // for a branch login, a super admin, or the general admin (see
  // canOpenTill in lib/auth/can). Every other staff account — cashier,
  // manager, any custom role — sees neither entry, whatever permissions
  // its role holds. The `permission` stays as a second check (a branch
  // login must still hold `pos` / `attendance:view`, which it does).
  { id: 'pos',        label: 'POS Terminal', railLabel: 'POS', Icon: IconPOS, live: true, permission: 'pos', visible: canOpenTill },
  // Sales is the renamed Orders screen: the internal tab id stays
  // 'orders' (routing/permission unchanged), only the label moved.
  { id: 'orders',     label: 'Sales',        Icon: IconOrders, permission: 'orders:view' },
  // Requests: one per-branch overview of every request and approval
  // (leave, discount, transfer, role deletion, off days). View-only —
  // deciding still happens under each kind's own rules. Super admin,
  // general admin and manager hold `requests:view` (see role.service.js);
  // staff keep using their own Leave / Discount screens.
  { id: 'requests',   label: 'Requests',     Icon: IconCheck, permission: 'requests:view' },
  { id: 'products',   label: 'Products',     Icon: IconProducts, permission: 'products:view' },
  { id: 'categories', label: 'Categories',   Icon: IconCategories, permission: 'products:view' },
  { section: 'Operations' },
  { id: 'inventory',  label: 'Inventory',    Icon: IconInventory, permission: 'stock:view', hideForBranchLogin: true },
  { id: 'transfers',  label: 'Transfers',    Icon: IconUpload, permission: 'stock:view' },
  { id: 'customers',  label: 'Customers',    Icon: IconCustomers, permission: 'customers:view' },
  { id: 'support',    label: 'Support',      Icon: IconSupport, permissions: ['support:view-own', 'support:manage'] },
  { id: 'reports',    label: 'Reports',      Icon: IconReports, permission: 'reports:view' },
  { id: 'accounting', label: 'Accounting',   Icon: IconBank, permission: 'accounting:view' },
  { section: 'Configuration' },
  { id: 'branches',   label: 'Branches',     Icon: IconStore, permission: 'branches:view' },
  { id: 'staff',      label: 'Staff',        Icon: IconUser, permission: 'staff:view' },
  // Attendance is scoped server-side: staff see their own, a branch login
  // its branch, attendance:manage every branch. Activity is super-admin
  // only — `activity:view` seeds only on the system roles and the API
  // re-checks the role.
  { id: 'attendance', label: 'Attendance',   Icon: IconClock, permission: 'attendance:view', visible: canOpenTill },
  // Leave & off days live on the Attendance screen (Leave panel); this
  // is a shortcut to it for anyone who can apply for leave or manage it.
  // Branch logins reach the read-only calendar via Attendance instead.
  { id: 'leave',      label: 'Leave & Off Days', railLabel: 'Leave', Icon: IconClock, permissions: ['leave:apply', 'leave:manage'] },
  { id: 'activity',   label: 'Staff Activity', railLabel: 'Activity', Icon: IconActivity, permission: 'activity:view' },
  { id: 'roles',      label: 'Roles & Permissions', railLabel: 'Roles', Icon: IconShield, permission: 'staff:view' },
  { id: 'settings',   label: 'Settings',     Icon: IconSettings, visible: canOpenSettings },
];

function initials(name?: string) {
  if (!name) return 'U';
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
}

const SignOutIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

interface SidebarProps {
  active?: string;
  onChange?: (id: string) => void;
  /** True = slim icon rail (the default); false = wider labelled sidebar. */
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export function Sidebar({
  active = 'dashboard',
  onChange,
  collapsed = true,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}: SidebarProps) {
  const { data: store } = useStore();
  const user = useAuthStore((s) => s.user);
  const logout = useLogout();
  // Open-ticket badge for admins only (support:manage = all branches).
  // Staff/branch logins track their tickets on the Support screen itself,
  // so their sidebar stays quiet. No email/push dependency: the counts
  // query refetches on an interval.
  const canManageSupport = can(user, 'support:manage');
  const { data: supportCounts } = useSupportCounts(canManageSupport);
  const supportBadge = canManageSupport ? (supportCounts?.openCount ?? 0) : 0;

  const brandName = store?.name || 'RetailCore';
  // The mobile drawer always shows the labelled layout, even in rail mode.
  const rail = collapsed && !mobileOpen;
  const width = rail ? 76 : 216;

  return (
    <>
      {/* Mobile scrim */}
      <div
        onClick={onCloseMobile}
        className={`fixed inset-0 z-40 lg:hidden transition-opacity duration-200 ${
          mobileOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        style={{ backgroundColor: 'var(--overlay)', backdropFilter: 'blur(2px)' }}
      />

      <aside
        className={`fixed left-0 top-0 z-50 flex h-dvh max-h-dvh flex-col transition-[width,transform] duration-200 ease-out lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        style={{ width, background: 'var(--sidebar-bg)' }}
      >
        {/* Brand */}
        <div
          className={`flex h-14 flex-shrink-0 items-center gap-2.5 border-b ${
            rail ? 'justify-center px-2' : 'px-4'
          }`}
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          <div
            className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: 'rgba(255,255,255,0.18)' }}
            title={rail ? brandName : undefined}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.1" strokeLinecap="round">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <path d="M8 21h8M12 17v4M6 9h.01M9 9h6" />
            </svg>
          </div>

          {!rail && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-bold tracking-tight text-white">{brandName}</div>
              <div className="text-[10px] font-bold uppercase tracking-[0.12em]" style={{ color: 'var(--sidebar-text-subtle)' }}>
                Point of Sale
              </div>
            </div>
          )}

          {!rail && (
            <button
              onClick={onCloseMobile}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/80 hover:bg-white/15 lg:hidden"
              aria-label="Close navigation"
            >
              <IconX size={14} />
            </button>
          )}
        </div>

        {/* Navigation */}
        <nav className={`scroll-area flex-1 overflow-y-auto py-2 ${rail ? 'px-2' : 'px-2.5'}`}>
          {nav.filter((item) => 'section' in item || ((!(item.hideForBranchLogin && user?.role === 'branch')) && (!item.permission || can(user, item.permission)) && (!item.permissions || canAny(user, item.permissions)) && (!item.visible || item.visible(user)))).map((item, i) => {
            if ('section' in item) {
              if (rail) {
                return <div key={i} className="mx-auto my-2 h-px w-9" style={{ backgroundColor: 'var(--sidebar-border)' }} />;
              }
              return (
                <div
                  key={i}
                  className="px-2.5 pb-1 pt-4 text-[10px] font-bold uppercase tracking-[0.12em] first:pt-1"
                  style={{ color: 'var(--sidebar-text-subtle)' }}
                >
                  {item.section}
                </div>
              );
            }

            const { id, label, railLabel, Icon, live } = item;
            const isActive = active === id;

            return (
              <button
                key={id}
                onClick={() => { onChange?.(id); onCloseMobile?.(); }}
                title={rail ? label : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={`relative mb-0.5 flex w-full rounded-lg transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white ${
                  rail
                    ? 'flex-col items-center gap-1 px-1 py-[7px]'
                    : 'items-center gap-2.5 px-2.5 py-2 text-[13px]'
                }`}
                style={{
                  color: isActive ? 'var(--sidebar-active-text)' : 'var(--sidebar-text)',
                  backgroundColor: isActive ? 'var(--sidebar-active-bg)' : 'transparent',
                  fontWeight: isActive ? 600 : 500,
                }}
                onMouseEnter={(e) => {
                  if (!isActive) e.currentTarget.style.backgroundColor = 'var(--sidebar-hover-bg)';
                }}
                onMouseLeave={(e) => {
                  if (!isActive) e.currentTarget.style.backgroundColor = 'transparent';
                }}
              >
                <span className="relative flex-shrink-0">
                  <Icon size={rail ? 20 : 18} />
                  {rail && live && (
                    <span className="absolute -right-1.5 -top-1 h-2.5 w-2.5 rounded-full bg-emerald-400" style={{ border: '2px solid var(--sidebar-bg)' }} />
                  )}
                  {rail && id === 'support' && supportBadge > 0 && (
                    <span
                      className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white"
                      style={{ border: '2px solid var(--sidebar-bg)' }}
                      title={`${supportBadge} open support ticket${supportBadge === 1 ? '' : 's'}`}
                    >
                      {supportBadge > 99 ? '99+' : supportBadge}
                    </span>
                  )}
                </span>
                {rail ? (
                  <span className="w-full truncate text-center text-[10px] font-medium leading-tight">
                    {railLabel ?? label}
                  </span>
                ) : (
                  <>
                    <span className="truncate">{label}</span>
                    {live && (
                      <span className="ml-auto rounded bg-emerald-400 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-emerald-950">
                        LIVE
                      </span>
                    )}
                    {id === 'support' && supportBadge > 0 && (
                      <span
                        className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white"
                        title={`${supportBadge} open support ticket${supportBadge === 1 ? '' : 's'}`}
                      >
                        {supportBadge > 99 ? '99+' : supportBadge}
                      </span>
                    )}
                  </>
                )}
              </button>
            );
          })}
        </nav>

        {/* Expand / collapse toggle (desktop only) */}
        <button
          onClick={onToggleCollapse}
          className={`mx-2 mb-1 hidden h-8 flex-shrink-0 items-center justify-center gap-2 rounded-lg text-[12px] font-semibold transition-colors hover:bg-white/15 lg:flex ${
            rail ? '' : 'mx-2.5'
          }`}
          style={{ color: 'var(--sidebar-text)' }}
          title={rail ? 'Expand sidebar' : 'Collapse to icon rail'}
          aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar to icon rail'}
        >
          <span className={`transition-transform duration-200 ${rail ? '' : 'rotate-180'}`}>
            <IconChevronRight size={14} />
          </span>
          {!rail && <span>Collapse</span>}
        </button>

        {/* Store + user, compact at the bottom */}
        <div
          className={`flex-shrink-0 border-t ${rail ? 'px-2 py-2.5' : 'px-2.5 py-2.5'}`}
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          {rail ? (
            <div className="flex flex-col items-center gap-2">
              <div
                className="relative flex h-9 w-9 items-center justify-center rounded-lg text-white"
                style={{ backgroundColor: 'rgba(255,255,255,0.18)' }}
                title={`${store?.name || 'Main Store'}${store?.description ? ` — ${store.description}` : ''}`}
              >
                <IconStore size={16} />
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400" style={{ border: '2px solid var(--sidebar-bg)' }} />
              </div>
              <div
                className="flex h-9 w-9 items-center justify-center rounded-full text-[11px] font-bold"
                style={{ backgroundColor: 'var(--sidebar-active-bg)', color: 'var(--sidebar-active-text)' }}
                title={`${user?.name || 'Guest user'}${user?.roleName ?? user?.role ? ` — ${user?.roleName ?? user?.role?.replace('_', ' ')}` : ''}`}
              >
                {initials(user?.name)}
              </div>
              <button
                onClick={() => logout.mutate()}
                className="flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/15"
                style={{ color: 'var(--sidebar-text)' }}
                title="Sign out"
                aria-label="Sign out"
              >
                <SignOutIcon />
              </button>
            </div>
          ) : (
            <>
              <div
                className="mb-2 flex items-center gap-2.5 rounded-lg border px-2.5 py-2"
                style={{ backgroundColor: 'rgba(255,255,255,0.12)', borderColor: 'var(--sidebar-border)' }}
              >
                <div
                  className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-white"
                  style={{ backgroundColor: 'rgba(255,255,255,0.18)' }}
                >
                  <IconStore size={15} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold text-white">{store?.name || 'Main Store'}</div>
                  <div className="truncate text-[11px]" style={{ color: 'var(--sidebar-text-subtle)' }}>
                    {store?.description || 'All systems operational'}
                  </div>
                </div>
                <span className="h-2 w-2 flex-shrink-0 rounded-full bg-emerald-400" />
              </div>

              <div className="flex items-center gap-2.5 px-1">
                <div
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                  style={{ backgroundColor: 'var(--sidebar-active-bg)', color: 'var(--sidebar-active-text)' }}
                >
                  {initials(user?.name)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold text-white">{user?.name || 'Guest user'}</div>
                  <div className="truncate text-[11px] capitalize" style={{ color: 'var(--sidebar-text-subtle)' }}>
                    {user?.roleName ?? user?.role?.replace('_', ' ') ?? 'Not signed in'}
                  </div>
                </div>
                <button
                  onClick={() => logout.mutate()}
                  className="flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-white/15"
                  style={{ color: 'var(--sidebar-text)' }}
                  title="Sign out"
                  aria-label="Sign out"
                >
                  <SignOutIcon />
                </button>
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
