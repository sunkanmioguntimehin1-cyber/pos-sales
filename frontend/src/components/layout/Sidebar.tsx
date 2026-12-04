'use client';
import { useStore } from '@/lib/hooks';
import { useLogout } from '@/lib/hooks/useAuth';
import { useAuthStore } from '@/store/authStore';
import {
  IconDashboard, IconOrders, IconProducts, IconCategories, IconInventory,
  IconCustomers, IconReports, IconSettings, IconPOS, IconStore, IconUser,
  IconShield, IconChevronRight, IconX, IconUpload,
} from '@/components/ui/Icons';
import { can } from '@/lib/auth/can';
import type { PermissionKey } from '@/lib/api/roles';

type NavItem =
  | { section: string }
  | { id: string; label: string; Icon: React.ComponentType<{ size?: number; className?: string }>; live?: boolean; permission?: PermissionKey };

const nav: NavItem[] = [
  { section: 'Overview' },
  { id: 'dashboard',  label: 'Dashboard',    Icon: IconDashboard },
  { id: 'pos',        label: 'POS Terminal', Icon: IconPOS, live: true, permission: 'pos' },
  { id: 'orders',     label: 'Orders',       Icon: IconOrders, permission: 'orders:view' },
  { id: 'products',   label: 'Products',     Icon: IconProducts, permission: 'products:view' },
  { id: 'categories', label: 'Categories',   Icon: IconCategories, permission: 'products:view' },
  { section: 'Operations' },
  { id: 'inventory',  label: 'Inventory',    Icon: IconInventory, permission: 'stock:view' },
  { id: 'transfers',  label: 'Transfers',    Icon: IconUpload, permission: 'stock:view' },
  { id: 'customers',  label: 'Customers',    Icon: IconCustomers, permission: 'customers:view' },
  { id: 'reports',    label: 'Reports',      Icon: IconReports, permission: 'reports:view' },
  { section: 'Configuration' },
  { id: 'branches',   label: 'Branches',     Icon: IconStore, permission: 'branches:view' },
  { id: 'staff',      label: 'Staff',        Icon: IconUser, permission: 'staff:view' },
  { id: 'roles',      label: 'Roles & Permissions', Icon: IconShield, permission: 'staff:view' },
  { id: 'settings',   label: 'Settings',     Icon: IconSettings },
];

function initials(name?: string) {
  if (!name) return 'U';
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
}

interface SidebarProps {
  active?: string;
  onChange?: (id: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export function Sidebar({
  active = 'dashboard',
  onChange,
  collapsed = false,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}: SidebarProps) {
  const { data: store } = useStore();
  const user = useAuthStore((s) => s.user);
  const logout = useLogout();

  const brandName = store?.name || 'RetailCore';
  const width = collapsed ? 76 : 232;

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
        className={`fixed left-0 top-0 z-50 flex h-screen flex-col border-r transition-[width,transform] duration-250 ease-out lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        style={{
          width,
          background: 'var(--sidebar-bg)',
          borderColor: 'var(--sidebar-border)',
        }}
      >
        {/* Brand */}
        <div
          className="flex h-16 flex-shrink-0 items-center gap-2.5 border-b px-4"
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          <div
            className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.1" strokeLinecap="round">
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <path d="M8 21h8M12 17v4M6 9h.01M9 9h6" />
            </svg>
          </div>

          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-bold tracking-tight text-white">{brandName}</div>
              <div className="text-[10px] font-bold uppercase tracking-[0.12em]" style={{ color: 'var(--sidebar-text-subtle)' }}>
                Point of Sale
              </div>
            </div>
          )}

          {!collapsed && (
            <button
              onClick={onCloseMobile}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-white/80 hover:bg-white/10 lg:hidden"
              aria-label="Close navigation"
            >
              <IconX size={14} />
            </button>
          )}
        </div>

        {/* Store pill */}
        {!collapsed && (
          <div
            className="mx-3 mt-3 flex items-center gap-2.5 rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'rgba(255,255,255,0.10)', borderColor: 'var(--sidebar-border)' }}
          >
            <div
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-white"
              style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}
            >
              <IconStore size={15} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-semibold text-white">{store?.name || 'Main Store'}</div>
              <div className="truncate text-[11px]" style={{ color: 'var(--sidebar-text-subtle)' }}>
                {store?.description || 'All systems operational'}
              </div>
            </div>
            <span
              className="h-2 w-2 flex-shrink-0 rounded-full animate-pulse-glow"
              style={{ backgroundColor: '#4ade80' }}
            />
          </div>
        )}

        {/* Navigation */}
        <nav className="scroll-area flex-1 overflow-y-auto px-3 py-3">
          {nav.filter((item) => 'section' in item || !item.permission || can(user, item.permission)).map((item, i) => {
            if ('section' in item) {
              if (collapsed) {
                return <div key={i} className="mx-auto my-3 h-px w-8" style={{ backgroundColor: 'var(--sidebar-border)' }} />;
              }
              return (
                <div
                  key={i}
                  className="px-3 pb-1.5 pt-4 text-[10px] font-bold uppercase tracking-[0.12em] first:pt-1"
                  style={{ color: 'var(--sidebar-text-subtle)' }}
                >
                  {item.section}
                </div>
              );
            }

            const { id, label, Icon, live } = item;
            const isActive = active === id;

            return (
              <button
                key={id}
                onClick={() => { onChange?.(id); onCloseMobile?.(); }}
                title={collapsed ? label : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={`group relative mb-0.5 flex w-full items-center gap-3 rounded-xl py-2.5 text-[13px] font-medium transition-all duration-150 ${
                  collapsed ? 'justify-center px-0' : 'px-3'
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
                {isActive && (
                  <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-white" />
                )}
                <Icon size={18} />
                {!collapsed && <span className="truncate">{label}</span>}
                {!collapsed && live && (
                  <span className="ml-auto rounded-md bg-emerald-400 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-emerald-950">
                    LIVE
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Collapse toggle */}
        <button
          onClick={onToggleCollapse}
          className="mx-3 mb-2 hidden h-9 items-center justify-center gap-2 rounded-xl border text-[12px] font-semibold transition-all lg:flex"
          style={{ borderColor: 'var(--sidebar-border)', color: 'var(--sidebar-text)' }}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <span className={`transition-transform duration-200 ${collapsed ? '' : 'rotate-180'}`}>
            <IconChevronRight size={14} />
          </span>
          {!collapsed && <span>Collapse</span>}
        </button>

        {/* User */}
        <div
          className={`flex flex-shrink-0 items-center gap-2.5 border-t px-3 py-3 ${collapsed ? 'justify-center' : ''}`}
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          <div
            className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
            style={{ backgroundColor: 'rgba(255,255,255,0.2)' }}
          >
            {initials(user?.name)}
          </div>
          {!collapsed && (
            <>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-semibold text-white">{user?.name || 'Guest user'}</div>
                <div className="truncate text-[11px] capitalize" style={{ color: 'var(--sidebar-text-subtle)' }}>
                  {user?.roleName ?? user?.role?.replace('_', ' ') ?? 'Not signed in'}
                </div>
              </div>
              <button
                onClick={() => logout.mutate()}
                className="flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-white/10"
                style={{ color: 'var(--sidebar-text)' }}
                title="Sign out"
                aria-label="Sign out"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16 17 21 12 16 7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </button>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
