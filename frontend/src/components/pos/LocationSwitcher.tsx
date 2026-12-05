'use client';
import { useEffect, useState } from 'react';
import { IconStore, IconAlertTriangle, IconLock } from '@/components/ui/Icons';
import { useActiveBranch } from '@/lib/hooks';
import { useAuthStore } from '@/store/authStore';
import { authApi } from '@/lib/api/auth';

const selectCls =
  "w-full h-9 pl-8 pr-8 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] font-semibold outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all appearance-none cursor-pointer bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

interface LocationSwitcherProps {
  /** Switching mid-sale would re-validate the cart against a different shelf. */
  locked?: boolean;
}

/**
 * The login/getMe payload carries the assigned branch and fresh permissions.
 * (The shared User type does not declare branchId yet, hence the local
 * extension — the field is present at runtime from the backend.)
 */
interface UserWithBranch {
  branchId?: string | null;
  permissions?: string[];
}

/**
 * Chooses which location the terminal is selling from.
 *
 * This is not a filter. It decides which branch's stock a sale draws from, so
 * it is shown with the same weight as the search box rather than buried in a
 * settings page.
 *
 * Location lock: without the `pos:any-branch` permission the switcher is
 * pinned to the branch on the signed-in user's staff record (head office
 * when none is assigned, matching the server rule) and disabled with an
 * explanation. This mirrors the server-side check in createOrder — the UI
 * lock is for clarity, the API check is the enforcement.
 */
export function LocationSwitcher({ locked = false }: LocationSwitcherProps) {
  const { activeBranch, branches, setActiveBranchId } = useActiveBranch();
  const user = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const [profileChecked, setProfileChecked] = useState(false);

  const profile = (user ?? {}) as UserWithBranch;
  const canSellAnywhere = (profile.permissions ?? []).includes('pos:any-branch');
  const restricted = Boolean(user) && !canSellAnywhere;
  const headOffice = branches.find((branch) => branch.type === 'head_office');
  const assignedBranchId = profile.branchId ?? headOffice?.id ?? null;
  const assignedBranch = branches.find((branch) => branch.id === assignedBranchId);

  // Sessions persisted before branch assignment was exposed have no
  // branchId (and a stale permission snapshot). Refresh the profile once
  // so the lock pins to the real assigned branch instead of guessing HQ.
  useEffect(() => {
    if (!user) return;
    if (profile.branchId !== undefined) {
      setProfileChecked(true);
      return;
    }
    let cancelled = false;
    authApi
      .getMe()
      .then(({ user: fresh }) => {
        if (!cancelled) setUser(fresh);
      })
      .catch(() => {
        // Offline/expired: the interceptor handles expiry; the lock falls
        // back to head office below and the server still enforces.
      })
      .finally(() => {
        if (!cancelled) setProfileChecked(true);
      });
    return () => {
      cancelled = true;
    };
    // profile.branchId is read for the guard; re-running when it appears is
    // exactly the convergence we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, profile.branchId, setUser]);

  // Pin a restricted user to their assigned branch, overriding any
  // persisted choice from a previous (possibly manager) session on this
  // till. Wait until the profile is known so we do not flash-force HQ.
  useEffect(() => {
    if (!restricted || !profileChecked || !assignedBranch) return;
    if (activeBranch?.id !== assignedBranch.id) {
      setActiveBranchId(assignedBranch.id);
    }
  }, [restricted, profileChecked, assignedBranch, activeBranch?.id, setActiveBranchId]);

  if (branches.length === 0) return null;

  const branchLocked = restricted && profileChecked;
  const disabled = locked || branchLocked;

  return (
    <div className="flex items-center gap-2">
      <div className="relative flex-shrink-0">
        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
          <IconStore size={14} />
        </span>
        <select
          className={selectCls}
          style={{ width: `${Math.max(11, Math.min(26, (activeBranch?.name.length ?? 10) + 4))}ch` }}
          value={activeBranch?.id ?? ''}
          disabled={disabled}
          onChange={(e) => setActiveBranchId(e.target.value)}
          aria-label="Selling location"
          title={
            branchLocked
              ? `Locked to your assigned branch${assignedBranch ? ` (${assignedBranch.name})` : ''} — ask a manager if you need to sell elsewhere`
              : locked
                ? 'Clear the cart before switching location'
                : 'Selling location'
          }
        >
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
              {branch.type === 'head_office' ? ' (HQ)' : ''}
            </option>
          ))}
        </select>
      </div>

      {activeBranch?.type === 'head_office' && (
        <span className="hidden lg:inline-flex px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-400 text-[10px] font-bold whitespace-nowrap">
          Headquarters
        </span>
      )}

      {branchLocked && (
        <span className="hidden lg:flex items-center gap-1 text-[11px] text-subtle whitespace-nowrap">
          <IconLock size={12} /> Your assigned branch
        </span>
      )}

      {locked && !branchLocked && (
        <span className="hidden lg:flex items-center gap-1 text-[11px] text-[var(--warning)] whitespace-nowrap">
          <IconAlertTriangle size={12} /> Clear the cart to switch
        </span>
      )}
    </div>
  );
}
