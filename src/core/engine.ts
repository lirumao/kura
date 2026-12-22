import type { Deployment, DiskEntry, SkillRecord, Target } from './types';

export type Observed = 'ABSENT'|'LINK_TO_VAULT'|'LINK_ELSEWHERE'|'BROKEN_LINK'|'TRACKED_COPY_CLEAN'|'TRACKED_COPY_DIVERGED'|'EXTERNAL_REAL_DIR'|'EXTERNAL_FILE'|'PLUGIN_READONLY'|'UNKNOWN_ERROR';
export function normalizePath(p: string): string {
  let s = p.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replace(/^\\\?\?\\/, '').replace(/\\/g, '/');
  s = s.replace(/\/+$/, '');
  return s.toLowerCase();
}
export function samePath(a: string, b: string): boolean { return normalizePath(a) === normalizePath(b); }
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$/i;
export function validateSkillName(name: string): string | null {
  if (!name || name !== name.trim()) return '名称为空或含首尾空格';
  if (name.startsWith('.')) return '名称不能以点开头（扫描会跳过隐藏目录）';
  if (name.length > 100) return '名称过长';
  if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) return '名称含非法字符';
  if (/[. ]$/.test(name)) return '名称不能以点或空格结尾';
  if (RESERVED.test(name)) return '名称是 Windows 保留名';
  return null;
}
/** 由磁盘条目判定 observed 状态。trackedCopies: path(normalized)->hash */
export function observe(entry: DiskEntry | undefined, skill: SkillRecord, trackedHash?: string): Observed {
  if (!entry) return 'ABSENT';
  if (entry.kind === 'broken-link') return 'BROKEN_LINK';
  if (entry.kind === 'link') return entry.linkTarget && samePath(entry.linkTarget, skill.vaultPath) ? 'LINK_TO_VAULT' : 'LINK_ELSEWHERE';
  if (entry.kind === 'copy') return trackedHash && trackedHash === skill.hash ? 'TRACKED_COPY_CLEAN' : 'TRACKED_COPY_DIVERGED';
  if (entry.kind === 'file') return 'EXTERNAL_FILE';
  return 'EXTERNAL_REAL_DIR';
}
export interface PlanStep { skillId: string; targetId: string; action: 'ensure-link'|'ensure-absent'|'noop'|'conflict'; observed: Observed; reason: string }
export function planToggle(skill: SkillRecord, target: Target, entry: DiskEntry | undefined, wantEnabled: boolean, trackedHash?: string): PlanStep {
  const obs = observe(entry, skill, trackedHash);
  const base = { skillId: skill.id, targetId: target.id, observed: obs };
  if (target.readonly) return { ...base, action: 'conflict', reason: '只读来源，不可启停' };
  const brokenOwned = obs === 'BROKEN_LINK' && !!entry?.linkTarget && samePath(entry.linkTarget, skill.vaultPath);
  if (wantEnabled) {
    if (obs === 'LINK_TO_VAULT' || obs === 'TRACKED_COPY_CLEAN') return { ...base, action: 'noop', reason: '已启用（幂等）' };
    if (obs === 'ABSENT' || brokenOwned) return { ...base, action: 'ensure-link', reason: brokenOwned ? '修复失效的自有链接' : '创建链接部署' };
    return { ...base, action: 'conflict', reason: `目标位置存在 ${obs}，拒绝覆盖` };
  }
  if (obs === 'ABSENT') return { ...base, action: 'noop', reason: '已停用（幂等）' };
  if (obs === 'LINK_TO_VAULT' || obs === 'TRACKED_COPY_CLEAN' || brokenOwned) return { ...base, action: 'ensure-absent', reason: '移除自有部署' };
  return { ...base, action: 'conflict', reason: `${obs} 不是自有部署，拒绝自动删除` };
}
export function deploymentState(skill: SkillRecord, target: Target, entry: DiskEntry | undefined, trackedHash?: string): Deployment {
  const obs = observe(entry, skill, trackedHash);
  const map: Record<Observed, Deployment['state']> = {
    ABSENT: 'disabled', LINK_TO_VAULT: 'enabled', TRACKED_COPY_CLEAN: 'enabled',
    BROKEN_LINK: 'broken', LINK_ELSEWHERE: 'conflict', TRACKED_COPY_DIVERGED: 'conflict',
    EXTERNAL_REAL_DIR: 'external', EXTERNAL_FILE: 'conflict', PLUGIN_READONLY: 'external', UNKNOWN_ERROR: 'conflict',
  };
  return { skillId: skill.id, targetId: target.id, state: map[obs], detail: obs };
}
export interface Conflict { name: string; kind: string; detail: string }
export function detectConflicts(entries: DiskEntry[], skills: SkillRecord[]): Conflict[] {
  const out: Conflict[] = [];
  const byName = new Map<string, DiskEntry[]>();
  for (const e of entries) { const k = e.name.toLowerCase(); byName.set(k, [...(byName.get(k) || []), e]); }
  for (const [name, list] of byName) {
    const real = list.filter(e => e.kind === 'real');
    if (real.length > 1) out.push({ name, kind: 'duplicate-real', detail: `${real.length} 处真实目录同名，可能重复加载占双份上下文` });
    if (list.some(e => e.kind === 'broken-link')) out.push({ name, kind: 'broken-link', detail: '存在失效链接' });
  }
  const skillNames = new Map<string, number>();
  for (const s of skills) skillNames.set(s.name.toLowerCase(), (skillNames.get(s.name.toLowerCase()) || 0) + 1);
  for (const [name, n] of skillNames) if (n > 1) out.push({ name, kind: 'vault-duplicate', detail: `仓库内 ${n} 个同名 skill` });
  return out;
}
/** 预设差异计划 */
export function presetDiff(presetSkillIds: string[], currentEnabled: Set<string>, mode: 'add'|'switch', alwaysOn: string[]) {
  const want = new Set(presetSkillIds);
  const enable = [...want].filter(id => !currentEnabled.has(id));
  const disable = mode === 'switch' ? [...currentEnabled].filter(id => !want.has(id) && !alwaysOn.includes(id)) : [];
  return { enable, disable };
}
