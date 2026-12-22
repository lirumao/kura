import React from 'react';
import {
  Layers,
  LayoutGrid,
  Package,
  ScrollText,
  Settings,
} from 'lucide-react';
import type { KuraStore } from '../stores/useKuraStore';
import type { NavSpace } from '../types/kura';

const PRIMARY_NAV: { id: NavSpace; label: string; Icon: React.FC<{ size?: number }> }[] = [
  { id: 'workspace', label: '工作台', Icon: LayoutGrid },
  { id: 'vault', label: '资源仓库', Icon: Layers },
  { id: 'profiles', label: '配置套装', Icon: Package },
];

const UTILITY_NAV: { id: NavSpace; label: string; Icon: React.FC<{ size?: number }> }[] = [
  { id: 'history', label: '操作记录', Icon: ScrollText },
  { id: 'settings', label: '设置', Icon: Settings },
];

export function Sidebar({ store }: { store: KuraStore }) {
  const {
    space,
    setSpace,
    openInspector,
    sidebarWidth,
    setSidebarWidth,
    skills,
    targets,
    depOf,
  } = store;

  const deployedSkillCount = skills.filter((s) =>
    targets.some((t) => depOf(s.id, t.id)?.state === 'enabled'),
  ).length;

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(startW + (ev.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderItem = ({
    id,
    label,
    Icon,
    badge,
  }: {
    id: NavSpace;
    label: string;
    Icon: React.FC<{ size?: number }>;
    badge?: number;
  }) => {
    const active = space === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => {
          setSpace(id);
          if (id !== 'vault' && id !== 'workspace') openInspector(null);
        }}
        className={`w-full h-[36px] px-2.5 rounded-[var(--radius-md)] flex items-center gap-2.5 text-[13px] text-left transition-colors duration-75 cursor-pointer ${
          active
            ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)]'
        }`}
      >
        <Icon size={15} />
        <span className="truncate flex-1">{label}</span>
        {badge !== undefined && badge > 0 && (
          <span
            className={`text-[11.5px] tabular ${
              active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'
            }`}
          >
            {badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      style={{ width: sidebarWidth }}
      className="relative shrink-0 h-full bg-[var(--sidebar)] border-r border-[var(--border)] flex flex-col px-2.5 py-3 select-none"
    >
      {/* Primary 3 spaces */}
      <nav aria-label="主导航" className="space-y-0.5">
        {PRIMARY_NAV.map((item) =>
          renderItem({
            ...item,
            badge: item.id === 'vault' ? skills.length : undefined,
          }),
        )}
      </nav>

      {/* Bottom utility nav & quiet vault indicator */}
      <div className="mt-auto pt-3 border-t border-[var(--divider)] space-y-0.5">
        {UTILITY_NAV.map((item) => renderItem(item))}

        <div className="mt-2 px-2.5 pt-2 text-[11px] text-[var(--text-tertiary)] flex items-center justify-between">
          <span className="truncate">仓库 {skills.length}</span>
          <span className="tabular shrink-0">已启用 {deployedSkillCount}</span>
        </div>
      </div>

      {/* Resizable edge */}
      <div
        onMouseDown={startResize}
        title="拖动调整侧边栏宽度"
        className="absolute right-0 top-0 bottom-0 w-1.5 translate-x-1/2 cursor-col-resize hover:bg-[var(--accent)]/30 transition-colors z-10"
      />
    </aside>
  );
}
