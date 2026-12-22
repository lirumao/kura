import * as fs from 'fs'; import * as path from 'path';
import type { AppState, LogEntry } from '../core/types';

export function defaultState(defaultVault: string): AppState {
  return { skills: [], presets: [], log: [], trackedCopies: {},
    settings: { vaultPath: defaultVault, customTargets: [], theme: 'light', windowPreset: 200000, alwaysOn: [] } };
}
/** 容错规范化：字段缺失/类型不对时补默认，绝不因状态不一致崩溃无法启动 */
export function normalizeState(raw: any, defaultVault: string): AppState {
  const d = defaultState(defaultVault);
  if (!raw || typeof raw !== 'object') return d;
  const arr = (v: any) => Array.isArray(v) ? v : [];
  const s = (raw.settings && typeof raw.settings === 'object') ? raw.settings : {};
  return {
    skills: arr(raw.skills).filter((x: any) => x && x.id && x.name && x.vaultPath).map((x: any) => Object.assign({
      description: '', source: '', importedAt: '', managed: true, bodyTokens: 0,
      residentTokens: 0, fileCount: 0, sizeBytes: 0, hash: '', hasScripts: false,
    }, x, { tags: arr(x.tags), health: arr(x.health) })),
    presets: arr(raw.presets).filter((x: any) => x && x.id && Array.isArray(x.skillIds))
      .map((x: any) => Object.assign({ name: '套装' }, x, { targetIds: arr(x.targetIds) })),
    log: arr(raw.log).filter((x: any) => x && x.id),
    trackedCopies: (raw.trackedCopies && typeof raw.trackedCopies === 'object' && !Array.isArray(raw.trackedCopies))
      ? Object.fromEntries(Object.entries(raw.trackedCopies).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {},
    settings: {
      vaultPath: typeof s.vaultPath === 'string' && s.vaultPath ? s.vaultPath : d.settings.vaultPath,
      customTargets: arr(s.customTargets).filter((x: any) => x && x.id && x.path).map((x: any) => ({ label: '自定义', agents: ['自定义'], kind: 'custom', ...x })),
      theme: s.theme === 'dark' ? 'dark' : 'light',
      windowPreset: s.windowPreset === 1000000 ? 1000000 : 200000,
      alwaysOn: arr(s.alwaysOn).filter((x: any) => typeof x === 'string'),
    },
  };
}
/**
 * 改名迁移：新 userData 没有 state.json、旧目录有 → 复制 state/.bak/wal 过来（不删旧的）。
 * 返回实际迁移的来源目录或 null。
 */
export function migrateLegacyUserData(newDir: string, legacyDirs: string[]): string | null {
  try {
    if (fs.existsSync(path.join(newDir, 'state.json'))) return null;
    for (const legacy of legacyDirs) {
      if (!legacy || path.resolve(legacy) === path.resolve(newDir)) continue;
      if (!fs.existsSync(path.join(legacy, 'state.json'))) continue;
      fs.mkdirSync(newDir, { recursive: true });
      for (const f of ['state.json', 'state.json.bak', 'wal.jsonl']) {
        const src = path.join(legacy, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(newDir, f));
      }
      return legacy;
    }
  } catch { /* 迁移失败不阻塞启动 */ }
  return null;
}
export class Store {
  state: AppState; private file: string; private wal: string;
  recoveredFromBackup = false;
  constructor(dir: string, defaultVault: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'state.json'); this.wal = path.join(dir, 'wal.jsonl');
    let raw: any = null;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch {
      try { raw = JSON.parse(fs.readFileSync(this.file + '.bak', 'utf8')); this.recoveredFromBackup = true; }
      catch { raw = null; }
    }
    this.state = normalizeState(raw, defaultVault);
    if (this.recoveredFromBackup) { this.skipBakOnce = true; this.save(); }
  }
  private skipBakOnce = false;
  save() {
    const tmp = this.file + '.tmp-' + process.pid;
    const fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, JSON.stringify(this.state, null, 2)); fs.fsyncSync(fd); fs.closeSync(fd);
    // 从 .bak 恢复后的第一次保存：主文件是损坏的，绝不能拿它覆盖 .bak
    if (!this.skipBakOnce) { try { fs.copyFileSync(this.file, this.file + '.bak'); } catch {} }
    this.skipBakOnce = false;
    fs.renameSync(tmp, this.file);
  }
  walIntent(entry: LogEntry) {
    const fd = fs.openSync(this.wal, 'a');
    fs.writeSync(fd, JSON.stringify({ ...entry, status: 'intent' }) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd);
    this.state.log.unshift(entry); this.state.log = this.state.log.slice(0, 300); this.save();
  }
  walDone(id: string, status: 'done' | 'failed' | 'undone', error?: string) {
    const fd = fs.openSync(this.wal, 'a');
    fs.writeSync(fd, JSON.stringify({ id, status, error, at: new Date().toISOString() }) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd);
    const e = this.state.log.find(l => l.id === id); if (e) { e.status = status; if (error) e.error = error; }
    this.save();
  }
  recover(): LogEntry[] {
    try { if (fs.statSync(this.wal).size > 1024 * 1024) fs.renameSync(this.wal, this.wal + '.old'); } catch {}
    const stuck = this.state.log.filter(l => l.status === 'intent');
    for (const s of stuck) { s.status = 'failed'; s.error = '上次操作中断，已按磁盘真实状态对账'; }
    if (stuck.length) this.save();
    return stuck;
  }
}
