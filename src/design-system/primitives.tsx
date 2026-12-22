import React, { useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';

export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return sign + (abs / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  }
  if (abs >= 1_000) {
    return sign + (abs / 1_000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return sign + String(Math.round(abs));
}

export function formatExact(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function formatDateShort(iso?: string): string {
  if (!iso) return '未知';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知';
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const pad = (x: number) => String(x).padStart(2, '0');
  return sameYear
    ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Smooth continuous number interpolation respecting prefers-reduced-motion */
export function AnimatedNumber({
  value,
  format = formatExact,
}: {
  value: number;
  format?: (n: number) => string;
}) {
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    const start = prevRef.current;
    const end = value;
    prevRef.current = end;
    if (start === end) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setDisplay(end);
      return;
    }

    const duration = 220;
    const t0 = performance.now();
    let raf = 0;

    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      // easeOutCubic
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(start + (end - start) * eased);
      if (p < 1) {
        raf = requestAnimationFrame(step);
      } else {
        setDisplay(end);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return <span className="tabular">{format(display)}</span>;
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'icon';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 font-medium transition-colors duration-100 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0',
        size === 'sm' && 'h-7 px-2.5 text-[12px] rounded-[var(--radius-md)]',
        size === 'md' && 'h-8 px-3 text-[13px] rounded-[var(--radius-md)]',
        size === 'icon' && 'h-7 w-7 rounded-[var(--radius-md)]',
        variant === 'primary' &&
          'bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]',
        variant === 'secondary' &&
          'bg-[var(--background)] text-[var(--text-primary)] border border-[var(--border)] hover:bg-[var(--hover)]',
        variant === 'ghost' &&
          'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)]',
        variant === 'danger' &&
          'bg-[var(--danger)] text-white hover:opacity-90',
        className,
      )}
      {...props}
    />
  );
}

export interface SwitchProps {
  checked: boolean;
  pending?: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel?: string;
}

export function Switch({
  checked,
  pending,
  disabled,
  onCheckedChange,
  ariaLabel,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled || pending}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled && !pending) onCheckedChange(!checked);
      }}
      className={clsx(
        'relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border transition-colors duration-100 cursor-pointer disabled:cursor-not-allowed',
        checked
          ? 'bg-[var(--accent)] border-[var(--accent)]'
          : 'bg-[var(--divider)] border-[var(--border)]',
        pending && 'opacity-70',
        disabled && !pending && 'opacity-40',
      )}
    >
      <span
        className={clsx(
          'kura-switch-thumb block h-[14px] w-[14px] rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.16)]',
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]',
        )}
      />
    </button>
  );
}

export function Checkbox({
  checked,
  disabled,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={clsx(
        'h-4 w-4 rounded-[4px] border flex items-center justify-center shrink-0 transition-colors duration-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
        checked
          ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
          : 'bg-[var(--background)] border-[var(--border)] hover:border-[var(--text-tertiary)]',
      )}
    >
      {checked && (
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
          <path
            d="M2.5 6.2L5 8.6L9.5 3.4"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}

export function StatusTag({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
  children: React.ReactNode;
}) {
  return (
    <span
      className={clsx(
        'inline-flex items-center px-1.5 h-[20px] rounded-[var(--radius-sm)] text-[11px] font-medium whitespace-nowrap shrink-0',
        tone === 'neutral' && 'bg-[var(--surface)] text-[var(--text-secondary)] border border-[var(--border)]',
        tone === 'accent' && 'bg-[var(--accent-soft)] text-[var(--accent)]',
        tone === 'success' && 'bg-[color-mix(in_srgb,var(--success)_14%,transparent)] text-[var(--success)]',
        tone === 'warning' && 'bg-[color-mix(in_srgb,var(--warning)_14%,transparent)] text-[var(--warning)]',
        tone === 'danger' && 'bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] text-[var(--danger)]',
      )}
    >
      {children}
    </span>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  width = 'max-w-[560px]',
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  width?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={clsx(
          'w-full bg-[var(--background)] border border-[var(--border)] rounded-[var(--radius-xl)] shadow-[0_12px_36px_rgba(0,0,0,0.14)] flex flex-col max-h-[84vh] overflow-hidden kura-view-enter',
          width,
        )}
      >
        <div className="px-5 py-4 border-b border-[var(--divider)] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)] leading-snug">
              {title}
            </h2>
            {subtitle && (
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">{subtitle}</p>
            )}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </Button>
        </div>
        <div className="p-5 overflow-y-auto flex-1 min-h-0">{children}</div>
        {footer && (
          <div className="px-5 py-3.5 border-t border-[var(--divider)] bg-[var(--surface)] flex items-center justify-end gap-2 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
