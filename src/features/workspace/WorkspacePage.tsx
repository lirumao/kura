import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronDown,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { AgentGlyph } from '../../components/AgentGlyph';
import { ContextMenu, type ContextMenuState } from '../../components/ContextMenu';
import {
  AnimatedNumber,
  Button,
  Checkbox,
  Modal,
  StatusTag,
  Switch,
  formatExact,
  formatTokens,
} from '../../design-system/primitives';
import type { KuraStore } from '../../stores/useKuraStore';
import type { ContextSource, Preset, SkillRecord, Target } from '../../types/kura';

type ResourceTab = 'skills' | 'mcp' | 'other';

interface WorkspaceSkillRow {
  key: string;
  name: string;
  description: string;
  residentTokens: number;
  bodyTokens?: number;
  target: Target;
  skill?: SkillRecord;
  stateKind:
    | 'enabled'
    | 'disabled'
    | 'pending'
    | 'index_only'
    | 'external'
    | 'broken'
    | 'conflict'
    | 'readonly';
  stateNote?: string;
  needsReload?: string;
  duplicate?: boolean;
  canToggle: boolean;
  effectiveEnabled: boolean;
  simId: string;
}

export function WorkspacePage({ store }: { store: KuraStore }) {
  const {
    snap,
    agents,
    activeAgent,
    setActiveAgent,
    targets,
    skills,
    contextSources,
    depOf,
    pendingOps,
    reloadHints,
    isSkillEnabledOnTarget,
    isMcpEnabled,
    toggleSkill,
    toggleMcp,
    batchToggle,
    takeoverSkill,
    openInspector,
    inspectedSkill,
    saveSettings,
    savePresets,
    presets,
    refresh,
    showToast,
  } = store;

  const [tab, setTab] = useState<ResourceTab>('skills');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [showUndetected, setShowUndetected] = useState(false);
  const [showCustomWindow, setShowCustomWindow] = useState(false);
  const [customWindowDraft, setCustomWindowDraft] = useState('');

  // What-if Simulation state (maps simId -> desired boolean)
  const [simMode, setSimMode] = useState(false);
  const [simOverrides, setSimOverrides] = useState<Record<string, boolean>>({});
  const [saveProfileOpen, setSaveProfileOpen] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [applyingSim, setApplyingSim] = useState(false);

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Ctrl+F focuses Workspace search input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Reset simulation when switching agent
  useEffect(() => {
    setSimOverrides({});
    setSimMode(false);
  }, [activeAgent]);

  const currentAgentInfo = useMemo(
    () => agents.find((a) => a.name === activeAgent) ?? agents[0],
    [agents, activeAgent],
  );

  const detectedAgents = useMemo(() => agents.filter((a) => a.detected), [agents]);
  const undetectedAgents = useMemo(() => agents.filter((a) => !a.detected), [agents]);
  const visibleAgents = useMemo(() => {
    if (detectedAgents.length === 0) return agents.slice(0, 6);
    if (currentAgentInfo && !currentAgentInfo.detected) {
      return [...detectedAgents, currentAgentInfo];
    }
    return detectedAgents;
  }, [detectedAgents, agents, currentAgentInfo]);

  const hiddenAgents = useMemo(
    () => agents.filter((a) => !visibleAgents.some((v) => v.name === a.name)),
    [agents, visibleAgents],
  );

  const windowTokens = snap?.state.settings.windowPreset ?? 200_000;

  // Determine the deployment targets scanned by the current Agent
  const agentTargets = useMemo(() => {
    if (!currentAgentInfo) return [];
    return currentAgentInfo.scanTargetIds
      .map((id) => targets.find((t) => t.id === id))
      .filter((t): t is Target => Boolean(t));
  }, [currentAgentInfo, targets]);

  const primaryTarget = useMemo(
    () =>
      targets.find((t) => t.id === currentAgentInfo?.primaryTargetId) ??
      agentTargets.find((t) => !t.readonly) ??
      targets[0],
    [targets, currentAgentInfo, agentTargets],
  );

  // Build unified Skill rows for current Agent scope
  const skillRows = useMemo<WorkspaceSkillRow[]>(() => {
    if (!currentAgentInfo || !primaryTarget) return [];
    const rows: WorkspaceSkillRow[] = [];
    const coveredSkillNames = new Set<string>();

    // 1. All vault skills evaluated in this Agent's scan scope
    for (const sk of skills) {
      coveredSkillNames.add(sk.name.toLowerCase());
      // Find if enabled / abnormal on any scanned target for this agent
      let chosenTarget = primaryTarget;
      let chosenDep = depOf(sk.id, primaryTarget.id);
      let enabledCount = 0;

      for (const t of agentTargets) {
        const d = depOf(sk.id, t.id);
        const on = isSkillEnabledOnTarget(sk.id, t.id);
        if (on) {
          enabledCount++;
          if (!isSkillEnabledOnTarget(sk.id, chosenTarget.id)) {
            chosenTarget = t;
            chosenDep = d;
          }
        } else if (
          d &&
          (d.state === 'external' || d.state === 'broken' || d.state === 'conflict') &&
          chosenDep?.state === 'disabled'
        ) {
          chosenTarget = t;
          chosenDep = d;
        }
      }

      const opKey = `skill:${sk.id}:${chosenTarget.id}`;
      const pending = Boolean(pendingOps[opKey]);
      const isOn = isSkillEnabledOnTarget(sk.id, chosenTarget.id);
      const reloadHint = reloadHints[opKey];

      let stateKind: WorkspaceSkillRow['stateKind'] = isOn ? 'enabled' : 'disabled';
      let stateNote: string | undefined;
      let canToggle = true;

      if (pending) {
        stateKind = 'pending';
        stateNote = '正在同步磁盘…';
        canToggle = false;
      } else if (!sk.managed) {
        stateKind = 'index_only';
        stateNote = '仅索引，需接管后启停';
        canToggle = false;
      } else if (chosenTarget.readonly) {
        stateKind = 'readonly';
        stateNote = `${chosenTarget.label}（只读残留）`;
        canToggle = false;
      } else if (chosenDep?.state === 'external') {
        stateKind = 'external';
        stateNote = '外部真实目录（受保护）';
        canToggle = false;
      } else if (chosenDep?.state === 'broken') {
        stateKind = 'broken';
        stateNote = '链接失效';
        canToggle = true;
      } else if (chosenDep?.state === 'conflict') {
        stateKind = 'conflict';
        stateNote = chosenDep.detail || '配置冲突';
        canToggle = false;
      }

      const simId = `skill:${sk.id}:${chosenTarget.id}`;
      const effectiveEnabled =
        simId in simOverrides ? simOverrides[simId] : isOn;

      rows.push({
        key: `${sk.id}:${chosenTarget.id}`,
        name: sk.name,
        description: sk.description,
        residentTokens: sk.residentTokens,
        bodyTokens: sk.bodyTokens,
        target: chosenTarget,
        skill: sk,
        stateKind,
        stateNote,
        needsReload: reloadHint?.timing,
        duplicate: enabledCount > 1,
        canToggle,
        effectiveEnabled,
        simId,
      });
    }

    // 2. Unmanaged disk entries in this Agent's scan directories (not yet in vault)
    for (const t of agentTargets) {
      for (const e of (snap?.entries ?? []).filter((x) => x.targetId === t.id)) {
        if (coveredSkillNames.has(e.name.toLowerCase())) continue;
        const stateKind: WorkspaceSkillRow['stateKind'] =
          e.kind === 'broken-link'
            ? 'broken'
            : e.kind === 'file'
              ? 'conflict'
              : t.readonly
                ? 'readonly'
                : 'external';
        rows.push({
          key: `disk:${t.id}:${e.name}`,
          name: e.name,
          description: e.description || `位于 ${t.label}，尚未纳入 Kura 仓库`,
          residentTokens: e.residentTokens ?? 0,
          target: t,
          stateKind,
          stateNote:
            stateKind === 'readonly'
              ? `${t.label}（只读残留）`
              : stateKind === 'broken'
                ? '链接失效'
                : '外部真实目录',
          canToggle: false,
          effectiveEnabled: e.kind !== 'broken-link' && e.kind !== 'file',
          simId: `disk:${t.id}:${e.name}`,
        });
      }
    }

    return rows.sort((a, b) => {
      if (a.effectiveEnabled !== b.effectiveEnabled) return a.effectiveEnabled ? -1 : 1;
      return b.residentTokens - a.residentTokens || a.name.localeCompare(b.name);
    });
  }, [
    currentAgentInfo,
    primaryTarget,
    skills,
    agentTargets,
    depOf,
    isSkillEnabledOnTarget,
    pendingOps,
    reloadHints,
    simOverrides,
    snap?.entries,
  ]);

  // MCP sources for current agent
  const mcpRows = useMemo(() => {
    return contextSources
      .filter((c) => c.kind === 'mcp' && c.agent === activeAgent)
      .map((c) => {
        const simId = `mcp:${c.agent}:${c.serverName ?? c.label}`;
        const liveOn = isMcpEnabled(c);
        const effectiveEnabled = simId in simOverrides ? simOverrides[simId] : liveOn;
        const opKey = `mcp:${c.agent}:${c.serverName ?? ''}`;
        const pending = Boolean(pendingOps[opKey]);
        const estResident = c.residentTokens > 0 ? c.residentTokens : c.nominalTokens;
        return {
          src: c,
          simId,
          liveOn,
          effectiveEnabled,
          pending,
          estResident,
          needsReload: reloadHints[opKey]?.timing,
        };
      })
      .sort((a, b) => Number(b.effectiveEnabled) - Number(a.effectiveEnabled) || b.estResident - a.estResident);
  }, [contextSources, activeAgent, isMcpEnabled, simOverrides, pendingOps, reloadHints]);

  // Other context sources (baseline, memory, subagents) — NEVER fake-toggleable
  const otherRows = useMemo(
    () =>
      contextSources
        .filter((c) => c.agent === activeAgent && c.kind !== 'skill' && c.kind !== 'mcp')
        .sort((a, b) => b.residentTokens - a.residentTokens),
    [contextSources, activeAgent],
  );

  // Context budget calculations (strictly truthful proportions + live vs simulated)
  const budget = useMemo(() => {
    const skillLive = skillRows
      .filter((r) => (r.skill ? isSkillEnabledOnTarget(r.skill.id, r.target.id) : r.effectiveEnabled))
      .reduce((acc, r) => acc + r.residentTokens, 0);
    const skillSim = skillRows
      .filter((r) => r.effectiveEnabled)
      .reduce((acc, r) => acc + r.residentTokens, 0);

    const mcpLive = mcpRows
      .filter((r) => r.liveOn)
      .reduce((acc, r) => acc + r.estResident, 0);
    const mcpSim = mcpRows
      .filter((r) => r.effectiveEnabled)
      .reduce((acc, r) => acc + r.estResident, 0);

    const otherTokens = otherRows
      .filter((c) => c.enabled)
      .reduce((acc, c) => acc + c.residentTokens, 0);

    const liveTotal = skillLive + mcpLive + otherTokens;
    const simTotal = skillSim + mcpSim + otherTokens;

    // Releasable overhead: ONLY actually manageable/toggleable enabled resources!
    const releasableSkills = skillRows
      .filter((r) => r.canToggle && r.skill && isSkillEnabledOnTarget(r.skill.id, r.target.id))
      .reduce((acc, r) => acc + r.residentTokens, 0);
    const releasableMcp = mcpRows
      .filter((r) => r.src.toggleable && r.liveOn)
      .reduce((acc, r) => acc + r.estResident, 0);

    const pct = (val: number) => (windowTokens > 0 ? Math.min(100, (val / windowTokens) * 100) : 0);

    return {
      liveTotal,
      simTotal,
      delta: simTotal - liveTotal,
      free: Math.max(0, windowTokens - simTotal),
      totalPct: pct(simTotal),
      skillTokens: skillSim,
      mcpTokens: mcpSim,
      otherTokens,
      skillPct: pct(skillSim),
      mcpPct: pct(mcpSim),
      otherPct: pct(otherTokens),
      releasable: releasableSkills + releasableMcp,
    };
  }, [skillRows, mcpRows, otherRows, windowTokens, isSkillEnabledOnTarget]);

  // Filtered rows for active tab
  const q = query.trim().toLowerCase();
  const filteredSkills = useMemo(() => {
    return skillRows.filter((r) => {
      if (q && !`${r.name} ${r.description} ${r.target.label}`.toLowerCase().includes(q)) {
        return false;
      }
      if (statusFilter === 'enabled') return r.effectiveEnabled;
      if (statusFilter === 'disabled') return !r.effectiveEnabled;
      return true;
    });
  }, [skillRows, q, statusFilter]);

  const filteredMcp = useMemo(() => {
    return mcpRows.filter((r) => {
      if (q && !`${r.src.label} ${r.src.note ?? ''}`.toLowerCase().includes(q)) return false;
      if (statusFilter === 'enabled') return r.effectiveEnabled;
      if (statusFilter === 'disabled') return !r.effectiveEnabled;
      return true;
    });
  }, [mcpRows, q, statusFilter]);

  const filteredOther = useMemo(() => {
    return otherRows.filter((c) => !q || `${c.label} ${c.note ?? ''}`.toLowerCase().includes(q));
  }, [otherRows, q]);

  // Simulation diff summary & shared-directory blast radius
  const simChanges = useMemo(() => {
    const skillOps: { row: WorkspaceSkillRow; want: boolean }[] = [];
    const mcpOps: { row: (typeof mcpRows)[number]; want: boolean }[] = [];
    const affectedAgentsSet = new Set<string>();

    for (const r of skillRows) {
      if (!(r.simId in simOverrides) || !r.skill || !r.canToggle) continue;
      const live = isSkillEnabledOnTarget(r.skill.id, r.target.id);
      const want = simOverrides[r.simId];
      if (live !== want) {
        skillOps.push({ row: r, want });
        r.target.agents.forEach((a) => affectedAgentsSet.add(a));
      }
    }
    for (const r of mcpRows) {
      if (!(r.simId in simOverrides) || !r.src.toggleable) continue;
      const want = simOverrides[r.simId];
      if (r.liveOn !== want) {
        mcpOps.push({ row: r, want });
        affectedAgentsSet.add(r.src.agent);
      }
    }

    return {
      skillOps,
      mcpOps,
      total: skillOps.length + mcpOps.length,
      affectedAgents: [...affectedAgentsSet],
    };
  }, [skillRows, mcpRows, simOverrides, isSkillEnabledOnTarget]);

  const applySimulation = async () => {
    if (simChanges.total === 0) return;
    setApplyingSim(true);
    try {
      if (simChanges.skillOps.length > 0) {
        await batchToggle(
          simChanges.skillOps.map(({ row, want }) => ({
            skillId: row.skill!.id,
            targetId: row.target.id,
            want,
          })),
        );
      }
      for (const { row, want } of simChanges.mcpOps) {
        if (row.src.serverName) {
          await toggleMcp(row.src.agent, row.src.serverName, want);
        }
      }
      setSimOverrides({});
      setSimMode(false);
    } finally {
      setApplyingSim(false);
    }
  };

  const saveSimulationAsProfile = async () => {
    const name = profileName.trim();
    if (!name || !primaryTarget) return;
    const activeSkillIds = skillRows
      .filter((r) => r.skill && r.effectiveEnabled)
      .map((r) => r.skill!.id);
    const mcpStates: Record<string, boolean> = {};
    for (const m of mcpRows) {
      if (m.src.toggleable && m.src.serverName) {
        mcpStates[`${m.src.agent}::${m.src.serverName}`] = m.effectiveEnabled;
      }
    }
    const now = new Date().toISOString();
    const nextProfile: Preset = {
      id: `profile-${Date.now()}`,
      name,
      description: `从 ${activeAgent} 工作台保存`,
      skillIds: activeSkillIds,
      targetIds: [primaryTarget.id],
      agent: activeAgent,
      mcpStates,
      createdAt: now,
      updatedAt: now,
    };
    await savePresets([...presets, nextProfile]);
    setSaveProfileOpen(false);
    setProfileName('');
    showToast(`已保存配置套装「${name}」`, { tone: 'ok' });
  };

  const claudeBudget = currentAgentInfo?.skillListingBudget;
  const claudeOverBudget =
    activeAgent === 'Claude Code' &&
    claudeBudget &&
    budget.skillTokens > claudeBudget.tokens;

  return (
    <div className="h-full flex flex-col min-h-0 kura-view-enter">
      {/* 1. Top Agent Selector Toolbar (~61px) */}
      <div className="h-[61px] px-6 border-b border-[var(--divider)] flex items-center gap-3 shrink-0 bg-[var(--background)]">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          {visibleAgents.map((ag) => {
            const active = ag.name === activeAgent;
            return (
              <button
                key={ag.name}
                type="button"
                onClick={() => setActiveAgent(ag.name)}
                className={`h-8 px-2.5 rounded-[var(--radius-md)] inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap transition-colors duration-100 cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-medium'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)]'
                }`}
              >
                <AgentGlyph agent={ag.name} size={14} />
                <span>{ag.name}</span>
              </button>
            );
          })}

          {hiddenAgents.length > 0 && (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setShowUndetected((v) => !v)}
                className="h-8 px-2 rounded-[var(--radius-md)] inline-flex items-center gap-1 text-[12px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)] cursor-pointer"
              >
                <span>其他 ({hiddenAgents.length})</span>
                <ChevronDown size={12} />
              </button>
              {showUndetected && (
                <div
                  className="fixed z-40 mt-1 w-48 py-1 rounded-[var(--radius-lg)] bg-[var(--background)] border border-[var(--border)] shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
                  onMouseLeave={() => setShowUndetected(false)}
                >
                  <div className="px-3 py-1 text-[11px] text-[var(--text-tertiary)]">
                    未检测到本地目录
                  </div>
                  {hiddenAgents.map((ag) => (
                    <button
                      key={ag.name}
                      type="button"
                      onClick={() => {
                        setActiveAgent(ag.name);
                        setShowUndetected(false);
                      }}
                      className="w-full px-3 h-8 flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--hover)] cursor-pointer"
                    >
                      <AgentGlyph agent={ag.name} size={13} />
                      <span>{ag.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2 shrink-0">
          {/* Model window budget control */}
          <div className="inline-flex items-center p-0.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)]">
            {[200_000, 1_000_000].map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => saveSettings({ windowPreset: w })}
                className={`h-6 px-2 rounded-[4px] text-[12px] tabular transition-colors cursor-pointer ${
                  windowTokens === w
                    ? 'bg-[var(--background)] text-[var(--text-primary)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {formatTokens(w)}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setCustomWindowDraft(String(windowTokens));
                setShowCustomWindow(true);
              }}
              className={`h-6 px-2 rounded-[4px] text-[12px] tabular transition-colors cursor-pointer ${
                windowTokens !== 200_000 && windowTokens !== 1_000_000
                  ? 'bg-[var(--background)] text-[var(--accent)] font-medium'
                  : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
              }`}
              title="自定义上下文窗口预算"
            >
              {windowTokens !== 200_000 && windowTokens !== 1_000_000
                ? formatTokens(windowTokens)
                : '自定义'}
            </button>
          </div>

          <Button
            variant="ghost"
            size="icon"
            title="与磁盘对账刷新"
            aria-label="刷新"
            onClick={() => refresh().catch(() => {})}
          >
            <RefreshCw size={14} />
          </Button>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 min-h-0">
        {/* Active Agent Scope & Directory Context */}
        {currentAgentInfo && primaryTarget && (
          <div className="flex items-center gap-2 flex-wrap text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono text-[11.5px] text-[var(--text-tertiary)]">
              {primaryTarget.path}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span>
              {currentAgentInfo.usesSharedDir
                ? '读取共享目录 .agents/skills'
                : '独立目录（不读全局共享目录）'}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span>生效方式：{currentAgentInfo.timing}</span>
            {!currentAgentInfo.detected && (
              <StatusTag tone="neutral">本机未检测到配置目录</StatusTag>
            )}
          </div>
        )}

        {/* 2 & 3. Context Budget Hero + True-Proportion 9px Linear Bar */}
        <section className="space-y-3.5">
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div className="flex items-baseline gap-3 flex-wrap">
              <div className="text-[43px] leading-[1.05] font-normal tracking-[-0.025em] text-[var(--text-primary)] tabular">
                <AnimatedNumber value={budget.simTotal} />
              </div>
              <div className="text-[13px] text-[var(--text-secondary)] space-x-2">
                <span>估算常驻 tokens</span>
                <span className="text-[var(--border)]">·</span>
                <span className="tabular text-[var(--text-primary)] font-medium">
                  {budget.totalPct.toFixed(1)}%
                </span>
                <span>/ {formatTokens(windowTokens)} 窗口</span>
                {budget.delta !== 0 && (
                  <span
                    className={`tabular font-medium ${
                      budget.delta < 0 ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                    }`}
                  >
                    （模拟 {budget.delta < 0 ? '' : '+'}
                    {formatExact(budget.delta)}）
                  </span>
                )}
              </div>
            </div>

            <div className="text-[12.5px] text-[var(--text-secondary)] tabular">
              可释放开销{' '}
              <span className="text-[var(--text-primary)] font-medium">
                ≈{formatExact(budget.releasable)}
              </span>{' '}
              tokens
            </div>
          </div>

          {/* Strictly true-proportion 9px linear bar (NO artificial inflation!) */}
          <div
            className="h-[9px] w-full rounded-[3px] overflow-hidden flex bg-[var(--bar-track)]"
            role="img"
            aria-label={`上下文窗口占用 ${budget.totalPct.toFixed(1)}%`}
          >
            {budget.skillPct > 0 && (
              <div
                style={{
                  width: `${budget.skillPct}%`,
                  background: 'var(--bar-skill)',
                }}
                className="h-full transition-[width] duration-200 ease-out"
                title={`Skills: ≈${formatExact(budget.skillTokens)} tokens (${budget.skillPct.toFixed(2)}%)`}
              />
            )}
            {budget.mcpPct > 0 && (
              <div
                style={{
                  width: `${budget.mcpPct}%`,
                  background: 'var(--bar-mcp)',
                }}
                className="h-full transition-[width] duration-200 ease-out"
                title={`MCP: ≈${formatExact(budget.mcpTokens)} tokens (${budget.mcpPct.toFixed(2)}%)`}
              />
            )}
            {budget.otherPct > 0 && (
              <div
                style={{
                  width: `${budget.otherPct}%`,
                  background: 'var(--bar-other)',
                }}
                className="h-full transition-[width] duration-200 ease-out"
                title={`基础及其他: ≈${formatExact(budget.otherTokens)} tokens (${budget.otherPct.toFixed(2)}%)`}
              />
            )}
          </div>

          {/* Breakdown legend */}
          <div className="flex items-center gap-6 flex-wrap text-[12px] text-[var(--text-secondary)]">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full" style={{ background: 'var(--bar-skill)' }} />
              <span>Skills</span>
              <span className="tabular font-medium text-[var(--text-primary)]">
                ≈{formatExact(budget.skillTokens)}
              </span>
              <span className="tabular text-[var(--text-tertiary)]">
                ({budget.skillPct.toFixed(1)}%)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full" style={{ background: 'var(--bar-mcp)' }} />
              <span>MCP</span>
              <span className="tabular font-medium text-[var(--text-primary)]">
                ≈{formatExact(budget.mcpTokens)}
              </span>
              <span className="tabular text-[var(--text-tertiary)]">
                ({budget.mcpPct.toFixed(1)}%)
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full" style={{ background: 'var(--bar-other)' }} />
              <span>基础及其他</span>
              <span className="tabular font-medium text-[var(--text-primary)]">
                ≈{formatExact(budget.otherTokens)}
              </span>
              <span className="tabular text-[var(--text-tertiary)]">
                ({budget.otherPct.toFixed(1)}%)
              </span>
            </div>
            <span className="ml-auto text-[11.5px] text-[var(--text-tertiary)]">
              仅统计常驻元信息，正文按需加载；数值为字符密度估算，不等同实际账单
            </span>
          </div>

          {/* Verified Claude Code Skill Listing Budget Warning */}
          {claudeOverBudget && claudeBudget && (
            <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[12.5px] text-[var(--text-primary)]">
              <AlertTriangle size={14} className="text-[var(--warning)] shrink-0 mt-0.5" />
              <div>
                <span>
                  当前 Skills 常驻约 <strong className="tabular">{formatExact(budget.skillTokens)}</strong> tokens，超过{' '}
                  <strong className="tabular">{formatExact(claudeBudget.tokens)}</strong> 上限（{claudeBudget.source}），超出部分描述可能被截断。
                </span>
              </div>
            </div>
          )}
        </section>

        {/* 4. Category Tabs + Search + Filter + Simulation Mode */}
        <section className="space-y-3">
          <div className="flex items-center gap-3 flex-wrap border-b border-[var(--divider)] pb-2.5">
            <div className="flex items-center gap-1">
              {(
                [
                  ['skills', `Skills (${skillRows.length})`],
                  ['mcp', `MCP (${mcpRows.length})`],
                  ['other', `其他上下文 (${otherRows.length})`],
                ] as [ResourceTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`h-7 px-2.5 rounded-[var(--radius-md)] text-[13px] transition-colors cursor-pointer ${
                    tab === id
                      ? 'bg-[var(--surface)] text-[var(--text-primary)] font-medium border border-[var(--border)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[180px] max-w-[300px] ml-auto">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
              />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选当前列表 (Ctrl+F)"
                className="w-full h-7 pl-8 pr-2.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            {tab !== 'other' && (
              <div className="inline-flex items-center p-0.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)]">
                {(
                  [
                    ['all', '全部'],
                    ['enabled', '已启用'],
                    ['disabled', '未启用'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setStatusFilter(id)}
                    className={`h-6 px-2 rounded-[4px] text-[12px] cursor-pointer ${
                      statusFilter === id
                        ? 'bg-[var(--background)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <Button
              size="sm"
              variant={simMode ? 'primary' : 'secondary'}
              onClick={() => {
                if (simMode) {
                  setSimMode(false);
                  setSimOverrides({});
                } else {
                  setSimMode(true);
                }
              }}
            >
              <SlidersHorizontal size={12} />
              {simMode ? '退出模拟' : '模拟调整'}
            </Button>
          </div>

          {/* 5. Resource Rows (49px height, hairline dividers) */}
          {tab === 'skills' && (
            <div className="divide-y divide-[var(--divider)] border-b border-[var(--divider)]">
              {filteredSkills.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
                  {skillRows.length === 0
                    ? '仓库中暂无 Skill，可点击左侧「扫描导入」发现本机已有资源。'
                    : '没有匹配的 Skill。'}
                </div>
              ) : (
                filteredSkills.map((row) => {
                  const selected = row.skill && inspectedSkill?.id === row.skill.id;
                  const liveOn = row.skill
                    ? isSkillEnabledOnTarget(row.skill.id, row.target.id)
                    : row.effectiveEnabled;
                  const isSimChanged = row.simId in simOverrides && simOverrides[row.simId] !== liveOn;

                  return (
                    <div
                      key={row.key}
                      onClick={() => row.skill && openInspector(row.skill.id)}
                      onContextMenu={(e) => {
                        if (!row.skill) return;
                        e.preventDefault();
                        const sk = row.skill;
                        setCtxMenu({
                          x: e.clientX,
                          y: e.clientY,
                          items: [
                            { label: '查看详情', onSelect: () => openInspector(sk.id) },
                            {
                              label: liveOn ? `从 ${row.target.label} 停用` : `启用到 ${row.target.label}`,
                              disabled: !row.canToggle,
                              onSelect: () => toggleSkill(sk.id, row.target.id, !liveOn),
                            },
                            {
                              label: '打开所在文件夹',
                              dividerBefore: true,
                              onSelect: () =>
                                store.api
                                  .openFolder(sk.vaultPath)
                                  .catch((err) => showToast(String(err), { tone: 'error' })),
                            },
                          ],
                        });
                      }}
                      className={`h-[49px] px-2 -mx-2 rounded-[var(--radius-md)] flex items-center gap-3 transition-colors duration-75 ${
                        row.skill ? 'cursor-pointer' : ''
                      } ${
                        selected
                          ? 'bg-[var(--accent-soft)]/55'
                          : isSimChanged
                            ? 'bg-[var(--surface)]'
                            : 'hover:bg-[var(--hover)]'
                      }`}
                    >
                      {simMode && (
                        <Checkbox
                          checked={row.effectiveEnabled}
                          disabled={!row.canToggle}
                          ariaLabel={`模拟切换 ${row.name}`}
                          onChange={(checked) =>
                            setSimOverrides((prev) => ({ ...prev, [row.simId]: checked }))
                          }
                        />
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                            {row.name}
                          </span>
                          {row.target.kind === 'shared' && (
                            <span className="text-[11px] text-[var(--text-tertiary)] shrink-0">
                              .agents 共享
                            </span>
                          )}
                          {row.duplicate && <StatusTag tone="warning">多目录重复</StatusTag>}
                          {row.needsReload && !simMode && (
                            <StatusTag tone="accent">等待重载 · {row.needsReload}</StatusTag>
                          )}
                          {isSimChanged && (
                            <StatusTag tone={row.effectiveEnabled ? 'success' : 'warning'}>
                              {row.effectiveEnabled ? '拟启用' : '拟停用'}
                            </StatusTag>
                          )}
                        </div>
                        <p className="text-[12px] text-[var(--text-secondary)] truncate">
                          {row.description || '无描述'}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span
                          className="text-[12.5px] tabular text-[var(--text-secondary)] w-16 text-right"
                          title={
                            row.bodyTokens
                              ? `常驻 ≈${row.residentTokens} tokens · 按需正文 ≈${row.bodyTokens} tokens`
                              : undefined
                          }
                        >
                          ≈{formatExact(row.residentTokens)}
                        </span>

                        {/* Honest status vs real Switch — never fake a toggle for unmanageable resources */}
                        <div className="w-[108px] flex justify-end">
                          {row.stateKind === 'pending' ? (
                            <StatusTag tone="accent">正在处理</StatusTag>
                          ) : row.stateKind === 'external' ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={(e) => {
                                e.stopPropagation();
                                takeoverSkill(row.name);
                              }}
                            >
                              外部 · 接管
                            </Button>
                          ) : row.stateKind === 'index_only' ? (
                            <StatusTag tone="neutral">仅索引</StatusTag>
                          ) : row.stateKind === 'readonly' ? (
                            <StatusTag tone="neutral">只读残留</StatusTag>
                          ) : row.stateKind === 'conflict' ? (
                            <StatusTag tone="danger">冲突</StatusTag>
                          ) : row.stateKind === 'broken' ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (row.skill) toggleSkill(row.skill.id, row.target.id, true);
                              }}
                            >
                              失效 · 修复
                            </Button>
                          ) : simMode ? (
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              {row.effectiveEnabled ? '启用' : '停用'}
                            </span>
                          ) : (
                            <Switch
                              checked={liveOn}
                              ariaLabel={`切换 ${row.name}`}
                              onCheckedChange={(v) =>
                                row.skill && toggleSkill(row.skill.id, row.target.id, v)
                              }
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === 'mcp' && (
            <div className="divide-y divide-[var(--divider)] border-b border-[var(--divider)]">
              {filteredMcp.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-[var(--text-secondary)]">
                  未检测到 {activeAgent} 的 MCP Server 配置。
                </div>
              ) : (
                filteredMcp.map((row) => {
                  const isSimChanged =
                    row.simId in simOverrides && simOverrides[row.simId] !== row.liveOn;
                  return (
                    <div
                      key={row.src.id}
                      className="h-[49px] px-2 -mx-2 rounded-[var(--radius-md)] flex items-center gap-3 hover:bg-[var(--hover)]"
                    >
                      {simMode && (
                        <Checkbox
                          checked={row.effectiveEnabled}
                          disabled={!row.src.toggleable}
                          ariaLabel={`模拟切换 MCP ${row.src.label}`}
                          onChange={(checked) =>
                            setSimOverrides((prev) => ({ ...prev, [row.simId]: checked }))
                          }
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                            {row.src.label}
                          </span>
                          {row.src.note && (
                            <span className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                              {row.src.note}
                            </span>
                          )}
                          {row.needsReload && !simMode && (
                            <StatusTag tone="accent">等待重载 · {row.needsReload}</StatusTag>
                          )}
                          {isSimChanged && (
                            <StatusTag tone={row.effectiveEnabled ? 'success' : 'warning'}>
                              {row.effectiveEnabled ? '拟启用' : '拟停用'}
                            </StatusTag>
                          )}
                        </div>
                        {row.src.path && (
                          <div className="text-[11px] font-mono text-[var(--text-tertiary)] truncate">
                            {row.src.path}
                          </div>
                        )}
                      </div>

                      <span
                        className="text-[12.5px] tabular text-[var(--text-secondary)] shrink-0"
                        title={`完整工具 Schema 估算 ≈${formatExact(row.src.nominalTokens)} tokens`}
                      >
                        ≈{formatExact(row.effectiveEnabled ? row.estResident : 0)}
                      </span>

                      <div className="w-[108px] flex justify-end shrink-0">
                        {row.pending ? (
                          <StatusTag tone="accent">正在处理</StatusTag>
                        ) : !row.src.toggleable ? (
                          <StatusTag tone="neutral">只读展示</StatusTag>
                        ) : simMode ? (
                          <span className="text-[12px] text-[var(--text-secondary)]">
                            {row.effectiveEnabled ? '启用' : '停用'}
                          </span>
                        ) : (
                          <Switch
                            checked={row.liveOn}
                            ariaLabel={`切换 MCP ${row.src.label}`}
                            onCheckedChange={(v) =>
                              row.src.serverName && toggleMcp(row.src.agent, row.src.serverName, v)
                            }
                          />
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {tab === 'other' && (
            <div className="divide-y divide-[var(--divider)] border-b border-[var(--divider)]">
              {filteredOther.map((c: ContextSource) => (
                <div
                  key={c.id}
                  className="h-[49px] px-2 -mx-2 flex items-center gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                        {c.label}
                      </span>
                      <StatusTag tone="neutral">
                        {c.kind === 'baseline'
                          ? '系统基线'
                          : c.kind === 'memory'
                            ? '记忆文件'
                            : 'Subagent / 命令'}
                      </StatusTag>
                    </div>
                    <div className="text-[11.5px] text-[var(--text-tertiary)] truncate">
                      {c.path || c.note || '不可关闭的基础上下文来源'}
                    </div>
                  </div>
                  <span className="text-[12.5px] tabular text-[var(--text-secondary)] shrink-0">
                    ≈{formatExact(c.residentTokens)}
                  </span>
                  <div className="w-[108px] flex justify-end shrink-0">
                    <span className="text-[11.5px] text-[var(--text-tertiary)]">不可关闭</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Conflicts notice if any exist on disk */}
        {snap && snap.conflicts.length > 0 && (
          <section className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--warning)]">
              <AlertTriangle size={14} />
              <span>磁盘对账发现 {snap.conflicts.length} 项异常</span>
            </div>
            {snap.conflicts.map((c, idx) => (
              <div key={idx} className="text-[12px] text-[var(--text-secondary)]">
                <strong className="text-[var(--text-primary)]">{c.name}</strong> · {c.detail}
              </div>
            ))}
          </section>
        )}
      </div>

      {/* 6. On-demand Simulation / Batch Apply Action Bar */}
      {simMode && (
        <div className="px-6 py-3 border-t border-[var(--border)] bg-[var(--surface)] flex items-center gap-3 flex-wrap shrink-0">
          <div className="text-[12.5px] text-[var(--text-primary)] min-w-0 flex-1">
            {simChanges.total === 0 ? (
              <span className="text-[var(--text-secondary)]">
                勾选或取消资源，实时预览上下文预算变化（系统基线与只读项不参与模拟）。
              </span>
            ) : (
              <span>
                已选择 <strong>{simChanges.total}</strong> 项变更 · 预计{' '}
                <strong
                  className={
                    budget.delta <= 0 ? 'text-[var(--success)]' : 'text-[var(--warning)]'
                  }
                >
                  {budget.delta <= 0
                    ? `释放 ${formatExact(-budget.delta)}`
                    : `增加 ${formatExact(budget.delta)}`}{' '}
                  tokens
                </strong>
                {simChanges.affectedAgents.length > 0 && (
                  <span className="text-[var(--text-secondary)]">
                    {' '}
                    · 影响 {simChanges.affectedAgents.join('、')}
                  </span>
                )}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              disabled={simChanges.total === 0}
              onClick={() => {
                setProfileName(`${activeAgent} 精简场景`);
                setSaveProfileOpen(true);
              }}
            >
              <BookmarkPlus size={13} />
              保存为套装
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={simChanges.total === 0 || applyingSim}
              onClick={applySimulation}
            >
              <Check size={13} />
              {applyingSim ? '正在应用并验证…' : '确认应用'}
            </Button>
          </div>
        </div>
      )}

      {/* Custom Window Budget Modal */}
      <Modal
        open={showCustomWindow}
        onClose={() => setShowCustomWindow(false)}
        title="自定义上下文窗口预算"
        subtitle="按当前使用的模型设置真实上下文上限（单位：tokens）。"
        width="max-w-[400px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowCustomWindow(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const n = Number(customWindowDraft.replace(/[,\s]/g, ''));
                if (!Number.isFinite(n) || n < 8_000 || n > 10_000_000) {
                  showToast('请输入 8,000 到 10,000,000 之间的整数', { tone: 'error' });
                  return;
                }
                saveSettings({ windowPreset: Math.round(n) });
                setShowCustomWindow(false);
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <input
          value={customWindowDraft}
          onChange={(e) => setCustomWindowDraft(e.target.value)}
          placeholder="例如 128000 或 200000"
          className="w-full h-9 px-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[13px] tabular text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        />
      </Modal>

      {/* Save Simulation as Profile Modal */}
      <Modal
        open={saveProfileOpen}
        onClose={() => setSaveProfileOpen(false)}
        title="将模拟结果保存为配置套装"
        subtitle={`保存当前 ${activeAgent} 模拟启用的 Skills 与 MCP 组合。`}
        width="max-w-[420px]"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSaveProfileOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!profileName.trim()}
              onClick={saveSimulationAsProfile}
            >
              保存套装
            </Button>
          </>
        }
      >
        <input
          value={profileName}
          onChange={(e) => setProfileName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && profileName.trim()) saveSimulationAsProfile();
          }}
          placeholder="套装名称，例如：日常代码开发"
          className="w-full h-9 px-3 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--border)] text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        />
      </Modal>

      <ContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </div>
  );
}
