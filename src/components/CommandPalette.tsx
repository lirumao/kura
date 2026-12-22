import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, LayoutGrid, Package, RefreshCw, ScrollText, Search, Settings } from 'lucide-react';
import { AgentGlyph } from './AgentGlyph';
import type { KuraStore } from '../stores/useKuraStore';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  store,
}: {
  open: boolean;
  onClose: () => void;
  store: KuraStore;
}) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
      {
        id: 'nav-workspace',
        group: '导航',
        label: '前往工作台',
        icon: <LayoutGrid size={14} />,
        run: () => store.setSpace('workspace'),
      },
      {
        id: 'nav-vault',
        group: '导航',
        label: '前往资源仓库',
        icon: <Layers size={14} />,
        run: () => store.setSpace('vault'),
      },
      {
        id: 'nav-profiles',
        group: '导航',
        label: '前往配置套装',
        icon: <Package size={14} />,
        run: () => store.setSpace('profiles'),
      },
      {
        id: 'nav-history',
        group: '导航',
        label: '查看操作记录',
        icon: <ScrollText size={14} />,
        run: () => store.setSpace('history'),
      },
      {
        id: 'nav-settings',
        group: '导航',
        label: '打开设置',
        icon: <Settings size={14} />,
        run: () => store.setSpace('settings'),
      },
      {
        id: 'act-scan',
        group: '操作',
        label: '扫描本机 Skills 并导入',
        icon: <RefreshCw size={14} />,
        run: () => store.runDiscover(true),
      },
      {
        id: 'act-refresh',
        group: '操作',
        label: '立即与磁盘状态对账刷新',
        icon: <RefreshCw size={14} />,
        run: () => store.refresh().catch(() => {}),
      },
    ];

    for (const ag of store.agents) {
      list.push({
        id: `agent-${ag.name}`,
        group: '切换 Agent',
        label: ag.name,
        hint: ag.detected ? '已检测' : '未安装',
        icon: <AgentGlyph agent={ag.name} size={14} />,
        run: () => {
          store.setActiveAgent(ag.name);
          store.setSpace('workspace');
        },
      });
    }

    for (const sk of store.skills) {
      list.push({
        id: `skill-${sk.id}`,
        group: 'Skills',
        label: sk.name,
        hint: `≈${sk.residentTokens} tokens`,
        run: () => {
          store.setSpace('vault');
          store.openInspector(sk.id);
        },
      });
    }

    for (const p of store.presets) {
      list.push({
        id: `profile-${p.id}`,
        group: '配置套装',
        label: `查看套装：${p.name}`,
        hint: `${p.skillIds.length} Skills`,
        run: () => store.setSpace('profiles'),
      });
    }
    return list;
  }, [store]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return items.slice(0, 14);
    return items
      .filter((it) => `${it.group} ${it.label} ${it.hint ?? ''}`.toLowerCase().includes(term))
      .slice(0, 16);
  }, [items, q]);

  useEffect(() => {
    setIdx(0);
  }, [q]);

  if (!open) return null;

  const execute = (item: CommandItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] bg-black/30 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="全局命令面板"
        className="w-full max-w-[520px] rounded-[var(--radius-xl)] bg-[var(--background)] border border-[var(--border)] shadow-[0_14px_40px_rgba(0,0,0,0.16)] overflow-hidden kura-view-enter"
      >
        <div className="flex items-center gap-2.5 px-4 h-11 border-b border-[var(--divider)]">
          <Search size={14} className="text-[var(--text-tertiary)] shrink-0" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((v) => Math.min(filtered.length - 1, v + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((v) => Math.max(0, v - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[idx]);
              }
            }}
            placeholder="搜索页面、Agent、Skill 或快捷操作…"
            className="flex-1 bg-transparent text-[13px] text-[var(--text-primary)] focus:outline-none"
          />
          <kbd className="text-[11px] text-[var(--text-tertiary)] font-mono">ESC</kbd>
        </div>

        <div className="max-h-[340px] overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-[12.5px] text-[var(--text-tertiary)]">
              无匹配项
            </div>
          ) : (
            filtered.map((item, i) => (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => setIdx(i)}
                onClick={() => execute(item)}
                className={`w-full px-4 h-9 flex items-center gap-2.5 text-left text-[13px] cursor-pointer ${
                  i === idx
                    ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--hover)]'
                }`}
              >
                <span className="text-[var(--text-tertiary)] w-4 flex justify-center shrink-0">
                  {item.icon}
                </span>
                <span className="truncate flex-1 text-[var(--text-primary)]">{item.label}</span>
                {item.hint && (
                  <span className="text-[11.5px] text-[var(--text-tertiary)] tabular shrink-0">
                    {item.hint}
                  </span>
                )}
                <span className="text-[11px] text-[var(--text-tertiary)] w-16 text-right shrink-0">
                  {item.group}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
