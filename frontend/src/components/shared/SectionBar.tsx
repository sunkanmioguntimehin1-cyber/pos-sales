'use client';
import type { ReactNode } from 'react';

/**
 * Pale-blue ERP section header bar (iVendNext-style). Uses the design
 * system's `.section-bar` / `.section-bar-title` classes with token-based
 * fallbacks so it also reads correctly in the dark and gold themes.
 */
export function SectionBar({
  title,
  action,
  className = '',
}: {
  title: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`section-bar ${className}`}
    >
      <span className="section-bar-title">
        {title}
      </span>
      {action}
    </div>
  );
}

/** Shared small grey form label class (design-system `.form-label` + fallback). */
export const formLabelCls = 'form-label';
