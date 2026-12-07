'use client';
import { useEffect } from 'react';

/**
 * Reference-counted body scroll lock shared by Modal and SidePanel.
 * Nested popups (e.g. Add Customer over the POS, a panel over a modal)
 * must not unlock page scrolling when only the inner one closes, and the
 * page's original overflow value is restored once the last popup closes.
 */
let lockCount = 0;
let previousOverflow = '';

export function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (lockCount === 0) {
      previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    lockCount += 1;
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.body.style.overflow = previousOverflow;
      }
    };
  }, [active]);
}
