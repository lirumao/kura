import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Edit3,
  Play,
  Plus,
  Shield,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  Button,
  Checkbox,
  Modal,
  StatusTag,
  formatExact,
} from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';
import type {
  BatchItemResult,
  Preset,
  ProfileDiffPreview,
} from '../../types/kura';

export function ProfilesPage({ store }: { store: KuraStore }) {
  const {
    snap,
    presets,
    skills,
    targets,
    contextSources,
    activeAgent,
    depOf,
    savePresets,
    saveSettings,
    undoOperation,
    refresh,
    api,
    showToast,
  } = store;

  // Editor modal state (create or edit)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [pickedSkills, setPickedSkills] = useState<Set<string>>(new Set());
  const [pickedTargets, setPickedTargets] = useState<Set<string>>(
    new Set(['shared-agents', 'claude']),
  );
  const [pickedMcp, setPickedMcp] = useState<Record<string, boolean>>({});

  // Pre-apply diff preview modal state
  const [previewProfileId, setPreviewProfileId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'switch' | 'add'>('switch');
  const [previewData, setPreviewData] = useState<ProfileDiffPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  // Partial failure / per-item result report
  const [applyReport, setApplyReport] = useState<{
    profileName: string;
    results: BatchItemResult[];
  } | null>(null);

  const writableTargets = useMemo(
    () => targets.filter((t) => !t.readonly),
    [targets],
  );
  const toggleableMcps = useMemo(
    () => contextSources.filter((c) => c.kind === 'mcp' && c.toggleable && c.serverName),
    [contextSources],
  );
  const alwaysOnIds = snap?.state.settings.alwaysOn ?? [];

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setDesc('');
    setPickedSkills(new Set());
    setPickedTargets(new Set(['shared-agents', 'claude']));
    setPickedMcp({});
    setEditorOpen(true);
  };

  const openSaveCurrent = () => {
    const enabledTargets = new Set<string>();
    const enabledSkills = new Set<string>();
    for (const s of skills) {
      for (const t of writableTargets) {
        if (depOf(s.id, t.id)?.state === 'enabled') {
          enabledSkills.add(s.id);
          enabledTargets.add(t.id);
        }
      }
    }
    const mcpMap: Record<string, boolean> = {};
    for (const m of toggleableMcps) {
      if (m.serverName) mcpMap[`${m.agent}::${m.serverName}`] = m.enabled;
    }
    setEditingId(null);
    setName(`${activeAgent} 当前场景`);
    setDesc('从当前已启用状态保存');
    setPickedSkills(enabledSkills);
    setPickedTargets(
      enabledTargets.size > 0 ? enabledTargets : new Set(['shared-agents', 'claude']),
    );
    setPickedMcp(mcpMap);
    setEditorOpen(true);
  };

  const openEdit = (p: Preset) => {
    setEditingId(p.id);
    setName(p.name);
    setDesc(p.description || '');
    setPickedSkills(new Set(p.skillIds));
    setPickedTargets(new Set(p.targetIds));
    setPickedMcp({ ...(p.mcpStates || {}) });
    setEditorOpen(true);
  };

  const handleSaveEditor = async () => {
    const cleanName = name.trim();
    if (!cleanName || pickedTargets.size === 0) return;
    const now = new Date().toISOString();
    if (editingId) {
      const next = presets.map((p) =>
        p.id === editingId
          ? {
              ...p,
              name: cleanName,
              description: desc.trim(),
              skillIds: [...pickedSkills],
              targetIds: [...pickedTargets],
              mcpStates: pickedMcp,
              updatedAt: now,
            }
          : p,
      );
      await savePresets(next);
      showToast(`已更新配置套装「${cleanName}」`, { tone: 'ok' });
    } else {
      const nextItem: Preset = {
        id: `profile-${Date.now()}`,
        name: cleanName,
        description: desc.trim(),
        skillIds: [...pickedSkills],
        targetIds: [...pickedTargets],
        agent: activeAgent,
        mcpStates: pickedMcp,
        createdAt: now,
        updatedAt: now,
      };
      await savePresets([...presets, nextItem]);
      showToast(`已创建配置套装「${cleanName}」`, { tone: 'ok' });
    }
    setEditorOpen(false);
  };

  const duplicateProfile = async (p: Preset) => {
    const now = new Date().toISOString();
    const copy: Preset = {
      ...p,
      id: `profile-${Date.now()}`,
      name: `${p.name} 副本`,
      createdAt: now,
      updatedAt: now,
    };
    await savePresets([...presets, copy]);
    showToast(`已复制「${p.name}」`, { tone: 'ok' });
  };

  const deleteProfile = async (p: Preset) => {
    await savePresets(presets.filter((x) => x.id !== p.id));
    showToast(`已删除套装「${p.name}」`, { tone: 'ok' });
  };

  const loadPreview = async (profileId: string, mode: 'switch' | 'add') => {
    setPreviewProfileId(profileId);
    setPreviewMode(mode);
    setPreviewLoading(true);
    try {
      const data = await api.previewProfile(profileId, mode);
      setPreviewData(data);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
      setPreviewProfileId(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const executeApply = async () => {
    if (!previewProfileId || !previewData) return;
    setApplying(true);
    try {
      const results = await api.applyProfile(previewProfileId, previewMode);
      await refresh();
      const failed = results.filter((r) => !r.ok);
      const profName = previewData.profileName;
      setPreviewProfileId(null);
      setPreviewData(null);
      if (failed.length > 0) {
        setApplyReport({ profileName: profName, results });
      } else {
        showToast(`已应用套装「${profName}」（共执行 ${results.length} 项变更）`, {
          tone: 'ok',
        });
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
    } finally {
      setApplying(false);
    }
  };

  const rollbackCompleted = async () => {
    if (!applyReport) return;
    const completed = applyReport.results
      .filter((r) => r.ok && r.logId)
      .reverse();
    for (const item of completed) {
      if (item.logId) {
        await undoOperation(item.logId);
      }
    }
    setApplyReport(null);
  };

  const toggleAlwaysOn = (skillId: string) => {
    const next = alwaysOnIds.includes(skillId)
      ? alwaysOnIds.filter((id) => id !== skillId)
      : [...alwaysOnIds, skillId];
    saveSettings({ alwaysOn: next });
  };

  return (
    <div className="h-full flex flex-col min-h-0 kura-view-enter">
      {/* Toolbar */}
      <div className="h-[61px] px-6 border-b border-[var(--divider)] flex items-center gap-2.5 shrink-0">
        <div className="text-[13px] text-[var(--text-secondary)]">
          将 Skills 与 MCP 按工作场景编组，切换前逐项预览变更与影响范围。
        </div>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <Button variant="secondary" onClick={openSaveCurrent}>
            保存当前状态
          </Button>
          <Button variant="primary" onClick={openCreate}>
            <Plus size={13} />
            新建套装
          </Button>
        </div>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6 min-h-0">
        {/* Profiles list */}
        <section>
          {presets.length === 0 ? (
            <div className="py-14 text-center border border-dashed border-[var(--border)] rounded-[var(--radius-lg)] space-y-2.5">
              <p className="text-[14px] font-medium text-[var(--text-primary)]">
                暂无配置套装
              </p>
              <p className="text-[12.5px] text-[var(--text-secondary)]">
                例如创建「日常编码」「文档调研」「极简写作」场景，一键切换上下文预算。
              </p>
              <div className="flex items-center justify-center gap-2 pt-2">
                <Button variant="primary" onClick={openCreate}>
                  <Plus size={13} />
                  新建第一个套装
                </Button>
                <Button variant="secondary" onClick={openSaveCurrent}>
                  从当前状态保存
                </Button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--divider)] border-y border-[var(--divider)]">
              {presets.map((p) => {
                const profileSkills = skills.filter((s) => p.skillIds.includes(s.id));
                const skillTokens = profileSkills.reduce(
                  (acc, s) => acc + s.residentTokens,
                  0,
                );
                const mcpCount = Object.keys(p.mcpStates || {}).length;
                const targetLabels = p.targetIds
                  .map((id) => targets.find((t) => t.id === id)?.label || id)
                  .join('、');

                return (
                  <div
                    key={p.id}
                    className="py-3.5 px-2 -mx-2 rounded-[var(--radius-md)] flex items-center gap-4 hover:bg-[var(--hover)] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] font-medium text-[var(--text-primary)] truncate">
                          {p.name}
                        </span>
                        <span className="text-[12px] text-[var(--text-tertiary)] tabular">
                          {profileSkills.length} Skills
                          {mcpCount > 0 ? ` · ${mcpCount} MCP` : ''} · ≈
                          {formatExact(skillTokens)} tokens
                        </span>
                      </div>
                      <div className="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                        {p.description ? `${p.description} · ` : ''}
                        目标：{targetLabels || '未选择'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => loadPreview(p.id, 'switch')}
                      >
                        <Play size={12} />
                        预览并应用
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="编辑套装"
                        onClick={() => openEdit(p)}
                      >
                        <Edit3 size={13} />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="复制套装"
                        onClick={() => duplicateProfile(p)}
                      >
                        <Copy size={13} />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="删除套装"
                        className="hover:text-[var(--danger)]"
                        onClick={() => deleteProfile(p)}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Always-on protected resources */}
        <section className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
            <Shield size={13} className="text-[var(--accent)]" />
            <span>常驻保护资源（完整场景切换时不被停用）</span>
          </div>
          {skills.length === 0 ? (
            <p className="text-[12px] text-[var(--text-tertiary)]">仓库暂无 Skill。</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {skills.map((s) => {
                const isProtected = alwaysOnIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleAlwaysOn(s.id)}
                    className={`h-7 px-2.5 rounded-[var(--radius-md)] text-[12px] border transition-colors cursor-pointer ${
                      isProtected
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)] font-medium'
                        : 'bg-[var(--background)] border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--hover)]'
                    }`}
                  >
                    {s.name}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Create / Edit Profile Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingId ? '编辑配置套装' : '新建配置套装'}
        width="max-w-[600px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!name.trim() || pickedTargets.size === 0}
              onClick={handleSaveEditor}
            >
              保存套装
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                套装名称
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：代码开发"
                className="w-full h-8 px-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[12px] text-[var(--text-secondary)] mb-1">
                说明（可选）
              </label>
              <input
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="适用工作场景简述"
                className="w-full h-8 px-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <div className="text-[12px] text-[var(--text-secondary)] mb-1.5">部署目标目录</div>
            <div className="flex flex-wrap gap-1.5">
              {writableTargets.map((t) => {
                const active = pickedTargets.has(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() =>
                      setPickedTargets((prev) => {
                        const next = new Set(prev);
                        if (next.has(t.id)) next.delete(t.id);
                        else next.add(t.id);
                        return next;
                      })
                    }
                    className={`h-7 px-2.5 rounded-[var(--radius-md)] text-[12px] border cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)] font-medium'
                        : 'bg-[var(--surface)] border-[var(--border)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="text-[12px] text-[var(--text-secondary)] mb-1.5">
              包含 Skills（已选 {pickedSkills.size}）
            </div>
            <div className="max-h-48 overflow-y-auto divide-y divide-[var(--divider)] border border-[var(--border)] rounded-[var(--radius-md)] px-2">
              {skills.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--text-tertiary)]">
                  仓库中暂无 Skill
                </div>
              ) : (
                skills.map((s) => (
                  <label
                    key={s.id}
                    className="h-9 flex items-center gap-2.5 text-[12.5px] cursor-pointer"
                  >
                    <Checkbox
                      checked={pickedSkills.has(s.id)}
                      onChange={(checked) =>
                        setPickedSkills((prev) => {
                          const next = new Set(prev);
                          if (checked) next.add(s.id);
                          else next.delete(s.id);
                          return next;
                        })
                      }
                    />
                    <span className="font-medium text-[var(--text-primary)]">{s.name}</span>
                    <span className="text-[var(--text-tertiary)] truncate flex-1">
                      {s.description}
                    </span>
                    <span className="tabular text-[11.5px] text-[var(--text-secondary)]">
                      ≈{s.residentTokens}
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          {toggleableMcps.length > 0 && (
            <div>
              <div className="text-[12px] text-[var(--text-secondary)] mb-1.5">
                MCP 状态编组（可选）
              </div>
              <div className="max-h-36 overflow-y-auto divide-y divide-[var(--divider)] border border-[var(--border)] rounded-[var(--radius-md)] px-2">
                {toggleableMcps.map((m) => {
                  const key = `${m.agent}::${m.serverName}`;
                  const val = pickedMcp[key];
                  return (
                    <div key={key} className="h-9 flex items-center gap-2 text-[12.5px]">
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        {m.label}
                      </span>
                      <span className="text-[11.5px] text-[var(--text-tertiary)]">
                        {m.agent}
                      </span>
                      <div className="ml-auto inline-flex gap-1">
                        {(
                          [
                            [undefined, '不变'],
                            [true, '启用'],
                            [false, '停用'],
                          ] as [boolean | undefined, string][]
                        ).map(([stateVal, lbl]) => (
                          <button
                            key={lbl}
                            type="button"
                            onClick={() =>
                              setPickedMcp((prev) => {
                                const next = { ...prev };
                                if (stateVal === undefined) delete next[key];
                                else next[key] = stateVal;
                                return next;
                              })
                            }
                            className={`h-6 px-2 rounded-[4px] text-[11px] border cursor-pointer ${
                              val === stateVal
                                ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)] font-medium'
                                : 'bg-[var(--surface)] border-[var(--border)] text-[var(--text-tertiary)]'
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Detailed Pre-Apply Diff Preview Modal */}
      <Modal
        open={Boolean(previewProfileId)}
        onClose={() => {
          setPreviewProfileId(null);
          setPreviewData(null);
        }}
        title={previewData ? `变更预览：${previewData.profileName}` : '正在计算差异…'}
        subtitle="应用前逐项核对将启用、停用、受保护及无法执行的变更。"
        width="max-w-[600px]"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setPreviewProfileId(null);
                setPreviewData(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={
                previewLoading ||
                applying ||
                !previewData ||
                (previewData.enable.length === 0 && previewData.disable.length === 0)
              }
              onClick={executeApply}
            >
              <Check size={13} />
              {applying ? '正在应用…' : '确认应用变更'}
            </Button>
          </>
        }
      >
        {/* Switch mode selector */}
        {previewProfileId && (
          <div className="flex items-center gap-2 mb-4">
            <div className="inline-flex p-0.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)]">
              {(
                [
                  ['switch', '完整场景切换'],
                  ['add', '叠加启用（不停用其他）'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => loadPreview(previewProfileId, m)}
                  className={`h-7 px-3 rounded-[4px] text-[12px] cursor-pointer ${
                    previewMode === m
                      ? 'bg-[var(--background)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {previewData && (
              <span
                className={`ml-auto text-[12.5px] font-medium tabular ${
                  previewData.tokenDelta <= 0 ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                }`}
              >
                预计上下文变化：{previewData.tokenDelta >= 0 ? '+' : ''}
                {formatExact(previewData.tokenDelta)} tokens
              </span>
            )}
          </div>
        )}

        {previewLoading || !previewData ? (
          <div className="space-y-2 py-4">
            <div className="h-8 kura-skeleton" />
            <div className="h-8 kura-skeleton" />
          </div>
        ) : (
          <div className="space-y-4 text-[12.5px]">
            {previewData.enable.length === 0 &&
              previewData.disable.length === 0 &&
              previewData.blocked.length === 0 && (
                <p className="py-6 text-center text-[var(--text-secondary)]">
                  当前磁盘状态已与该套装一致，无需任何变更。
                </p>
              )}

            {previewData.enable.length > 0 && (
              <div>
                <div className="text-[12px] font-medium text-[var(--success)] mb-1.5">
                  将启用（{previewData.enable.length}）
                </div>
                <div className="divide-y divide-[var(--divider)] border border-[var(--border)] rounded-[var(--radius-md)] px-3">
                  {previewData.enable.map((it, i) => (
                    <div key={i} className="h-8 flex items-center gap-2">
                      <StatusTag tone="success">{it.kind.toUpperCase()}</StatusTag>
                      <span className="font-medium text-[var(--text-primary)]">{it.name}</span>
                      <span className="text-[var(--text-tertiary)]">→ {it.targetLabel}</span>
                      <span className="ml-auto tabular text-[var(--text-secondary)]">
                        +{formatExact(it.tokenDelta)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewData.disable.length > 0 && (
              <div>
                <div className="text-[12px] font-medium text-[var(--warning)] mb-1.5">
                  将停用（{previewData.disable.length}）
                </div>
                <div className="divide-y divide-[var(--divider)] border border-[var(--border)] rounded-[var(--radius-md)] px-3">
                  {previewData.disable.map((it, i) => (
                    <div key={i} className="h-8 flex items-center gap-2">
                      <StatusTag tone="warning">{it.kind.toUpperCase()}</StatusTag>
                      <span className="font-medium text-[var(--text-primary)]">{it.name}</span>
                      <span className="text-[var(--text-tertiary)]">← {it.targetLabel}</span>
                      <span className="ml-auto tabular text-[var(--success)]">
                        {formatExact(it.tokenDelta)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewData.blocked.length > 0 && (
              <div>
                <div className="text-[12px] font-medium text-[var(--danger)] mb-1.5">
                  无法执行（{previewData.blocked.length}）
                </div>
                <div className="divide-y divide-[var(--divider)] border border-[var(--border)] rounded-[var(--radius-md)] px-3">
                  {previewData.blocked.map((it, i) => (
                    <div key={i} className="py-2 flex items-start gap-2">
                      <AlertTriangle size={13} className="text-[var(--danger)] shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-[var(--text-primary)]">{it.name}</span>
                        <span className="text-[var(--text-tertiary)]"> · {it.targetLabel}</span>
                        <div className="text-[11.5px] text-[var(--danger)]">{it.reason}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {previewData.protectedAlwaysOn.length > 0 && (
              <div className="text-[12px] text-[var(--text-secondary)]">
                受常驻保护保留：{previewData.protectedAlwaysOn.join('、')}
              </div>
            )}

            {previewData.reloadRequiredAgents.length > 0 && (
              <div className="rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)] space-y-1">
                <div className="font-medium text-[var(--text-primary)]">
                  受影响的 Agent（{previewData.affectedAgents.length}）及生效方式
                </div>
                <div>{previewData.reloadRequiredAgents.join(' · ')}</div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Partial Failure Report Modal with Safe Rollback */}
      <Modal
        open={Boolean(applyReport)}
        onClose={() => setApplyReport(null)}
        title={`套装「${applyReport?.profileName}」部分操作失败`}
        subtitle="以下列出每项执行结果，你可以一键安全撤销本次已完成的变更。"
        width="max-w-[540px]"
        footer={
          <>
            <Button variant="secondary" onClick={rollbackCompleted}>
              <Undo2 size={13} />
              撤销已完成的变更
            </Button>
            <Button variant="primary" onClick={() => setApplyReport(null)}>
              保留现状并关闭
            </Button>
          </>
        }
      >
        <div className="divide-y divide-[var(--divider)] border-y border-[var(--divider)] text-[12.5px]">
          {applyReport?.results.map((r, i) => (
            <div key={i} className="py-2.5 flex items-start gap-2">
              <StatusTag tone={r.ok ? 'success' : 'danger'}>
                {r.ok ? '成功' : '失败'}
              </StatusTag>
              <span className="text-[var(--text-primary)] flex-1">{r.msg}</span>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
