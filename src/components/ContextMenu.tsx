import React, { useEffect } from 'react';
import { clsx } from 'clsx';

export interface ContextMenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export function ContextMenu({
  menu,
  onClose,
}: {
  menu: ContextMenuState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const maxX = typeof window !== 'undefined' ? window.innerWidth - 196 : menu.x;
  const maxY = typeof window !== 'undefined' ? window.innerHeight - 220 : menu.y;
  const left = Math.max(8, Math.min(menu.x, maxX));
  const top = Math.max(8, Math.min(menu.y, maxY));

  return (
    <div
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed z-50 w-[184px] py-1 rounded-[var(--radius-lg)] bg-[var(--background)] border border-[var(--border)] shadow-[0_8px_24px_rgba(0,0,0,0.12)] kura-view-enter"
    >
      {menu.items.map((item, idx) => (
        <React.Fragment key={idx}>
          {item.dividerBefore && <div className="my-1 h-px bg-[var(--divider)]" />}
          <button
            type="button"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className={clsx(
              'w-full px-3 h-7 text-left text-[12.5px] flex items-center transition-colors duration-75 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
              item.danger
                ? 'text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)]'
                : 'text-[var(--text-primary)] hover:bg-[var(--hover)]',
            )}
          >
            {item.label}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
}
