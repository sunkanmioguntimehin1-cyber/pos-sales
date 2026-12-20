'use client';
import { useEffect, useRef, useState } from 'react';
import { IconSearch, IconRefresh, IconMenu, IconX } from '@/components/ui/Icons';
import { ThemeSwitcher } from '@/components/ui/ThemeSwitcher';
import { NotificationBell } from '@/components/layout/NotificationBell';
import { PasswordField } from '@/components/shared/PasswordField';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import { useLogout } from '@/lib/hooks/useAuth';
import { useChangeMyPassword } from '@/lib/hooks/useStaff';

interface TopbarProps {
  title: string;
  subtitle?: string;
  /** Breadcrumb section between Home and the page title, e.g. "Operations". */
  section?: string;
  actions?: React.ReactNode;
  onOpenMobileNav?: () => void;
}

function initials(name?: string) {
  if (!name) return 'U';
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('');
}

const CrumbSep = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mx-1 flex-shrink-0 opacity-60" aria-hidden="true">
    <path d="M9 18l6-6-6-6" />
  </svg>
);

export function Topbar({ title, subtitle, section, actions, onOpenMobileNav }: TopbarProps) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const logout = useLogout();
  const [search, setSearch] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // "My account" — change my own password. This is the ONLY place a
  // non-admin can change their password now that Settings (and its
  // Security tab) is admin-only. Reuses PUT /api/staff/me/password via
  // useChangeMyPassword; no new endpoint.
  const [passwordFormOpen, setPasswordFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const changeMyPassword = useChangeMyPassword();

  const closeMenu = () => {
    setMenuOpen(false);
    setPasswordFormOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
  };

  const handleChangePassword = async () => {
    setPasswordError('');
    if (!currentPassword) {
      setPasswordError('Enter your current password');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('New password must be at least 6 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match');
      return;
    }
    try {
      await changeMyPassword.mutateAsync({ currentPassword, newPassword, confirmPassword });
      closeMenu();
    } catch (err) {
      setPasswordError(
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
          'Failed to update password'
      );
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries();
    setTimeout(() => setRefreshing(false), 500);
  };

  return (
    <header
      className="sticky top-0 z-30 flex h-14 flex-shrink-0 items-center gap-3 border-b px-4 sm:px-6"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--topbar-bg)' }}
    >
      <button onClick={onOpenMobileNav} className="icon-btn lg:hidden" aria-label="Open navigation">
        <IconMenu size={17} />
      </button>

      {/* Breadcrumb + page title (brand lives at the top of the rail) */}
      <div className="min-w-0 flex-shrink-0">
        <nav aria-label="Breadcrumb" className="hidden items-center text-[12px] text-subtle sm:flex">
          <span className="whitespace-nowrap">Home</span>
          {section && title !== 'Dashboard' && (
            <>
              <CrumbSep />
              <span className="whitespace-nowrap">{section}</span>
            </>
          )}
          <CrumbSep />
          <span className="truncate font-semibold" style={{ color: 'var(--primary)' }} aria-current="page">
            {title}
          </span>
        </nav>
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate text-[16px] font-bold leading-tight tracking-tight">{title}</h1>
          {subtitle && <p className="hidden truncate text-[11.5px] text-subtle xl:block">{subtitle}</p>}
        </div>
      </div>

      {/* Command search, centred pill. Behaviour/handlers unchanged: local
          state + Ctrl/Cmd+K focus; wiring it to real results is separate work. */}
      <div className="relative mx-auto hidden w-full max-w-xl flex-1 md:block">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle">
          <IconSearch size={15} />
        </span>
        <input
          ref={searchRef}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="input h-9 rounded-full border-transparent pl-10 pr-9"
          placeholder="Search or type a command (Ctrl+K)"
          aria-label="Search or type a command"
        />
        {search && (
          <button
            onClick={() => setSearch('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle transition-colors hover:text-[var(--text)]"
            aria-label="Clear search"
          >
            <IconX size={13} />
          </button>
        )}
      </div>

      {actions && <div className="flex items-center gap-2">{actions}</div>}

      <div className="ml-auto flex items-center gap-1">
        <ThemeSwitcher />

        <button onClick={refresh} className="icon-btn" title="Refresh data" aria-label="Refresh data">
          <span className={refreshing ? 'inline-block animate-spin' : 'inline-block'}>
            <IconRefresh size={16} />
          </span>
        </button>

        {/* Notifications bell: live unread count + panel (see NotificationBell). */}
        <NotificationBell />

        <div className="mx-1.5 hidden h-6 w-px sm:block" style={{ backgroundColor: 'var(--border)' }} />

        {/* User menu */}
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[11px] font-bold transition-opacity hover:opacity-90"
            style={{ backgroundColor: 'var(--primary)', color: 'var(--on-primary)' }}
            aria-label="Account menu"
            title={user?.name || 'Account'}
          >
            {initials(user?.name)}
          </button>

          {menuOpen && (
            <div
              className="animate-scale-in scroll-area absolute right-0 top-[calc(100%+8px)] z-50 max-h-[calc(100dvh-5rem)] w-56 overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] border"
              style={{
                backgroundColor: 'var(--card)',
                borderColor: 'var(--border)',
                boxShadow: 'var(--shadow-lg)',
              }}
            >
              <div className="border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
                <div className="truncate text-[13px] font-semibold">{user?.name || 'Guest user'}</div>
                <div className="truncate text-[11.5px] text-subtle">{user?.email || 'Not signed in'}</div>
              </div>
              {passwordFormOpen ? (
                <div className="flex flex-col gap-2 px-4 py-3">
                  <div className="text-[13px] font-bold">Change password</div>
                  <PasswordField
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    aria-label="Current password"
                    className="input h-9"
                  />
                  <PasswordField
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="New password (min 6 characters)"
                    aria-label="New password"
                    className="input h-9"
                  />
                  <PasswordField
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Confirm new password"
                    aria-label="Confirm new password"
                    className="input h-9"
                  />
                  {passwordError && (
                    <p className="text-[12px] font-medium text-[var(--danger)]">{passwordError}</p>
                  )}
                  <div className="flex gap-2">
                    <button
                      onClick={handleChangePassword}
                      disabled={changeMyPassword.isPending}
                      className="btn btn-primary btn-sm flex-1"
                    >
                      {changeMyPassword.isPending ? 'Saving…' : 'Update password'}
                    </button>
                    <button onClick={() => setPasswordFormOpen(false)} className="btn btn-ghost btn-sm">
                      Back
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    onClick={() => setPasswordFormOpen(true)}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13px] font-medium transition-colors hover:bg-[var(--surface-2)]"
                  >
                    Change password
                  </button>
                  <button
                    onClick={() => { closeMenu(); logout.mutate(); }}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-[13px] font-medium transition-colors"
                    style={{ color: 'var(--danger)' }}
                    onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'var(--danger-soft)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    Sign out
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
