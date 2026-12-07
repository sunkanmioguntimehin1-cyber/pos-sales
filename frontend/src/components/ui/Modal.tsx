'use client';
import { useEffect, useCallback, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons';
import { useScrollLock } from './useScrollLock';
import { useIsClient } from './useIsClient';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'md' | 'lg' | 'xl';
}

const widthClasses = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
};

export function Modal({ isOpen, onClose, title, children, footer, width = 'md' }: ModalProps) {
  // Portals resolve after hydration so the dialog is attached to
  // document.body instead of the screen subtree. Rendering under the page
  // content (the Shell animates it with `transform`, which becomes the
  // containing block for `position: fixed`) made the overlay size to the
  // page content rather than the viewport, clipping the dialog and breaking
  // its scroll area.
  const isClient = useIsClient();

  const handleEscape = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
  }, [onClose]);

  useScrollLock(isOpen);

  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, handleEscape]);

  if (!isOpen || !isClient) return null;

  // Overlay scrolls as a last resort so the dialog top is never clipped
  // by flex centring on short viewports (small laptop, landscape phone, zoom).
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto overscroll-contain p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4 sm:pt-[max(1rem,env(safe-area-inset-top))] sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div
        className="animate-fade-in fixed inset-0 backdrop-blur-sm"
        style={{ backgroundColor: 'var(--overlay)' }}
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        // Column capped at dynamic viewport height: header/footer keep their
        // natural height, only the body scrolls. dvh (not vh) so mobile
        // browser chrome never hides the footer actions.
        className={`animate-scale-in relative my-auto flex max-h-[calc(100dvh-1.5rem)] w-full flex-col overflow-hidden rounded-[var(--radius-xl)] border sm:max-h-[calc(100dvh-2rem)] ${widthClasses[width]}`}
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}
      >
        <div
          className="flex flex-shrink-0 items-center justify-between gap-3 border-b px-5 py-3"
          style={{
            borderColor: 'var(--section-bar-border)',
            backgroundColor: 'var(--section-bar-bg)',
          }}
        >
          <h2 className="min-w-0 break-words text-[14px] font-semibold tracking-tight" style={{ color: 'var(--section-bar-text)' }}>
            {title}
          </h2>
          <button onClick={onClose} className="icon-btn icon-btn-sm flex-shrink-0" aria-label="Close">
            <IconX size={16} />
          </button>
        </div>
        <div className="scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5">
          {children}
        </div>
        {footer && (
          <div
            className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-2)' }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
