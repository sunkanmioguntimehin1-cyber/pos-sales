'use client';
import { useState, useSyncExternalStore } from 'react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { IconDashboard, IconPOS, IconOrders, IconProducts, IconCustomers } from '@/components/ui/Icons';

interface ShellProps {
  children: (activeTab: string) => React.ReactNode;
  defaultTab?: string;
  /**
   * Fires whenever the user switches screen (sidebar or mobile nav).
   * The dashboard page uses it to write ?section=<tab> into the URL so
   * a refresh reopens the same screen instead of the Dashboard.
   */
  onTabChange?: (tab: string) => void;
}

// [title, subtitle, breadcrumb section]
const PAGE_META: Record<string, [string, string, string]> = {
  dashboard:  ['Dashboard',    'Live overview of your store performance', 'Overview'],
  pos:        ['POS Terminal', 'Process sales and manage transactions', 'Overview'],
  orders:     ['Sales',        'View and manage all sales transactions', 'Overview'],
  products:   ['Products',     'Manage your product catalog', 'Overview'],
  categories: ['Categories',   'Organize products into categories', 'Overview'],
  inventory:  ['Inventory',    'Track stock levels and movements', 'Operations'],
  transfers:  ['Transfers',    'Move stock between locations', 'Operations'],
  customers:  ['Customers',    'Customer database and purchase history', 'Operations'],
  support:    ['Support',      'Staff reports and customer product requests', 'Operations'],
  reports:    ['Reports',      'Sales analytics and performance metrics', 'Operations'],
  branches:   ['Branches',     'Manage store locations and branches', 'Configuration'],
  staff:      ['Staff',        'Manage staff members and roles', 'Configuration'],
  roles:      ['Roles & Permissions', 'Define custom roles and what they can access', 'Configuration'],
  settings:   ['Settings',     'Store configuration and preferences', 'Configuration'],
  requests:   ['Requests',     'Every request and approval, per branch', 'Operations'],
};

const COLLAPSE_KEY = 'sidebar-collapsed';

/** Sidebar collapse preference, kept outside React so it survives navigation and stays SSR-safe. */
let collapsedState: boolean | null = null;
const collapseListeners = new Set<() => void>();

function subscribeCollapsed(listener: () => void) {
  collapseListeners.add(listener);
  return () => collapseListeners.delete(listener);
}

function getCollapsed() {
  // The slim icon rail is the default; only an explicit expand opts out of it.
  if (collapsedState === null) collapsedState = localStorage.getItem(COLLAPSE_KEY) !== 'false';
  return collapsedState;
}

function setCollapsed(value: boolean) {
  collapsedState = value;
  localStorage.setItem(COLLAPSE_KEY, String(value));
  collapseListeners.forEach((listener) => listener());
}

export function Shell({ children, defaultTab = 'dashboard', onTabChange }: ShellProps) {
  const [active, setActive] = useState(defaultTab);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [title, subtitle, section] = PAGE_META[active] ?? [active, '', ''];
  const collapsed = useSyncExternalStore(subscribeCollapsed, getCollapsed, () => true);

  const toggleCollapse = () => setCollapsed(!collapsed);

  /** Every screen switch goes through here so the URL can follow it. */
  const changeTab = (tab: string) => {
    if (tab === active) return;
    setActive(tab);
    onTabChange?.(tab);
  };

  return (
    <div className="flex h-dvh overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <Sidebar
        active={active}
        onChange={changeTab}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />

      <main
        className={`flex min-w-0 flex-1 flex-col overflow-hidden transition-[margin] duration-200 ease-out ${
          collapsed ? 'lg:ml-[76px]' : 'lg:ml-[216px]'
        }`}
      >
        <Topbar title={title} subtitle={subtitle} section={section} onOpenMobileNav={() => setMobileOpen(true)} />
        <div className="scroll-area flex-1 overflow-y-auto p-4 sm:p-5 lg:p-6">
          <div key={active} className="animate-fade-up mx-auto w-full max-w-[1440px]">
            {children(active)}
          </div>
          {/* Spacer so the mobile bottom bar never covers content. */}
          <div className="h-16 lg:hidden" />
        </div>
      </main>

      {/* Mobile bottom navigation — the five most-used sections. */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex items-stretch justify-around px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
        style={{ backgroundColor: 'var(--sidebar-bg)' }}
        aria-label="Primary"
      >
        {(
          [
            { id: 'dashboard', label: 'Home', Icon: IconDashboard },
            { id: 'pos', label: 'POS', Icon: IconPOS },
            { id: 'orders', label: 'Sales', Icon: IconOrders },
            { id: 'products', label: 'Products', Icon: IconProducts },
            { id: 'customers', label: 'Customers', Icon: IconCustomers },
          ] as const
        ).map(({ id, label, Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              onClick={() => changeTab(id)}
              aria-current={isActive ? 'page' : undefined}
              className="flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-semibold"
              style={{ color: 'var(--sidebar-text)' }}
            >
              <span
                className="flex items-center justify-center rounded-full px-3.5 py-1"
                style={{
                  backgroundColor: isActive ? 'var(--sidebar-active-bg)' : 'transparent',
                  color: isActive ? 'var(--sidebar-active-text)' : 'var(--sidebar-text)',
                }}
              >
                <Icon size={19} />
              </span>
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
