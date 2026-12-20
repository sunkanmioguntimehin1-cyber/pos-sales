'use client';
import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { IconEye, IconEyeOff } from '@/components/ui/Icons';

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /**
   * Accessible name for the toggle, e.g. "password" or "passcode" — the
   * button reads "Show password" / "Hide passcode".
   */
  toggleLabel?: string;
  /**
   * Optional icon rendered inside the left edge of the field. Callers that
   * use one keep `pl-10` in their className, as before.
   */
  leftIcon?: ReactNode;
}

/**
 * Shared masked input for login passwords and POS passcodes, with an
 * eye-icon show/hide toggle. Masked by default; the value is only revealed
 * while the toggle is on, and the toggle never prefills anything — the field
 * always starts with whatever value the caller passes (empty for every
 * passcode entry in this app). Forwards its ref so react-hook-form
 * Controllers can register it exactly like a plain <input>.
 */
export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField({ toggleLabel = 'password', leftIcon, className = '', style, ...inputProps }, ref) {
    const [show, setShow] = useState(false);
    return (
      <div className="relative w-full">
        {leftIcon ? (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle">
            {leftIcon}
          </span>
        ) : null}
        <input
          {...inputProps}
          ref={ref}
          type={show ? 'text' : 'password'}
          className={className}
          // Inline so it always wins over a caller's px-* class: the eye
          // button sits on top of the field's right edge.
          style={{ ...style, paddingRight: '2.5rem' }}
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle transition-colors hover:text-[var(--text)]"
          aria-label={show ? `Hide ${toggleLabel}` : `Show ${toggleLabel}`}
          aria-pressed={show}
          tabIndex={-1}
        >
          {show ? <IconEyeOff size={15} /> : <IconEye size={15} />}
        </button>
      </div>
    );
  }
);
