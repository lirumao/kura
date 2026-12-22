import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence, useSpring, useTransform, useReducedMotion } from 'motion/react';
import { LayoutDashboard, Layers, Bot, Package, ScrollText, Settings as SettingsIcon, Search, Plus, Minus, X, Moon, Sun,
  FolderOpen, Trash2, Undo2, RefreshCw, AlertTriangle, Check, ChevronRight, Plug, FileText } from 'lucide-react';
import { Button, Switch, Input, Chip, Meter } from './components/appica';
import { Card } from './components/ui/card';
import { Badge } from './components/ui/badge';
import { Checkbox } from './components/ui/checkbox';
import { Separator } from './components/ui/separator';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@appica/ui-react/dialog';
import { Tabs, TabsList, TabsTrigger } from '@appica/ui-react/tabs';
import { summarize, KIND_LABEL } from '../core/context';
import { PRODUCT_TITLE } from '../core/product';
import logoUrl from './assets/logo.svg';
import { presetDiff } from '../core/engine';
import { AGENT_TIMING } from '../core/registry';
import type { ContextSource, SkillRecord, Target } from '../core/types';

declare global { interface Window { api: Record<string, (...a: any[]) => Promise<any>> } }
const api = window.api;
const springFast = { type: 'spring' as const, stiffness: 520, damping: 38, mass: 0.8 };
const spring = { type: 'spring' as const, stiffness: 380, damping: 34, mass: 0.9 };
const springSlow = { type: 'spring' as const, stiffness: 260, damping: 30, mass: 1 };
const fmt = (n: number) => n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(Math.round(n));

function AnimatedNumber({ value }: { value: number }) {
  const s = useSpring(value, { stiffness: 90, damping: 20 });
  const text = useTransform(s, v => fmt(v));
  const [t, setT] = useState(fmt(value));
  useEffect(() => { s.set(value); return text.on('change', setT); }, [value]);
  return <span>{t}</span>;
}
function Ring({ pct, size = 92 }: { pct: number; size?: number }) {
  const r = (size - 10) / 2, c = 2 * Math.PI * r;
  return <svg width={size} height={size} className="-rotate-90">
    <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="var(--muted)" strokeWidth="7"/>
    <motion.circle cx={size/2} cy={size/2} r={r} fill="none" stroke="var(--indigo)" strokeWidth="7" strokeLinecap="round"
      strokeDasharray={c} animate={{ strokeDashoffset: c * (1 - Math.min(pct, 100) / 100) }} transition={spring}/>
  </svg>;
}

export default function App() {
  const [snap, setSnap] = useState<any>(null);
  const [view, setView] = useState('dashboard');
  const [agent, setAgent] = useState('Claude Code');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<SkillRecord | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [toast, setToast] = useState<{ msg: string; logId?: string; isError?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [discovered, setDiscovered] = useState<any[] | null>(null);
  const [presetModal, setPresetModal] = useState<any>(null);
  const [simulate, setSimulate] = useState<Set<string>>(new Set());
  const [loadError, setLoadError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [navDir, setNavDir] = useState(1);
  const reduceMotion = useReducedMotion();
  const searchRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<any>(null);

  const refresh = useCallback(async () => { setSnap(await api.snapshot()); }, []);
  useEffect(() => { refresh().catch(e => setLoadError(e.message)); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setView('all'); setTimeout(() => searchRef.current?.focus(), 60); }
      if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { document.documentElement.classList.toggle('dark', snap?.state?.settings?.theme === 'dark'); }, [snap]);
  function showToast(msg: string, logId?: string, isError = false) {
    setToast({ msg, logId, isError } as any); clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  }
  async function run(fn: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    try { const msg = await fn(); const fresh = await api.snapshot(); setSnap(fresh); showToast(msg, fresh?.state?.log?.[0]?.id); }
    catch (e: any) { showToast(e.message, undefined, true); await refresh().catch(() => {}); }
    finally { setBusy(false); }
  }
  const state = snap?.state; const targets: Target[] = snap?.targets || [];
  const skills: SkillRecord[] = state?.skills || [];
  const deployments = snap?.deployments || [];
  const depOf = (skillId: string, targetId: string) => deployments.find((d: any) => d.skillId === skillId && d.targetId === targetId);
  const enabledTargets = (s: SkillRecord) => targets.filter(t => depOf(s.id, t.id)?.state === 'enabled');
  const context: ContextSource[] = snap?.context || [];
  const agentSources = context.filter(c => c.agent === agent);
  const windowTokens = state?.settings?.windowPreset || 200000;
  const simSources = agentSources.map(c => simulate.has(c.id) ? { ...c, enabled: false } : c);
  const summary = useMemo(() => summarize(simSources, windowTokens), [snap, agent, simulate]);
  const baseSummary = useMemo(() => summarize(agentSources, windowTokens), [snap, agent]);
  const skillListing = agentSources.filter(c => c.kind === 'skill').reduce((a, c) => a + c.residentTokens, 0);

  const selectedFresh = selected ? skills.find(s => s.id === selected.id) || null : null;
  const filtered = skills.filter(s => {
    const q = query.toLowerCase();
    if (q && !(s.name + s.description + s.tags.join(' ')).toLowerCase().includes(q)) return false;
    if (filter === 'enabled') return enabledTargets(s).length > 0;
    if (filter === 'disabled') return enabledTargets(s).length === 0;
    if (filter === 'flagged') return s.health.length > 0;
    return true;
  });

  async function openDetail(s: SkillRecord) { setSelected(s); setDetail(await api.detail(s.id).catch(() => null)); }
  async function saveSettings(patch: any) {
    const next = { ...state, settings: { ...state.settings, ...patch } };
    await api.saveState(next); await refresh();
  }
  async function applyPreset(preset: any, mode: 'add' | 'switch') {
    const items: any[] = [];
    for (const tid of preset.targetIds) {
      const current = new Set(skills.filter(s => depOf(s.id, tid)?.state === 'enabled').map(s => s.id));
      const diff = presetDiff(preset.skillIds, current, mode, state.settings.alwaysOn || []);
      diff.enable.forEach(id => items.push({ skillId: id, targetId: tid, want: true }));
      diff.disable.forEach(id => items.push({ skillId: id, targetId: tid, want: false }));
    }
    setPresetModal(null);
    await run(async () => {
      const results = await api.batchToggle(items);
      const ok = results.filter((r: any) => r.ok).length;
      const fail = results.filter((r: any) => !r.ok);
      return `套装「${preset.name}」已应用 ${ok}/${results.length}${fail.length ? '，失败：' + fail[0].msg : ''}`;
    });
  }

  if (!snap) return <div className="h-screen grid place-items-center">
    <div className="text-center grid gap-4 justify-items-center">
      <img src={logoUrl} alt="" className="w-12 h-12 rounded-xl"/>
      {loadError
        ? <><p className="text-sm text-muted-foreground">扫描失败：{loadError}</p>
          <Button className="rounded-lg px-5" onClick={() => { setLoadError(''); refresh().catch(e => setLoadError(e.message)); }}>重试</Button></>
        : <p className="text-sm text-muted-foreground">正在扫描技能目录…</p>}
    </div></div>;
  const nav = [
    ['dashboard', '仪表盘', LayoutDashboard], ['all', '全部 Skill', Layers], ['agents', 'Agent', Bot],
    ['presets', '预设套装', Package], ['mcp', 'MCP', Plug], ['log', '日志', ScrollText], ['settings', '设置', SettingsIcon],
  ] as const;

  return <div className="h-screen flex flex-col">
    {/* 标题栏 */}
    <header className="drag h-10 shrink-0 flex items-center gap-3 px-4 border-b border-foreground/[0.06]">
      <img src={logoUrl} alt="" className="w-6 h-6 rounded-md"/>
      <span className="font-semibold tracking-tight">{PRODUCT_TITLE}</span><span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--vermillion)' }}/>
      <div className="flex-1"/>
      <div className="no-drag flex items-center gap-1">
        <Button variant="ghost" size="icon" className="rounded-lg" onClick={() => saveSettings({ theme: state.settings.theme === 'dark' ? 'light' : 'dark' })}>
          {state.settings.theme === 'dark' ? <Sun size={14}/> : <Moon size={14}/>}</Button>
        <Button variant="ghost" size="icon" className="rounded-lg" onClick={() => api.winMin()}><Minus size={14}/></Button>
        <Button variant="ghost" size="icon" className="rounded-lg" onClick={() => api.winMax()}><Plus size={14}/></Button>
        <Button variant="ghost" size="icon" className="rounded-lg" onClick={() => api.winClose()}><X size={14}/></Button>
      </div>
    </header>
    <div className="flex-1 flex min-h-0">
      {/* 侧边栏 */}
      <aside className="sidebar w-[220px] shrink-0 flex flex-col h-full px-3 py-3">
        {[['工作区', ['dashboard','all','presets']], ['集成', ['agents','mcp']]].map(([group, ids]: any) => (
          <div key={group} className="mb-3">
            <div className="px-2 pb-1.5 text-[11px] font-medium text-faint">{group}</div>
            <div className="grid gap-0.5">
            {nav.filter(n => ids.includes(n[0])).map(([id, label, Icon]) => (
              <button key={id} onClick={() => { setNavDir(nav.findIndex(n => n[0] === id) >= nav.findIndex(n => n[0] === view) ? 1 : -1); setView(id); setSelected(null); }}
                className={`relative flex items-center gap-2.5 px-2 h-8 rounded-md text-[13px] text-left transition-colors ${view === id ? 'font-semibold bg-card shadow-[0_1px_2px_rgba(0,0,0,.06)]' : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]'}`}>
                <Icon size={15} style={view === id ? { color: 'var(--indigo)' } : undefined}/><span>{label}</span>
                {id === 'all' && <span className="ml-auto text-xs text-faint tabular-nums">{skills.length}</span>}
              </button>))}
            </div>
          </div>))}
        <div className="mt-auto grid gap-0.5">
          {nav.filter(n => ['log','settings'].includes(n[0])).map(([id, label, Icon]) => (
            <button key={id} onClick={() => { setView(id); setSelected(null); }}
              className={`flex items-center gap-2.5 px-2 h-8 rounded-md text-[13px] text-left transition-colors ${view === id ? 'font-semibold bg-card shadow-[0_1px_2px_rgba(0,0,0,.06)]' : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]'}`}>
              <Icon size={15} style={view === id ? { color: 'var(--indigo)' } : undefined}/><span>{label}</span>
            </button>))}
          <div className="mt-2 flex items-center gap-2 rounded-lg border border-foreground/[0.07] bg-card px-2.5 h-9 text-xs text-muted-foreground">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"/>
            <span className="truncate">本地仓库 · 已启用 {skills.filter(sk => enabledTargets(sk).length > 0).length} 个</span>
            <button className="ml-auto shrink-0 hover:text-foreground" title="刷新" onClick={() => refresh()}><RefreshCw size={13}/></button>
          </div>
        </div>
      </aside>

      {/* 主区 */}
      <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-6 pb-6">
        <AnimatePresence mode="wait">
        <motion.div key={view} initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 10 * navDir }} animate={{ opacity: 1, y: 0 }} exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -8 * navDir }} transition={spring}>
        {view === 'dashboard' && <>
          <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">上下文</h1>
          <div className="flex gap-2 mt-5 items-center">
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar min-w-0 py-0.5">
            {[...new Set(context.map(c => c.agent))].map(a => (
              <Chip key={a} active={agent === a} onClick={() => { setAgent(a); setSimulate(new Set()); }}
                className={agent === a ? '!bg-[var(--indigo)] !text-white font-semibold' : ''}>{a}</Chip>))}
            </div>
            <div className="segmented shrink-0 ml-auto">
            {[200000, 1000000].map(w => (
              <button key={w} data-active={windowTokens === w} onClick={() => saveSettings({ windowPreset: w })}>{fmt(w)} 窗口</button>))}
            </div>
          </div>

          {AGENT_TIMING[agent] && <div className="text-xs text-muted-foreground mt-2">{agent} · {AGENT_TIMING[agent]}</div>}
          <Card className="rounded-xl border border-foreground/[0.07] mt-4 p-6">
            <div className="flex items-baseline gap-3 flex-wrap">
              <span className="text-4xl font-semibold tabular-nums tracking-tight"><AnimatedNumber value={summary.resident}/></span>
              <span className="text-sm text-muted-foreground">常驻 tokens（估算）· 占窗口 {summary.pct.toFixed(1)}% · 剩余 {fmt(summary.free)}</span>
            </div>
            <div className="mt-4">
                <div className="flex h-2 rounded-full overflow-hidden bg-muted">
                  {summary.categories.map((c, i) => (
                    <motion.div key={c.kind} animate={{ width: `${Math.max(c.pct, c.resident ? 0.6 : 0)}%` }} transition={spring}
                      style={{ background: ({skill:'var(--indigo)',mcp:'var(--indigo-soft)',baseline:'#86868B',memory:'#AEAEB2',subagent:'#C7C7CC',plugin:'#636366',hook:'#D1D1D6'} as Record<string,string>)[c.kind] || '#AEAEB2' }} title={`${c.label} ${fmt(c.resident)}`}/>))}
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 mt-4">
                  {summary.categories.map(c => (
                    <div key={c.kind} className="flex items-baseline gap-2 text-sm">
                      <span className="text-muted-foreground">{c.label}</span>
                      <span className="ml-auto font-semibold tabular-nums">{fmt(c.resident)}</span>
                      <span className="text-xs text-faint w-12 text-right">{c.pct.toFixed(1)}%</span>
                    </div>))}
                </div>
                {agent === 'Claude Code' && skillListing > 2000 && <div className="mt-4 text-sm rounded-lg px-4 py-3 bg-muted border-l-2" style={{ borderLeftColor: 'var(--vermillion)' }}>
                  Skill 占用 {fmt(skillListing)}，超过 2,000 上限。停用一些 skill。
                </div>}
                {simulate.size > 0 && <div className="mt-3 text-sm font-medium">关掉这 {simulate.size} 项，省 {fmt(baseSummary.resident - summary.resident)}/轮
                  <button className="ml-3 underline text-muted-foreground" onClick={() => setSimulate(new Set())}>清除</button></div>}
            </div>
          </Card>

          {skills.length === 0 && <Card className="rounded-xl border border-foreground/[0.07] mt-6 p-10 text-center shadow-[0_1px_3px_rgba(0,0,0,.04)]">
            <h3 className="font-bold text-lg">把 skills 收进仓库，按需启用</h3>
            <p className="text-sm text-muted-foreground mt-2">扫描这台电脑上各 Agent 的技能目录，一键接管。</p>
            <div className="flex gap-2 justify-center mt-6">
              <Button className="rounded-lg px-5" onClick={async () => setDiscovered(await api.discover().catch((e: any) => { showToast(e.message, undefined, true); return null; }))}>扫描导入</Button>
              <Button variant="secondary" className="rounded-lg px-5" onClick={() => run(() => api.seedDemo())}>载入示例</Button>
            </div></Card>}
          <h2 className="text-lg font-bold tracking-tight mt-8 mb-2">占用最大</h2>
          <div>
            {baseSummary.top.length === 0 && <p className="p-4 text-sm text-muted-foreground">暂无数据。</p>}
            {baseSummary.top.map((c, i) => (
              <div key={c.id}>
                {i > 0 && <Separator className="mx-4 data-[orientation=horizontal]:w-auto"/>}
                <label className="flex items-center gap-3 px-4 py-3 rounded-lg hover:bg-muted/60 cursor-pointer">
                  <Checkbox checked={simulate.has(c.id)} onCheckedChange={(v: boolean) => setSimulate(prev => { const n = new Set(prev); v ? n.add(c.id) : n.delete(c.id); return n; })}/>
                  <span className="text-xs text-muted-foreground w-16 shrink-0">{KIND_LABEL[c.kind]}</span>
                  <span className="font-medium truncate min-w-0">{c.label}</span>
                  <span className="ml-auto font-semibold shrink-0 tabular-nums">{fmt(c.residentTokens)}</span>
                </label>
              </div>))}
          </div>

          {(snap.conflicts?.length > 0) && <>
            <h2 className="text-lg font-bold tracking-tight mt-8 mb-3 flex items-center gap-2"><AlertTriangle size={18}/>需要处理</h2>
            <Card className="rounded-xl border border-foreground/[0.07] p-2 shadow-[0_1px_3px_rgba(0,0,0,.04)]">
              {snap.conflicts.map((c: any, i: number) => <div key={i} className="px-4 py-3 text-sm"><b>{c.name}</b><span className="text-muted-foreground"> · {c.detail}</span></div>)}
            </Card></>}
        </>}

        {(view === 'all' || view === 'agents') && <>
          <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">{view === 'all' ? '全部 Skill' : '按 Agent 管理'}</h1>
          <div className="flex gap-2 mt-4 items-center">
            <div className="relative flex-1 min-w-56">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground"/>
              <Input ref={searchRef} value={query} onChange={(e: any) => setQuery(e.target.value)} placeholder="搜索（Ctrl+K）"
                className="pl-9 h-8 rounded-lg bg-card border border-foreground/[0.07] text-[13px]"/>
            </div>
            <div className="segmented shrink-0">
            {[['all','全部'],['enabled','已启用'],['disabled','仓库中'],['flagged','有问题']].map(([id, label]) => (
              <button key={id} data-active={filter === id} onClick={() => setFilter(id)}>{label}</button>))}
            </div>
            <button disabled={busy} onClick={async () => setDiscovered(await api.discover().catch((e: any) => { showToast(e.message, undefined, true); return null; }))}
              className="h-8 px-3 rounded-lg bg-card border border-[#E4E4E7] dark:border-white/10 shadow-xs text-[13px] font-medium text-[#18181B] dark:text-zinc-100 hover:bg-[#F4F4F5] dark:hover:bg-white/[0.06] flex items-center gap-1.5 shrink-0 transition-colors">
              <RefreshCw size={14}/>扫描导入</button>
          </div>

          {skills.length === 0 && <Card className="rounded-xl border border-foreground/[0.07] mt-6 p-10 text-center shadow-[0_1px_3px_rgba(0,0,0,.04)]">
            <h3 className="font-bold text-lg">还没有 skill</h3>
            <div className="flex gap-2 justify-center mt-6">
              <Button className="rounded-lg px-5" onClick={async () => setDiscovered(await api.discover().catch((e: any) => { showToast(e.message, undefined, true); return null; }))}>扫描导入</Button>
              <Button variant="secondary" className="rounded-lg px-5" onClick={() => run(() => api.seedDemo())}>载入示例</Button>
            </div></Card>}

          <div className="mt-4 mb-6 bg-card border border-foreground/[0.07] rounded-xl overflow-hidden">
            {filtered.map((s, idx) => {
              const on = enabledTargets(s);
              const sharedOn = depOf(s.id, 'shared-agents')?.state === 'enabled';
              const status = !s.managed ? '仅索引，不可管理'
                : on.length ? `已启用 ${on.length} 处${sharedOn ? ' · 共享目录生效中' : ''}` : '仓库中';
              return <div key={s.id}>
                {idx > 0 && <div className="h-px bg-foreground/[0.06] ml-4"/>}
                <button onClick={() => openDetail(s)}
                  className={`w-full h-[76px] px-4 flex items-center gap-4 text-left hover:bg-muted/50 transition-colors ${selectedFresh?.id === s.id ? 'bg-muted/70' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold tracking-tight truncate">{s.name}</span>
                      {s.health.length > 0 && <span className="text-xs shrink-0" style={{ color: 'var(--vermillion)' }}>{s.health[0]}</span>}
                    </div>
                    <p className="text-[13px] text-muted-foreground truncate mt-0.5">{s.description || '无描述'}</p>
                  </div>
                  <span className="text-[13px] text-muted-foreground shrink-0 hidden md:block">{status}</span>
                  <span className="text-[13px] tabular-nums text-muted-foreground shrink-0 w-16 text-right">≈{s.residentTokens}</span>
                  <ChevronRight size={16} className="text-faint shrink-0"/>
                </button>
              </div>;
            })}
            {skills.length > 0 && filtered.length === 0 && <p className="text-center text-muted-foreground py-10 text-sm">没有匹配的 skill。</p>}
          </div>
        </>}

        {view === 'presets' && <Presets state={state} skills={skills} targets={targets} api={api} refresh={refresh} run={run} setPresetModal={setPresetModal} depOf={depOf}/>}
        {view === 'mcp' && <>
          <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">MCP</h1>
          <Card className="rounded-xl border border-foreground/[0.07] mt-6 mb-6 p-2">
            {context.filter(c => c.kind === 'mcp').map((c, i) => (
              <div key={c.id}>{i > 0 && <Separator className="mx-4 data-[orientation=horizontal]:w-auto"/>}
              <div className="flex items-center gap-4 px-4 h-14">
                <div className="min-w-0 flex-1">
                  <div className="flex gap-3 items-baseline flex-wrap"><span className="font-bold">{c.label}</span>
                    <span className="text-xs text-muted-foreground">{c.agent}</span>
                    <span className="text-xs text-muted-foreground tabular-nums" title={`完整 schema ≈${fmt(c.nominalTokens)}`}>≈{fmt(c.residentTokens)}</span>
                    {c.note && <span className="text-xs text-muted-foreground">{c.note}</span>}</div>
                </div>
                {c.toggleable
                  ? <Switch className="shrink-0" checked={c.enabled} disabled={busy} onCheckedChange={(v: boolean) => run(() => api.toggleMcp(c.agent, c.serverName, v))}/>
                  : <span className="text-xs text-muted-foreground shrink-0">在 {c.agent} 中管理</span>}
              </div></div>))}
            {context.filter(c => c.kind === 'mcp').length === 0 && <p className="text-muted-foreground text-sm py-8 text-center">未检测到 MCP。</p>}
          </Card>
        </>}
        {view === 'log' && <>
          <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">日志</h1>
          <Card className="rounded-xl border border-foreground/[0.07] mt-6 p-2 shadow-[0_1px_3px_rgba(0,0,0,.04)]">
            {state.log.length === 0 && <p className="p-4 text-sm text-muted-foreground">暂无操作。</p>}
            {state.log.map((l: any, i: number) => <div key={l.id}>
              {i > 0 && <Separator className="mx-4 data-[orientation=horizontal]:w-auto"/>}
              <div className="flex items-center gap-3 px-4 py-3 text-sm">
                <span className={`w-2 h-2 rounded-full shrink-0 ${l.status === 'done' ? 'bg-foreground' : l.status === 'failed' ? 'bg-destructive' : 'bg-muted-foreground'}`}/>
                <div className="min-w-0 flex-1"><div className="truncate">{l.summary}</div>
                  <div className="text-xs text-muted-foreground">{new Date(l.at).toLocaleString()}{l.error ? ' · ' + l.error : ''}{l.status === 'undone' ? ' · 已撤销' : ''}</div></div>
                {l.status === 'done' && l.inverse?.length > 0 &&
                  <Button variant="ghost" size="sm" className="rounded-lg" onClick={() => run(() => api.undo(l.id))}><Undo2 size={14}/>撤销</Button>}
              </div></div>)}
          </Card>
        </>}
        {view === 'settings' && <>
          <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">设置</h1>
          <Card className="rounded-xl border border-foreground/[0.07] mt-6 p-6 shadow-[0_1px_3px_rgba(0,0,0,.04)] grid gap-6">
            <div><div className="font-semibold">仓库位置</div>
              <div className="flex gap-2 mt-3"><Input readOnly value={state.settings.vaultPath} className="rounded-lg bg-muted border-0"/>
                <Button variant="secondary" className="rounded-lg shrink-0" onClick={() => api.openPath(state.settings.vaultPath)}><FolderOpen size={15}/>打开</Button></div></div>
            <Separator/>
            <div><div className="font-semibold">目标目录</div>
              <div className="grid gap-2 mt-3">{targets.map(t => (
                <div key={t.id} className="flex gap-2 text-sm items-baseline"><span className="font-medium w-36 shrink-0">{t.label}</span>
                  <span className="text-muted-foreground truncate text-xs">{t.path}</span></div>))}</div>
              <Button variant="secondary" className="rounded-lg mt-4" onClick={async () => {
                const dir = await api.pickDir(); if (!dir) return;
                const custom = [...state.settings.customTargets, { id: 'custom-' + Date.now(), label: dir.split(/[\\/]/).pop() || '自定义', path: dir, agents: ['自定义'], kind: 'custom' }];
                await saveSettings({ customTargets: custom }); showToast('已添加自定义目录');
              }}><Plus size={15}/>添加自定义目录</Button></div>
            <Separator/>
            <div className="flex items-center justify-between"><div><div className="font-semibold">深色模式</div>
</div>
              <Switch checked={state.settings.theme === 'dark'} onCheckedChange={(v: boolean) => saveSettings({ theme: v ? 'dark' : 'light' })}/></div>
          </Card>
        </>}
        </motion.div>
        </AnimatePresence>
      </main>

      {/* 详情面板 */}
      <AnimatePresence>
      {selectedFresh && <motion.aside initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }} transition={spring}
        className="fixed right-3 top-[52px] bottom-3 z-40 w-[368px] max-w-[92vw] bg-card border border-foreground/[0.08] rounded-xl shadow-[-12px_0_32px_rgba(0,0,0,.12)] flex flex-col min-h-0">
        <div className="flex items-start gap-2 px-5 pt-5 pb-3 shrink-0">
          <h2 className="text-lg font-semibold tracking-tight flex-1 break-all">{selectedFresh.name}</h2>
          <Button variant="ghost" size="icon" className="rounded-lg shrink-0" onClick={() => setSelected(null)}><X size={14}/></Button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-4 min-h-0"><p className="text-sm text-muted-foreground">{selectedFresh.description}</p>
        <div className="flex mt-6 border-y border-foreground/[0.07] divide-x divide-foreground/[0.07]">
          {[['常驻', selectedFresh.residentTokens], ['调用正文', selectedFresh.bodyTokens], ['文件', selectedFresh.fileCount]].map(([label, v]) => (
            <div key={label as string} className="flex-1 py-3 text-center"><div className="font-bold tabular-nums">{fmt(v as number)}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{label}{label !== '文件' ? ' tokens' : ' 个'}</div></div>))}
        </div>
        {selectedFresh.health.length > 0 && <div className="mt-4 text-sm bg-muted rounded-lg px-4 py-3 grid gap-1">
          {selectedFresh.health.map(h => <span key={h} className="flex gap-2"><AlertTriangle size={14} className="shrink-0 mt-0.5"/>{h}</span>)}</div>}
        <h3 className="font-semibold mt-6 mb-2 text-sm">启用到</h3>
        <div className="grid gap-0">
          {[...targets].sort((a, b) => {
            const rank = (t: any) => { const st = depOf(selectedFresh.id, t.id)?.state;
              return st === 'enabled' || st === 'external' || st === 'broken' ? 0 : ['shared-agents','claude'].includes(t.id) ? 1 : 2; };
            return rank(a) - rank(b);
          }).filter(t => { const st = depOf(selectedFresh.id, t.id)?.state;
            return st === 'enabled' || st === 'external' || st === 'broken' || ['shared-agents','claude'].includes(t.id); })
          .map(t => { const d = depOf(selectedFresh.id, t.id); const isOn = d?.state === 'enabled';
            return <div key={t.id} className="flex items-center gap-2 h-9 text-sm">
              <span className="flex-1 truncate">{t.label}</span>
              {d?.state === 'external' && <span className="text-xs text-destructive">外部真实目录</span>}
              {d?.state === 'broken' && <span className="text-xs text-destructive">链接失效</span>}
              <Switch checked={isOn} disabled={busy || !selectedFresh.managed || t.readonly} onCheckedChange={(v: boolean) => run(() => api.toggle(selectedFresh.id, t.id, v))}/>
            </div>; })}
        </div>
        <details className="mt-2 group">
          <summary className="text-[13px] text-muted-foreground flex items-center gap-1 cursor-pointer list-none py-1.5">其他目标<ChevronRight size={13} className="transition-transform group-open:rotate-90"/></summary>
          <div className="grid gap-0">
          {targets.filter(t => { const st = depOf(selectedFresh.id, t.id)?.state;
            return !(st === 'enabled' || st === 'external' || st === 'broken' || ['shared-agents','claude'].includes(t.id)); })
          .map(t => { const d = depOf(selectedFresh.id, t.id);
            return <div key={t.id} className="flex items-center gap-2 h-9 text-sm">
              <span className="flex-1 truncate text-muted-foreground">{t.label}{t.readonly ? '（只读残留检测）' : ''}</span>
              <Switch checked={false} disabled={busy || !selectedFresh.managed || t.readonly} onCheckedChange={(v: boolean) => run(() => api.toggle(selectedFresh.id, t.id, v))}/>
            </div>; })}
          </div>
        </details>
        <details className="mt-6 group">
          <summary className="font-semibold text-sm flex items-center gap-2 cursor-pointer list-none"><FileText size={14}/>SKILL.md<ChevronRight size={14} className="text-muted-foreground transition-transform group-open:rotate-90"/></summary>
          <pre className="text-xs bg-muted rounded-lg p-4 mt-2 whitespace-pre-wrap break-words max-h-72 overflow-y-auto">{detail?.markdown || '加载中…'}</pre>
        </details>
        <details className="mt-4 group">
          <summary className="font-semibold text-sm flex items-center gap-2 cursor-pointer list-none">文件（{detail?.files?.length ?? selectedFresh.fileCount}）<ChevronRight size={14} className="text-muted-foreground transition-transform group-open:rotate-90"/></summary>
          <div className="text-xs text-muted-foreground grid gap-1 mt-2">{(detail?.files || []).slice(0, 40).map((f: string) => <span key={f} className="truncate">{f}</span>)}</div>
        </details>
        </div>
        <div className="flex gap-2 px-5 py-4 border-t border-foreground/[0.07] shrink-0">
          <Button variant="secondary" className="rounded-lg flex-1" onClick={() => api.openPath(selectedFresh.vaultPath)}><FolderOpen size={15}/>打开文件夹</Button>
          {confirmDelete
            ? <Button className="rounded-lg flex-1 !bg-[var(--vermillion)] !text-white" onClick={() => { setConfirmDelete(false); run(async () => { const m = await api.deleteSkill(selectedFresh.id); setSelected(null); return m; }); }}>确认移入回收站</Button>
            : <button className="flex-1 text-sm font-medium" style={{ color: 'var(--vermillion)' }} onClick={() => setConfirmDelete(true)}>移入回收站</button>}
        </div>
      </motion.aside>}
      </AnimatePresence>
    </div>

    {/* 导入向导 */}
    <Dialog open={!!discovered} onOpenChange={o => !o && setDiscovered(null)}>
      <DialogContent className="rounded-2xl max-w-2xl">
        <DialogHeader><DialogTitle>扫描导入</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">接管后状态不变。仅索引只查看。</p>
        <div className="max-h-[50vh] overflow-y-auto grid gap-2">
          {discovered?.length === 0 && <p className="text-sm text-muted-foreground py-6 text-center">未在已知目录发现 skill。</p>}
          {discovered?.map((g: any) => (
            <div key={g.name} className="flex items-center gap-3 bg-muted/60 rounded-lg px-4 py-3">
              <div className="min-w-0 flex-1"><div className="font-semibold text-sm flex gap-2 items-center">{g.name}
                <Badge variant="secondary" className="rounded-md">≈{g.tokens} tokens</Badge>
                {g.known && <Badge variant="outline" className="rounded-md">已在仓库</Badge>}</div>
                <div className="text-xs text-muted-foreground truncate mt-0.5">{g.locations.map((l: any) => `${l.targetId}(${l.kind})`).join(' · ')}</div></div>
              {!g.known && <>
                <Button size="sm" className="rounded-lg" disabled={busy} onClick={() => run(async () => { const m = await api.takeover(g.name); setDiscovered(await api.discover()); return m; })}>接管</Button>
                <Button size="sm" variant="secondary" className="rounded-lg" disabled={busy} onClick={() => run(async () => { const m = await api.indexOnly(g.name); setDiscovered(await api.discover()); return m; })}>仅索引</Button>
              </>}
            </div>))}
        </div>
        <DialogFooter><Button variant="secondary" className="rounded-lg" onClick={() => setDiscovered(null)}>关闭</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    {/* 预设差异预览 */}
    <Dialog open={!!presetModal} onOpenChange={o => !o && setPresetModal(null)}>
      <DialogContent className="rounded-2xl">
        <DialogHeader><DialogTitle>应用套装「{presetModal?.name}」</DialogTitle></DialogHeader>
        {presetModal && (() => {
          let en = 0, dis = 0;
          for (const tid of presetModal.targetIds) {
            const cur = new Set(skills.filter(s => depOf(s.id, tid)?.state === 'enabled').map(s => s.id));
            const d = presetDiff(presetModal.skillIds, cur, 'switch', state.settings.alwaysOn || []);
            en += d.enable.length; dis += d.disable.length;
          }
          return <p className="text-sm text-muted-foreground">叠加启用：打开 {en} 处。切换到此套装：打开 {en} 处、关掉 {dis} 处。</p>;
        })()}
        <DialogFooter className="gap-2">
          <Button variant="secondary" className="rounded-lg" onClick={() => applyPreset(presetModal, 'add')}>叠加启用</Button>
          <Button className="rounded-lg" onClick={() => applyPreset(presetModal, 'switch')}>切换到此套装</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AnimatePresence>
    {toast && <motion.div initial={{ y: 24, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 24, opacity: 0 }} transition={spring}
      className="fixed bottom-5 right-5 z-50 bg-card/85 backdrop-blur-md text-foreground border border-foreground/[0.08] text-[13px] pl-4 pr-2 py-2.5 rounded-lg shadow-lg flex items-center gap-3 max-w-[80vw]">
      {toast.isError ? <AlertTriangle size={15} className="shrink-0"/> : <Check size={15} className="shrink-0"/>}
      <span className="truncate">{toast.msg}</span>
      {toast.logId && !toast.isError && <button className="underline shrink-0 px-1" onClick={() => { const id = toast.logId!; setToast(null); run(() => api.undo(id)); }}>撤销</button>}
      <button className="underline shrink-0 px-1" onClick={() => setToast(null)}>知道了</button>
    </motion.div>}
    </AnimatePresence>
  </div>;
}

function Presets({ state, skills, targets, api, refresh, run, setPresetModal, depOf }: any) {
  const [name, setName] = useState(''); const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedTargets, setPickedTargets] = useState<Set<string>>(new Set(['shared-agents', 'claude']));
  async function create() {
    if (!name.trim() || !picked.size) return;
    const presets = [...state.presets, { id: 'p' + Date.now(), name: name.trim(), skillIds: [...picked], targetIds: [...pickedTargets] }];
    await api.saveState({ ...state, presets }); setName(''); setPicked(new Set()); await refresh();
  }
  return <>
    <h1 className="text-[28px] leading-9 font-semibold tracking-tight pt-1">预设套装</h1>
    <div className="grid gap-3 mt-6">
      {state.presets.map((p: any) => {
        const tokens = skills.filter((s: any) => p.skillIds.includes(s.id)).reduce((a: number, s: any) => a + s.residentTokens, 0);
        return <Card key={p.id} className="rounded-xl border border-foreground/[0.07] p-6 shadow-[0_1px_3px_rgba(0,0,0,.04)] flex-row items-center gap-4">
          <div className="flex-1 min-w-0"><div className="font-bold">{p.name}</div>
            <div className="text-xs text-muted-foreground mt-1">{p.skillIds.length} 个 skill · 常驻 ≈{tokens} tokens · 部署到 {p.targetIds.map((id: string) => targets.find((t: any) => t.id === id)?.label || id).join('、')}</div></div>
          <Button className="rounded-lg px-5" onClick={() => setPresetModal(p)}>应用</Button>
          <Button variant="ghost" size="icon" className="rounded-lg" onClick={async () => { await api.saveState({ ...state, presets: state.presets.filter((x: any) => x.id !== p.id) }); await refresh(); }}><Trash2 size={15}/></Button>
        </Card>;
      })}
    </div>
    <Card className="rounded-xl border border-foreground/[0.07] mt-6 p-6 shadow-[0_1px_3px_rgba(0,0,0,.04)]">
      <h3 className="font-bold">新建套装</h3>
      <Input value={name} onChange={(e: any) => setName(e.target.value)} placeholder="套装名称" className="rounded-lg bg-muted border-0 mt-3 h-11"/>
      <div className="flex gap-2 mt-4 flex-wrap">
        {targets.filter((t: any) => ['shared-agents', 'claude'].includes(t.id) || t.kind === 'custom').map((t: any) => (
          <button key={t.id} onClick={() => setPickedTargets(prev => { const n = new Set(prev); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })}
            className={`px-3 py-2 rounded-lg text-xs ${pickedTargets.has(t.id) ? 'bg-foreground text-background font-semibold' : 'bg-muted text-muted-foreground'}`}>{t.label}</button>))}
      </div>
      <div className="grid gap-1 mt-4 max-h-64 overflow-y-auto">
        {skills.map((s: any) => <label key={s.id} className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-muted/60 cursor-pointer text-sm">
          <Checkbox checked={picked.has(s.id)} onCheckedChange={(v: boolean) => setPicked(prev => { const n = new Set(prev); v ? n.add(s.id) : n.delete(s.id); return n; })}/>
          <span className="font-medium">{s.name}</span><span className="text-muted-foreground truncate">{s.description}</span>
          <span className="ml-auto text-xs text-muted-foreground shrink-0">≈{s.residentTokens}</span></label>)}
        {skills.length === 0 && <p className="text-sm text-muted-foreground">先导入 skill。</p>}
      </div>
      <Button className="rounded-lg px-6 mt-4" onClick={create} disabled={!name.trim() || !picked.size}><Plus size={15}/>创建套装</Button>
    </Card>
  </>;
}
