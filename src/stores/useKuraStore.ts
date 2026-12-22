import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getKuraApi } from '../services/kuraApi';
import type {
  AgentInfo,
  BatchItemResult,
  BatchToggleItem,
  ContextSource,
  Deployment,
  DiscoveredGroup,
  NavSpace,
  Preset,
  Settings,
  SkillDetail,
  SkillMetaPatch,
  SkillRecord,
  Snapshot,
  Target,
} from '../types/kura';

export interface ToastNotice {
  id: number;
  msg: string;
  logId?: string;
  tone: 'ok' | 'error' | 'info';
}

export interface PendingToggle {
  want: boolean;
  startedAt: number;
}

export interface ReloadHint {
  agent: string;
  timing: string;
  at: number;
}

const STORAGE_KEYS = {
  sidebarWidth: 'kura.sidebarWidth',
  inspectorWidth: 'kura.inspectorWidth',
  lastAgent: 'kura.lastAgent',
  vaultFilter: 'kura.vaultFilter',
  vaultSort: 'kura.vaultSort',
};

function readNum(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
  } catch {}
  return fallback;
}

export function useKuraStore() {
  const api = useMemo(() => getKuraApi(), []);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [space, setSpace] = useState<NavSpace>('workspace');
  const [activeAgent, setActiveAgentState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.lastAgent) || '';
    } catch {
      return '';
    }
  });

  // Per-resource optimistic UI state: key -> desired state while Rust disk op runs
  // Key format: `skill:${skillId}:${targetId}` or `mcp:${agent}:${serverName}`
  const [pendingOps, setPendingOps] = useState<Record<string, PendingToggle>>({});
  // Tracks recently mutated resources waiting for Agent reload
  const [reloadHints, setReloadHints] = useState<Record<string, ReloadHint>>({});

  // Inspector state with monotonic request counter to prevent race conditions!
  const [inspectedSkillId, setInspectedSkillId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailReqSeq = useRef(0);

  // Resizable panels persisted in localStorage
  const [sidebarWidth, setSidebarWidthState] = useState(() =>
    readNum(STORAGE_KEYS.sidebarWidth, 166, 148, 260),
  );
  const [inspectorWidth, setInspectorWidthState] = useState(() =>
    readNum(STORAGE_KEYS.inspectorWidth, 380, 320, 560),
  );

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredGroup[] | null>(null);
  const [discovering, setDiscovering] = useState(false);

  const showToast = useCallback(
    (msg: string, opts?: { logId?: string; tone?: 'ok' | 'error' | 'info' }) => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      setToast({
        id: Date.now(),
        msg,
        logId: opts?.logId,
        tone: opts?.tone ?? 'ok',
      });
      toastTimer.current = window.setTimeout(() => setToast(null), 5500);
    },
    [],
  );

  const setSidebarWidth = useCallback((w: number) => {
    const clamped = Math.max(148, Math.min(260, Math.round(w)));
    setSidebarWidthState(clamped);
    try {
      localStorage.setItem(STORAGE_KEYS.sidebarWidth, String(clamped));
    } catch {}
  }, []);

  const setInspectorWidth = useCallback((w: number) => {
    const clamped = Math.max(320, Math.min(560, Math.round(w)));
    setInspectorWidthState(clamped);
    try {
      localStorage.setItem(STORAGE_KEYS.inspectorWidth, String(clamped));
    } catch {}
  }, []);

  const refresh = useCallback(async () => {
    try {
      const fresh = await api.snapshot();
      setSnap(fresh);
      setLoadError('');
      setActiveAgentState((prev) => {
        const persisted = fresh.state.settings.lastAgent;
        const candidate = prev || persisted;
        if (candidate && fresh.agents.some((a) => a.name === candidate)) {
          return candidate;
        }
        const firstDetected = fresh.agents.find((a) => a.detected);
        return firstDetected?.name || fresh.agents[0]?.name || 'Claude Code';
      });
      return fresh;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLoadError(msg);
      throw e;
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  // Listen to backend debounced filesystem events and tray switches
  useEffect(() => {
    let unlistenFs: (() => void) | null = null;
    let unlistenTray: (() => void) | null = null;
    let timer: number | null = null;

    api
      .onFsChanged(() => {
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          refresh().catch(() => {});
        }, 250);
      })
      .then((fn) => {
        unlistenFs = fn;
      })
      .catch(() => {});

    api
      .onTrayProfileApplied(() => {
        refresh().catch(() => {});
      })
      .then((fn) => {
        unlistenTray = fn;
      })
      .catch(() => {});

    return () => {
      if (timer) window.clearTimeout(timer);
      unlistenFs?.();
      unlistenTray?.();
    };
  }, [api, refresh]);

  // Apply light / dark / system theme
  useEffect(() => {
    const mode = snap?.state.settings.theme ?? 'system';
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      const isDark = mode === 'dark' || (mode === 'system' && !!mq?.matches);
      document.documentElement.classList.toggle('dark', isDark);
    };
    apply();
    if (mode === 'system' && mq) {
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [snap?.state.settings.theme]);

  const setActiveAgent = useCallback(
    (name: string) => {
      setActiveAgentState(name);
      try {
        localStorage.setItem(STORAGE_KEYS.lastAgent, name);
      } catch {}
      if (snap && snap.state.settings.lastAgent !== name) {
        const nextSettings: Settings = { ...snap.state.settings, lastAgent: name };
        api.saveState({ settings: nextSettings }).catch(() => {});
      }
    },
    [api, snap],
  );

  // Race-condition-safe skill detail loader
  const openInspector = useCallback(
    (skillId: string | null) => {
      setInspectedSkillId(skillId);
      if (!skillId) {
        setDetail(null);
        setDetailLoading(false);
        return;
      }
      const seq = ++detailReqSeq.current;
      setDetailLoading(true);
      api
        .skillDetail(skillId)
        .then((res) => {
          if (detailReqSeq.current === seq) {
            setDetail(res);
          }
        })
        .catch(() => {
          if (detailReqSeq.current === seq) {
            setDetail(null);
          }
        })
        .finally(() => {
          if (detailReqSeq.current === seq) {
            setDetailLoading(false);
          }
        });
    },
    [api],
  );

  // Optimistic toggle for a Skill on a Target (pending -> confirmed / rollback on error)
  const toggleSkill = useCallback(
    async (skillId: string, targetId: string, want: boolean) => {
      const opKey = `skill:${skillId}:${targetId}`;
      if (pendingOps[opKey]) return;

      setPendingOps((prev) => ({ ...prev, [opKey]: { want, startedAt: Date.now() } }));
      try {
        const res = await api.toggleSkill(skillId, targetId, want);
        const fresh = await refresh();
        // Record reload hint for affected agents
        const target = fresh?.targets.find((t) => t.id === targetId);
        if (target && fresh) {
          const hints: Record<string, ReloadHint> = {};
          for (const agName of target.agents) {
            const ag = fresh.agents.find((a) => a.name === agName);
            if (ag && !ag.timing.includes('热更新')) {
              hints[`skill:${skillId}:${targetId}`] = {
                agent: ag.name,
                timing: ag.timing,
                at: Date.now(),
              };
            }
          }
          if (Object.keys(hints).length > 0) {
            setReloadHints((prev) => ({ ...prev, ...hints }));
          }
        }
        showToast(res.msg, { logId: res.logId, tone: 'ok' });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        showToast(msg, { tone: 'error' });
        await refresh().catch(() => {});
      } finally {
        setPendingOps((prev) => {
          const next = { ...prev };
          delete next[opKey];
          return next;
        });
      }
    },
    [api, pendingOps, refresh, showToast],
  );

  // Optimistic toggle for an MCP server
  const toggleMcp = useCallback(
    async (agent: string, server: string, want: boolean) => {
      const opKey = `mcp:${agent}:${server}`;
      if (pendingOps[opKey]) return;

      setPendingOps((prev) => ({ ...prev, [opKey]: { want, startedAt: Date.now() } }));
      try {
        const res = await api.toggleMcp(agent, server, want);
        const fresh = await refresh();
        const ag = fresh?.agents.find((a) => a.name === agent);
        if (ag) {
          setReloadHints((prev) => ({
            ...prev,
            [opKey]: { agent, timing: ag.timing, at: Date.now() },
          }));
        }
        showToast(res.msg, { logId: res.logId, tone: 'ok' });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        showToast(msg, { tone: 'error' });
        await refresh().catch(() => {});
      } finally {
        setPendingOps((prev) => {
          const next = { ...prev };
          delete next[opKey];
          return next;
        });
      }
    },
    [api, pendingOps, refresh, showToast],
  );

  const batchToggle = useCallback(
    async (items: BatchToggleItem[]): Promise<BatchItemResult[]> => {
      const keys = items.map((it) => `skill:${it.skillId}:${it.targetId}`);
      setPendingOps((prev) => {
        const next = { ...prev };
        items.forEach((it, idx) => {
          next[keys[idx]] = { want: it.want, startedAt: Date.now() };
        });
        return next;
      });
      try {
        const results = await api.batchToggle(items);
        await refresh();
        const okCount = results.filter((r) => r.ok).length;
        const failCount = results.length - okCount;
        showToast(
          failCount === 0
            ? `已完成 ${okCount} 项变更`
            : `已完成 ${okCount}/${results.length} 项，${failCount} 项失败`,
          {
            tone: failCount === 0 ? 'ok' : 'error',
            logId: results.length === 1 ? results[0].logId : undefined,
          },
        );
        return results;
      } finally {
        setPendingOps((prev) => {
          const next = { ...prev };
          keys.forEach((k) => delete next[k]);
          return next;
        });
      }
    },
    [api, refresh, showToast],
  );

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      if (!snap) return;
      const next: Settings = { ...snap.state.settings, ...patch };
      await api.saveState({ settings: next });
      await refresh();
    },
    [api, refresh, snap],
  );

  const savePresets = useCallback(
    async (presets: Preset[]) => {
      await api.saveState({ presets });
      await refresh();
    },
    [api, refresh],
  );

  const updateSkillMeta = useCallback(
    async (patch: SkillMetaPatch) => {
      const updated = await api.updateSkillMeta(patch);
      await refresh();
      if (inspectedSkillId === patch.skillId) {
        setDetail((prev) => (prev ? { ...prev, skill: updated } : prev));
      }
      return updated;
    },
    [api, inspectedSkillId, refresh],
  );

  const undoOperation = useCallback(
    async (logId: string) => {
      try {
        const msg = await api.undoOperation(logId);
        await refresh();
        showToast(msg, { tone: 'ok' });
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
      }
    },
    [api, refresh, showToast],
  );

  const deleteSkill = useCallback(
    async (skillId: string) => {
      try {
        const msg = await api.deleteSkill(skillId);
        if (inspectedSkillId === skillId) openInspector(null);
        await refresh();
        showToast(msg, { tone: 'ok' });
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
      }
    },
    [api, inspectedSkillId, openInspector, refresh, showToast],
  );

  const runDiscover = useCallback(
    async (openModal = true) => {
      if (openModal) setScanOpen(true);
      setDiscovering(true);
      try {
        const res = await api.discover();
        setDiscovered(res);
        return res;
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
        return [];
      } finally {
        setDiscovering(false);
      }
    },
    [api, showToast],
  );

  const takeoverSkill = useCallback(
    async (name: string) => {
      try {
        const msg = await api.takeover(name);
        await refresh();
        const freshDisc = await api.discover().catch(() => null);
        if (freshDisc) setDiscovered(freshDisc);
        showToast(msg, { tone: 'ok' });
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
      }
    },
    [api, refresh, showToast],
  );

  const indexOnlySkill = useCallback(
    async (name: string) => {
      try {
        const msg = await api.indexOnly(name);
        await refresh();
        const freshDisc = await api.discover().catch(() => null);
        if (freshDisc) setDiscovered(freshDisc);
        showToast(msg, { tone: 'ok' });
      } catch (e) {
        showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
      }
    },
    [api, refresh, showToast],
  );

  const seedDemo = useCallback(async () => {
    try {
      const msg = await api.seedDemo();
      await refresh();
      showToast(msg, { tone: 'ok' });
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), { tone: 'error' });
    }
  }, [api, refresh, showToast]);

  // Derived helpers
  const targets: Target[] = snap?.targets ?? [];
  const agents: AgentInfo[] = snap?.agents ?? [];
  const skills: SkillRecord[] = snap?.state.skills ?? [];
  const presets: Preset[] = snap?.state.presets ?? [];
  const deployments: Deployment[] = snap?.deployments ?? [];
  const contextSources: ContextSource[] = snap?.context ?? [];

  const depOf = useCallback(
    (skillId: string, targetId: string): Deployment | undefined =>
      deployments.find((d) => d.skillId === skillId && d.targetId === targetId),
    [deployments],
  );

  const isSkillEnabledOnTarget = useCallback(
    (skillId: string, targetId: string): boolean => {
      const pending = pendingOps[`skill:${skillId}:${targetId}`];
      if (pending) return pending.want;
      return depOf(skillId, targetId)?.state === 'enabled';
    },
    [depOf, pendingOps],
  );

  const isMcpEnabled = useCallback(
    (src: ContextSource): boolean => {
      if (src.serverName) {
        const pending = pendingOps[`mcp:${src.agent}:${src.serverName}`];
        if (pending) return pending.want;
      }
      return src.enabled;
    },
    [pendingOps],
  );

  const inspectedSkill = useMemo(
    () => (inspectedSkillId ? skills.find((s) => s.id === inspectedSkillId) ?? null : null),
    [inspectedSkillId, skills],
  );

  return {
    api,
    snap,
    loading,
    loadError,
    space,
    setSpace,
    activeAgent,
    setActiveAgent,
    targets,
    agents,
    skills,
    presets,
    deployments,
    contextSources,
    pendingOps,
    reloadHints,
    inspectedSkill,
    detail,
    detailLoading,
    openInspector,
    sidebarWidth,
    setSidebarWidth,
    inspectorWidth,
    setInspectorWidth,
    toast,
    setToast,
    showToast,
    scanOpen,
    setScanOpen,
    discovered,
    discovering,
    runDiscover,
    refresh,
    toggleSkill,
    toggleMcp,
    batchToggle,
    saveSettings,
    savePresets,
    updateSkillMeta,
    undoOperation,
    deleteSkill,
    takeoverSkill,
    indexOnlySkill,
    seedDemo,
    depOf,
    isSkillEnabledOnTarget,
    isMcpEnabled,
  };
}

export type KuraStore = ReturnType<typeof useKuraStore>;
