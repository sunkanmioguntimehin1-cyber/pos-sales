'use client';
import { useState, useSyncExternalStore } from 'react';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { IconDashboard, IconPOS, IconOrders, IconProducts, IconCustomers } from '@/components/ui/Icons';

interface ShellProps {
  children: (activeTab: string) => React.ReactNode;
  defaultTab?: string;
}

const PAGE_META: Record<string, [string, string]> = {
  dashboard:  ['Dashboard',    'Live overview of your store performance'],
  pos:        ['POS Terminal', 'Process sales and manage transactions'],
  orders:     ['Orders',       'View and manage all transactions'],
  products:   ['Products',     'Manage your product catalog'],
  categories: ['Categories',   'Organize products into categories'],
  inventory:  ['Inventory',    'Track stock levels and movements'],
  transfers:  ['Transfers',    'Move stock between locations'],
  customers:  ['Customers',    'Customer database and purchase history'],
  reports:    ['Reports',      'Sales analytics and performance metrics'],
  branches:   ['Branches',     'Manage store locations and branches'],
  staff:      ['Staff',        'Manage staff members and roles'],
  roles:      ['Roles & Permissions', 'Define custom roles and what they can access'],
  settings:   ['Settings',     'Store configuration and preferences'],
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
  if (collapsedState === null) collapsedState = localStorage.getItem(COLLAPSE_KEY) === 'true';
  return collapsedState;
}

function setCollapsed(value: boolean) {
  collapsedState = value;
  localStorage.setItem(COLLAPSE_KEY, String(value));
  collapseListeners.forEach((listener) => listener());
}

export function Shell({ children, defaultTab = 'dashboard' }: ShellProps) {
  const [active, setActive] = useState(defaultTab);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [title, subtitle] = PAGE_META[active] ?? [active, ''];
  const collapsed = useSyncExternalStore(subscribeCollapsed, getCollapsed, () => false);

  const toggleCollapse = () => setCollapsed(!collapsed);

  return (
    <div className="flex h-screen overflow-hidden" style={{ backgroundColor: 'var(--bg)' }}>
      <Sidebar
        active={active}
        onChange={setActive}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />

      <main
        className={`flex min-w-0 flex-1 flex-col overflow-hidden transition-[margin] duration-250 ease-out ${
          collapsed ? 'lg:ml-[76px]' : 'lg:ml-[232px]'
        }`}
      >
        <Topbar title={title} subtitle={subtitle} onOpenMobileNav={() => setMobileOpen(true)} />
        <div className="scroll-area flex-1 overflow-y-auto p-4 sm:p-6 lg:px-8 lg:py-6">
          <div key={active} className="animate-fade-up mx-auto w-full max-w-[1440px]">
            {children(active)}
          </div>
          {/* Spacer so the mobile bottom bar never covers content. */}
          <div className="h-16 lg:hidden" />
        </div>
      </main>

      {/* Mobile bottom navigation — the five most-used sections. */}
      <nav
        className="fixed inset-x-0 bottom-0 z-40 flex items-stretch justify-around border-t px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-md)' }}
        aria-label="Primary"
      >
        {(
          [
            { id: 'dashboard', label: 'Home', Icon: IconDashboard },
            { id: 'pos', label: 'POS', Icon: IconPOS },
            { id: 'orders', label: 'Orders', Icon: IconOrders },
            { id: 'products', label: 'Products', Icon: IconProducts },
            { id: 'customers', label: 'Customers', Icon: IconCustomers },
          ] as const
        ).map(({ id, label, Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              onClick={() => setActive(id)}
              aria-current={isActive ? 'page' : undefined}
              className="flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-semibold"
              style={{ color: isActive ? 'var(--primary)' : 'var(--text-subtle)' }}
            >
              <Icon size={20} />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
