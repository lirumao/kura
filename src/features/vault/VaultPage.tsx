import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  FolderOpen,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { ContextMenu, type ContextMenuState } from '../../components/ContextMenu';
import {
  Button,
  Checkbox,
  StatusTag,
  formatDateShort,
  formatExact,
} from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';
import type { SkillRecord } from '../../types/kura';

type VaultFilter = 'all' | 'deployed' | 'archived' | 'favorite' | 'flagged';
type VaultSort = 'name' | 'tokens' | 'updated' | 'status';

export function VaultPage({ store }: { store: KuraStore }) {
  const {
    skills,
    targets,
    depOf,
    inspectedSkill,
    openInspector,
    runDiscover,
    batchToggle,
    deleteSkill,
    updateSkillMeta,
    seedDemo,
    api,
    showToast,
  } = store;

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<VaultFilter>('all');
  const [sortBy, setSortBy] = useState<VaultSort>('status');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchTarget, setBatchTarget] = useState('shared-agents');
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const enabledTargetsOf = (sk: SkillRecord) =>
    targets.filter((t) => depOf(sk.id, t.id)?.state === 'enabled');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = skills.filter((s) => {
      if (
        q &&
        !`${s.name} ${s.description} ${s.tags.join(' ')} ${s.notes} ${s.source}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      const onCount = enabledTargetsOf(s).length;
      if (filter === 'deployed') return onCount > 0;
      if (filter === 'archived') return onCount === 0;
      if (filter === 'favorite') return s.favorite;
      if (filter === 'flagged') return s.health.length > 0 || !s.managed;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'tokens') return b.residentTokens - a.residentTokens;
      if (sortBy === 'updated') return (b.updatedAt || '').localeCompare(a.updatedAt || '');
      if (sortBy === 'status') {
        const diff = enabledTargetsOf(b).length - enabledTargetsOf(a).length;
        if (diff !== 0) return diff;
      }
      return a.name.localeCompare(b.name);
    });
  }, [skills, query, filter, sortBy, targets, depOf]);

  // Ctrl+F focuses search; ArrowUp/ArrowDown switches inspected resource in Vault
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (filtered.length === 0) return;
        e.preventDefault();
        const curIdx = inspectedSkill
          ? filtered.findIndex((s) => s.id === inspectedSkill.id)
          : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(filtered.length - 1, curIdx + 1)
            : Math.max(0, curIdx - 1);
        openInspector(filtered[nextIdx].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filtered, inspectedSkill, openInspector]);

  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const allSelected =
    filtered.length > 0 && filtered.every((s) => selectedIds.has(s.id));

  const runBatchDeploy = async (want: boolean) => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    await batchToggle(
      ids.map((skillId) => ({ skillId, targetId: batchTarget, want })),
    );
    setSelectedIds(new Set());
  };

  const runBatchDisableAll = async () => {
    const items: { skillId: string; targetId: string; want: boolean }[] = [];
    for (const id of selectedIds) {
      const sk = skills.find((s) => s.id === id);
      if (!sk || !sk.managed) continue;
      for (const t of enabledTargetsOf(sk)) {
        if (!t.readonly) items.push({ skillId: sk.id, targetId: t.id, want: false });
      }
    }
    if (items.length === 0) {
      showToast('所选资源均未部署', { tone: 'info' });
      return;
    }
    await batchToggle(items);
    setSelectedIds(new Set());
  };

  const writableTargets = targets.filter((t) => !t.readonly);

  return (
    <div className="h-full flex flex-col min-h-0 kura-view-enter">
      {/* Toolbar */}
      <div className="h-[61px] px-6 border-b border-[var(--divider)] flex items-center gap-2.5 shrink-0 bg-[var(--background)]">
        <div className="relative flex-1 max-w-[320px]">
          <Search
            size={13}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
          />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 Skill 或标签 (Ctrl+F)"
            className="w-full h-8 pl-8 pr-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="inline-flex items-center p-0.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] shrink-0">
          {(
            [
              ['all', '全部'],
              ['deployed', '已部署'],
              ['archived', '未部署'],
              ['favorite', '收藏'],
              ['flagged', '需关注'],
            ] as [VaultFilter, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`h-6 px-2 rounded-[4px] text-[12px] cursor-pointer ${
                filter === id
                  ? 'bg-[var(--background)] text-[var(--text-primary)] font-medium'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          <div className="inline-flex items-center gap-1 h-8 px-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--background)] text-[12px] text-[var(--text-secondary)]">
            <ArrowUpDown size={12} className="text-[var(--text-tertiary)]" />
            <select
              aria-label="排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as VaultSort)}
              className="bg-transparent text-[var(--text-primary)] focus:outline-none cursor-pointer"
            >
              <option value="status">按部署状态</option>
              <option value="tokens">按 Token 占用</option>
              <option value="updated">按更新时间</option>
              <option value="name">按名称</option>
            </select>
          </div>

          <Button variant="primary" onClick={() => runDiscover(true)}>
            <RefreshCw size={13} />
            扫描导入
          </Button>
        </div>
      </div>

      {/* Compact table header — exact same horizontal column alignment as rows */}
      <div className="px-6 h-8 border-b border-[var(--divider)] bg-[var(--surface)] flex items-center gap-3 text-[11.5px] text-[var(--text-tertiary)] shrink-0">
        <Checkbox
          checked={allSelected}
          ariaLabel="全选"
          onChange={(checked) =>
            setSelectedIds(checked ? new Set(filtered.map((s) => s.id)) : new Set())
          }
        />
        <span className="flex-1 min-w-0">Skill</span>
        <span className="w-[170px] hidden lg:block">部署状态</span>
        <span className="w-[96px] text-right hidden md:block">更新时间</span>
        <span className="w-[72px] text-right">常驻</span>
      </div>

      {/* Compact 49px list */}
      <div className="flex-1 overflow-y-auto px-4 divide-y divide-[var(--divider)] min-h-0">
        {skills.length === 0 ? (
          <div className="py-16 text-center space-y-3">
            <p className="text-[14px] font-medium text-[var(--text-primary)]">
              仓库里还没有 Skill
            </p>
            <p className="text-[12.5px] text-[var(--text-secondary)]">
              扫描这台电脑上各 Agent 的目录安全接管，或载入示例数据熟悉工作流。
            </p>
            <div className="flex items-center justify-center gap-2 pt-2">
              <Button variant="primary" onClick={() => runDiscover(true)}>
                扫描导入
              </Button>
              <Button variant="secondary" onClick={() => seedDemo()}>
                载入示例
              </Button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
            没有符合筛选条件的 Skill。
          </div>
        ) : (
          filtered.map((s) => {
            const onTargets = enabledTargetsOf(s);
            const active = inspectedSkill?.id === s.id;
            const checked = selectedIds.has(s.id);

            return (
              <div
                key={s.id}
                onClick={() => openInspector(s.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtxMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: '在右侧检视面板打开', onSelect: () => openInspector(s.id) },
                      {
                        label: s.favorite ? '取消收藏' : '标记收藏',
                        onSelect: () =>
                          updateSkillMeta({ skillId: s.id, favorite: !s.favorite }).catch(() => {}),
                      },
                      {
                        label: '打开本地文件夹',
                        dividerBefore: true,
                        onSelect: () =>
                          api
                            .openFolder(s.vaultPath)
                            .catch((err) => showToast(String(err), { tone: 'error' })),
                      },
                      {
                        label: '移入仓库回收站',
                        danger: true,
                        dividerBefore: true,
                        onSelect: () => deleteSkill(s.id),
                      },
                    ],
                  });
                }}
                className={`h-[49px] px-2 rounded-[var(--radius-md)] flex items-center gap-3 cursor-pointer transition-colors duration-75 ${
                  active ? 'bg-[var(--accent-soft)]/60' : 'hover:bg-[var(--hover)]'
                }`}
              >
                <Checkbox
                  checked={checked}
                  ariaLabel={`选择 ${s.name}`}
                  onChange={(v) => toggleSelect(s.id, v)}
                />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {s.favorite && (
                      <Star
                        size={12}
                        className="fill-[var(--warning)] text-[var(--warning)] shrink-0"
                      />
                    )}
                    <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                      {s.name}
                    </span>
                    {!s.managed && <StatusTag tone="neutral">仅索引</StatusTag>}
                    {s.health.length > 0 && (
                      <span
                        title={s.health.join('；')}
                        className="text-[var(--warning)] shrink-0"
                      >
                        <AlertTriangle size={12} />
                      </span>
                    )}
                    {s.tags.slice(0, 2).map((tag) => (
                      <span
                        key={tag}
                        className="px-1.5 h-[18px] inline-flex items-center rounded-[var(--radius-sm)] bg-[var(--surface)] border border-[var(--border)] text-[10.5px] text-[var(--text-tertiary)] shrink-0"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)] truncate">
                    {s.description || '无描述'}
                  </p>
                </div>

                <div className="w-[170px] hidden lg:flex items-center gap-1.5 min-w-0">
                  {onTargets.length === 0 ? (
                    <span className="text-[12px] text-[var(--text-tertiary)]">仓库收藏中</span>
                  ) : (
                    <span className="text-[12px] text-[var(--text-secondary)] truncate">
                      已部署 {onTargets.length} 处 · {onTargets[0].label}
                    </span>
                  )}
                </div>

                <span className="w-[96px] text-right text-[11.5px] text-[var(--text-tertiary)] tabular hidden md:block shrink-0">
                  {formatDateShort(s.updatedAt)}
                </span>

                <span className="w-[72px] text-right text-[12.5px] tabular text-[var(--text-secondary)] shrink-0">
                  ≈{formatExact(s.residentTokens)}
                </span>
              </div>
            );
          })
        )}
      </div>

      {/* Contextual multi-select batch bar */}
      {selectedIds.size > 0 && (
        <div className="px-6 py-2.5 border-t border-[var(--border)] bg-[var(--surface)] flex items-center gap-2.5 flex-wrap shrink-0">
          <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
            已选 {selectedIds.size} 项
          </span>
          <select
            aria-label="批量部署目标"
            value={batchTarget}
            onChange={(e) => setBatchTarget(e.target.value)}
            className="h-7 px-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--background)] text-[12px] text-[var(--text-primary)]"
          >
            {writableTargets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <Button size="sm" variant="primary" onClick={() => runBatchDeploy(true)}>
            批量启用
          </Button>
          <Button size="sm" variant="secondary" onClick={runBatchDisableAll}>
            全部停用回仓库
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const first = skills.find((s) => selectedIds.has(s.id));
              if (first) api.openFolder(first.vaultPath).catch(() => {});
            }}
          >
            <FolderOpen size={12} />
            打开目录
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-[var(--text-secondary)]"
            onClick={() => setSelectedIds(new Set())}
          >
            取消选择
          </Button>
        </div>
      )}

      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </div>
  );
}
