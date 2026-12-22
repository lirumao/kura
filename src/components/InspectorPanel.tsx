import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  FolderOpen,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  StatusTag,
  Switch,
  formatBytes,
  formatDateShort,
  formatExact,
} from '../design-system/primitives';
import { MarkdownView } from './MarkdownView';
import type { KuraStore } from '../stores/useKuraStore';

export function InspectorPanel({ store }: { store: KuraStore }) {
  const {
    inspectedSkill,
    detail,
    detailLoading,
    openInspector,
    inspectorWidth,
    setInspectorWidth,
    targets,
    depOf,
    pendingOps,
    isSkillEnabledOnTarget,
    toggleSkill,
    updateSkillMeta,
    deleteSkill,
    api,
    showToast,
  } = store;

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [showAllTargets, setShowAllTargets] = useState(false);
  const [showFiles, setShowFiles] = useState(false);

  // Reset per-resource transient state immediately when switching skills!
  useEffect(() => {
    setConfirmDelete(false);
    setShowMarkdown(false);
    setShowFiles(false);
    setTagInput('');
    setNotesDraft(inspectedSkill?.notes ?? '');
  }, [inspectedSkill?.id]);

  // Escape closes Inspector
  useEffect(() => {
    if (!inspectedSkill) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        openInspector(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedSkill, openInspector]);

  if (!inspectedSkill) return null;

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = inspectorWidth;
    const onMove = (ev: MouseEvent) => {
      setInspectorWidth(startW + (startX - ev.clientX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const addTag = () => {
    const clean = tagInput.trim();
    if (!clean) return;
    if (!inspectedSkill.tags.includes(clean)) {
      updateSkillMeta({
        skillId: inspectedSkill.id,
        tags: [...inspectedSkill.tags, clean],
      }).catch(() => {});
    }
    setTagInput('');
  };

  const removeTag = (tag: string) => {
    updateSkillMeta({
      skillId: inspectedSkill.id,
      tags: inspectedSkill.tags.filter((t) => t !== tag),
    }).catch(() => {});
  };

  const saveNotes = () => {
    if (notesDraft !== inspectedSkill.notes) {
      updateSkillMeta({ skillId: inspectedSkill.id, notes: notesDraft }).catch(() => {});
    }
  };

  const primaryTargets = targets.filter((t) => {
    const st = depOf(inspectedSkill.id, t.id)?.state;
    return (
      st === 'enabled' ||
      st === 'external' ||
      st === 'broken' ||
      st === 'conflict' ||
      t.id === 'shared-agents' ||
      t.id === 'claude'
    );
  });
  const secondaryTargets = targets.filter(
    (t) => !primaryTargets.some((p) => p.id === t.id),
  );

  const sharedDep = depOf(inspectedSkill.id, 'shared-agents');
  const sharedTarget = targets.find((t) => t.id === 'shared-agents');

  return (
    <aside
      style={{ width: inspectorWidth }}
      className="relative shrink-0 h-full border-l border-[var(--border)] bg-[var(--background)] flex flex-col min-h-0"
    >
      {/* Drag resize handle */}
      <div
        onMouseDown={startResize}
        title="拖动调整面板宽度"
        className="absolute left-0 top-0 bottom-0 w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-[var(--accent)]/35 transition-colors z-10"
      />

      {/* Header */}
      <div className="px-5 pt-4 pb-3 border-b border-[var(--divider)] flex items-start gap-2 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)] truncate">
              {inspectedSkill.name}
            </h2>
            {!inspectedSkill.managed && <StatusTag tone="warning">仅索引</StatusTag>}
          </div>
          <p className="text-[12px] text-[var(--text-secondary)] mt-1 leading-relaxed">
            {inspectedSkill.description || '无描述'}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={inspectedSkill.favorite ? '取消收藏' : '收藏'}
          onClick={() =>
            updateSkillMeta({
              skillId: inspectedSkill.id,
              favorite: !inspectedSkill.favorite,
            }).catch(() => {})
          }
        >
          <Star
            size={14}
            className={
              inspectedSkill.favorite
                ? 'fill-[var(--warning)] text-[var(--warning)]'
                : 'text-[var(--text-tertiary)]'
            }
          />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="关闭检视面板"
          onClick={() => openInspector(null)}
        >
          <X size={14} />
        </Button>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 min-h-0">
        {/* Metrics strip */}
        <div className="grid grid-cols-3 border-y border-[var(--divider)] py-2.5">
          <div>
            <div className="text-[15px] font-medium tabular text-[var(--text-primary)]">
              ≈{formatExact(inspectedSkill.residentTokens)}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)] mt-0.5">常驻 tokens</div>
          </div>
          <div className="border-l border-[var(--divider)] pl-3">
            <div className="text-[15px] font-medium tabular text-[var(--text-primary)]">
              ≈{formatExact(inspectedSkill.bodyTokens)}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)] mt-0.5">按需正文</div>
          </div>
          <div className="border-l border-[var(--divider)] pl-3">
            <div className="text-[15px] font-medium tabular text-[var(--text-primary)]">
              {inspectedSkill.fileCount}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)] mt-0.5">
              {formatBytes(inspectedSkill.sizeBytes)}
            </div>
          </div>
        </div>

        {/* Health diagnostics */}
        {inspectedSkill.health.length > 0 && (
          <div className="rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] px-3 py-2.5 space-y-1">
            {inspectedSkill.health.map((h) => (
              <div
                key={h}
                className="flex items-start gap-2 text-[12px] text-[var(--warning)]"
              >
                <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                <span>{h}</span>
              </div>
            ))}
          </div>
        )}

        {/* Deployment targets */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-[12px] font-medium text-[var(--text-secondary)]">
              跨 Agent 部署
            </h3>
            {sharedDep?.state === 'enabled' && sharedTarget && (
              <span className="text-[11px] text-[var(--accent)]">
                共享目录影响 {sharedTarget.agents.length} 个 Agent
              </span>
            )}
          </div>

          {sharedDep?.state === 'enabled' && sharedTarget && (
            <div className="mb-2.5 px-2.5 py-2 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[11.5px] text-[var(--text-secondary)]">
              共享目录 <code className="font-mono">.agents/skills</code> 已启用，同时作用于：
              {sharedTarget.agents.join('、')}。
            </div>
          )}

          <div className="divide-y divide-[var(--divider)] border-y border-[var(--divider)]">
            {primaryTargets.map((t) => {
              const dep = depOf(inspectedSkill.id, t.id);
              const opKey = `skill:${inspectedSkill.id}:${t.id}`;
              const pending = Boolean(pendingOps[opKey]);
              const isOn = isSkillEnabledOnTarget(inspectedSkill.id, t.id);
              const canToggle =
                inspectedSkill.managed &&
                !t.readonly &&
                dep?.state !== 'external' &&
                dep?.state !== 'conflict';

              return (
                <div key={t.id} className="flex items-center gap-2 py-2 text-[12.5px]">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[var(--text-primary)] truncate">{t.label}</span>
                      {t.linkPolicy === 'copy' && (
                        <span className="text-[10.5px] text-[var(--text-tertiary)]">拷贝</span>
                      )}
                    </div>
                  </div>
                  {pending && <StatusTag tone="accent">处理中</StatusTag>}
                  {!pending && dep?.state === 'external' && (
                    <StatusTag tone="warning">外部真实目录</StatusTag>
                  )}
                  {!pending && dep?.state === 'broken' && (
                    <StatusTag tone="danger">链接失效</StatusTag>
                  )}
                  {!pending && dep?.state === 'conflict' && (
                    <StatusTag tone="danger">冲突</StatusTag>
                  )}
                  {canToggle ? (
                    <Switch
                      checked={isOn}
                      pending={pending}
                      ariaLabel={`${t.label} 开关`}
                      onCheckedChange={(v) => toggleSkill(inspectedSkill.id, t.id, v)}
                    />
                  ) : (
                    !dep?.state || dep.state === 'disabled' ? (
                      <span className="text-[11px] text-[var(--text-tertiary)]">
                        {t.readonly ? '只读' : '不可管理'}
                      </span>
                    ) : null
                  )}
                </div>
              );
            })}
          </div>

          {secondaryTargets.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowAllTargets((v) => !v)}
                className="flex items-center gap-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] py-1 cursor-pointer"
              >
                <ChevronRight
                  size={13}
                  className={`transition-transform duration-100 ${showAllTargets ? 'rotate-90' : ''}`}
                />
                <span>其他部署目录（{secondaryTargets.length}）</span>
              </button>
              {showAllTargets && (
                <div className="divide-y divide-[var(--divider)] border-t border-[var(--divider)] mt-1">
                  {secondaryTargets.map((t) => {
                    const opKey = `skill:${inspectedSkill.id}:${t.id}`;
                    const pending = Boolean(pendingOps[opKey]);
                    const isOn = isSkillEnabledOnTarget(inspectedSkill.id, t.id);
                    return (
                      <div key={t.id} className="flex items-center gap-2 py-2 text-[12.5px]">
                        <span className="flex-1 truncate text-[var(--text-secondary)]">
                          {t.label}
                          {t.readonly ? '（只读残留）' : ''}
                        </span>
                        {t.readonly || !inspectedSkill.managed ? (
                          <span className="text-[11px] text-[var(--text-tertiary)]">只读</span>
                        ) : (
                          <Switch
                            checked={isOn}
                            pending={pending}
                            ariaLabel={`${t.label} 开关`}
                            onCheckedChange={(v) => toggleSkill(inspectedSkill.id, t.id, v)}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Conflict diff preview (if any divergent/external copies exist) */}
        {detail && detail.conflictDiffs.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-[12px] font-medium text-[var(--danger)]">
              磁盘差异与冲突（{detail.conflictDiffs.length}）
            </h3>
            {detail.conflictDiffs.map((c) => (
              <div
                key={c.path}
                className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--text-primary)]">{c.targetLabel}</span>
                  <StatusTag tone={c.matchesVault ? 'neutral' : 'danger'}>
                    {c.matchesVault ? '内容与仓库一致' : '内容已偏离'}
                  </StatusTag>
                </div>
                <div className="text-[11px] font-mono text-[var(--text-tertiary)] break-all selectable">
                  {c.path}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  {c.fileCount} 文件 · {formatBytes(c.sizeBytes)} · 更新于{' '}
                  {formatDateShort(c.updatedAt)} · SHA {c.hash.slice(0, 8)}
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Real metadata */}
        <section className="space-y-2 text-[12px]">
          <h3 className="text-[12px] font-medium text-[var(--text-secondary)]">资产信息</h3>
          <div className="grid grid-cols-[68px_1fr] gap-y-1.5 gap-x-2 text-[12px]">
            <span className="text-[var(--text-tertiary)]">来源</span>
            <span className="text-[var(--text-secondary)] break-all selectable">
              {inspectedSkill.source || '未知'}
            </span>
            <span className="text-[var(--text-tertiary)]">仓库路径</span>
            <span className="text-[var(--text-secondary)] font-mono text-[11px] break-all selectable">
              {inspectedSkill.vaultPath}
            </span>
            <span className="text-[var(--text-tertiary)]">更新时间</span>
            <span className="text-[var(--text-secondary)] tabular">
              {formatDateShort(inspectedSkill.updatedAt)}
            </span>
            <span className="text-[var(--text-tertiary)]">内容指纹</span>
            <span className="text-[var(--text-secondary)] font-mono text-[11px]">
              {inspectedSkill.hash ? inspectedSkill.hash.slice(0, 12) : '未知'}
            </span>
          </div>
        </section>

        {/* Tags & Notes */}
        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
            <Tag size={12} />
            <span>标签与备注</span>
          </div>
          <div className="flex flex-wrap gap-1.5 items-center">
            {inspectedSkill.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2 h-6 rounded-[var(--radius-sm)] bg-[var(--surface)] border border-[var(--border)] text-[11.5px] text-[var(--text-secondary)]"
              >
                {tag}
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  className="hover:text-[var(--text-primary)] cursor-pointer"
                  aria-label={`移除标签 ${tag}`}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag();
                }
              }}
              placeholder="+ 标签，回车添加"
              className="h-6 px-2 text-[11.5px] bg-transparent border border-dashed border-[var(--border)] rounded-[var(--radius-sm)] text-[var(--text-primary)] w-32 focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
          <textarea
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            onBlur={saveNotes}
            rows={2}
            placeholder="个人备注（失焦自动保存）"
            className="w-full px-2.5 py-2 text-[12px] rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[var(--text-primary)] resize-none focus:border-[var(--accent)] focus:outline-none"
          />
        </section>

        {/* Lazy-loaded SKILL.md Markdown view */}
        <section className="border-t border-[var(--divider)] pt-3">
          <button
            type="button"
            onClick={() => setShowMarkdown((v) => !v)}
            className="w-full flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)] py-1 cursor-pointer"
          >
            <FileText size={13} className="text-[var(--text-secondary)]" />
            <span>SKILL.md 正文</span>
            <ChevronRight
              size={13}
              className={`ml-auto text-[var(--text-tertiary)] transition-transform duration-100 ${showMarkdown ? 'rotate-90' : ''}`}
            />
          </button>
          {showMarkdown && (
            <div className="mt-2.5 pt-2.5 border-t border-[var(--divider)]">
              {detailLoading ? (
                <div className="space-y-2">
                  <div className="kura-skeleton h-3 w-2/3" />
                  <div className="kura-skeleton h-3 w-full" />
                  <div className="kura-skeleton h-3 w-5/6" />
                </div>
              ) : (
                <MarkdownView markdown={detail?.markdown ?? ''} />
              )}
            </div>
          )}
        </section>

        {/* File list */}
        <section className="border-t border-[var(--divider)] pt-3">
          <button
            type="button"
            onClick={() => setShowFiles((v) => !v)}
            className="w-full flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)] py-1 cursor-pointer"
          >
            <span>文件清单（{detail?.files.length ?? inspectedSkill.fileCount}）</span>
            <ChevronRight
              size={13}
              className={`ml-auto text-[var(--text-tertiary)] transition-transform duration-100 ${showFiles ? 'rotate-90' : ''}`}
            />
          </button>
          {showFiles && (
            <div className="mt-2 space-y-1 font-mono text-[11px] text-[var(--text-secondary)] selectable">
              {(detail?.files ?? []).slice(0, 60).map((f) => (
                <div key={f} className="truncate">
                  {f}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Footer actions */}
      <div className="px-5 py-3 border-t border-[var(--divider)] bg-[var(--surface)] flex items-center gap-2 shrink-0">
        <Button
          variant="secondary"
          className="flex-1"
          onClick={() =>
            api
              .openFolder(inspectedSkill.vaultPath)
              .catch((e) => showToast(String(e), { tone: 'error' }))
          }
        >
          <FolderOpen size={13} />
          打开文件夹
        </Button>
        {confirmDelete ? (
          <Button
            variant="danger"
            className="flex-1"
            onClick={() => {
              setConfirmDelete(false);
              deleteSkill(inspectedSkill.id);
            }}
          >
            确认移入回收站
          </Button>
        ) : (
          <Button
            variant="ghost"
            className="text-[var(--danger)] hover:text-[var(--danger)]"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 size={13} />
            移入回收站
          </Button>
        )}
      </div>
    </aside>
  );
}
