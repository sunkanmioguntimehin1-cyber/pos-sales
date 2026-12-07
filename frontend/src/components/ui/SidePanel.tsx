'use client';
import { useEffect, useCallback, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons';
import { useScrollLock } from './useScrollLock';
import { useIsClient } from './useIsClient';

interface SidePanelProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}

export function SidePanel({ isOpen, onClose, title, children, footer, width = '480px' }: SidePanelProps) {
  // Attach to document.body after hydration: a `position: fixed` panel
  // rendered under an animated (transformed) page wrapper is confined to
  // that wrapper instead of the viewport, clipping it and breaking its
  // internal scroll.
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

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="animate-fade-in absolute inset-0 backdrop-blur-sm"
        style={{ backgroundColor: 'var(--overlay)' }}
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        // dvh (not h-full/100vh) so footer stays above mobile browser chrome.
        className="animate-slide-in-right relative flex h-dvh max-h-dvh w-full flex-col overflow-hidden border-l"
        style={{ maxWidth: width, backgroundColor: 'var(--surface)', borderColor: 'var(--border)', boxShadow: 'var(--shadow-lg)' }}
      >
        <div
          className="flex flex-shrink-0 items-center justify-between gap-3 border-b px-5 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]"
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
