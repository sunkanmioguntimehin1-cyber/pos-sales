'use client';
import { useState } from 'react';
import { useStore } from '@/lib/hooks';
import { useAuthStore } from '@/store/authStore';

/**
 * One-time, dismissible warning shown in Settings and on the Dashboard
 * when the store's SAVED tax setting has "selling prices include tax"
 * switched OFF. It never flips the setting itself — it only says plainly
 * that prices do not include tax and points at the toggle.
 *
 * Dismissal is per user, in localStorage (`tax-banner-dismissed:<userId>`):
 * one admin dismissing it does not hide it from another admin. It stays
 * dismissed for that user until their browser storage is cleared — even if
 * the setting is later switched on and back off again, that user has
 * already seen the warning and chosen to hide it.
 *
 * Only renders for admin-level viewers (the caller gates it): staff who
 * cannot open Settings must never see a banner pointing them at a toggle
 * they cannot touch.
 */
export function TaxIncludedBanner({ onReviewTaxSettings }: { onReviewTaxSettings: () => void }) {
  const { data: store } = useStore();
  const userId = useAuthStore((state) => state.user?.id);
  const storageKey = `tax-banner-dismissed:${userId ?? 'anonymous'}`;
  // Lazy initialiser, same pattern as StaffScreen's branch filter: on the
  // server `window` does not exist, so the read throws and falls back to
  // "not dismissed" (the banner renders, then hydrates to the stored
  // value on the client).
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });

  // Only when the saved setting is explicitly OFF. A missing value (a
  // store seeded before this setting existed) shows nothing — the fresh-DB
  // default is owned elsewhere, and this banner must not nag about a value
  // nobody saved.
  const includedInPrice = store?.settings?.tax?.includedInPrice;
  if (includedInPrice !== false || dismissed) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(storageKey, '1');
    } catch {
      // Private mode / blocked storage: dismissal just doesn't persist.
    }
    setDismissed(true);
  };

  return (
    <div
      className="flex items-start gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-3"
      role="alert"
    >
      <span className="mt-0.5 text-[16px] leading-none" aria-hidden="true">⚠️</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-bold text-[var(--text)]">
          Selling prices do NOT include tax — check this is what you want
        </p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
          Your tax setting is off, so a normal sale charges no tax unless the POS tax toggle
          is switched on. If your prices are meant to include tax, turn it on in Tax Settings.
        </p>
        <button
          onClick={onReviewTaxSettings}
          className="mt-2 text-[12px] font-semibold text-[var(--primary)] hover:underline"
        >
          Review Tax Settings →
        </button>
      </div>
      <button
        onClick={dismiss}
        className="flex-shrink-0 rounded-md px-2 py-1 text-[11px] font-semibold text-muted hover:text-[var(--text)] hover:bg-[var(--surface-2)]"
        title="Dismiss this warning"
      >
        Dismiss
      </button>
    </div>
  );
}
