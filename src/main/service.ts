import * as fs from 'fs'; import * as path from 'path'; import * as os from 'os'; import * as crypto from 'crypto';
import { Store } from './store';
import { knownTargets, AGENT_SCANS, AGENTS } from '../core/registry';
import { parseSkillMd, estimateTokens, residentTokens } from '../core/skill';
import { planToggle, deploymentState, detectConflicts, normalizePath, validateSkillName } from '../core/engine';
import { createLink, safeRemoveLink, removeTreeSafe, treeInfo, copyTree, lstatSafe, isInside, retry } from '../core/fsops';
import { mcpEstimate } from '../core/context';
import { PRODUCT_NAME, LEGACY_PRODUCT_NAME, BACKUP_SUFFIX, isBackupName } from '../core/product';
import type { AppState, ContextSource, DiskEntry, InverseOp, LogEntry, SkillRecord, Target } from '../core/types';

const uid = () => crypto.randomUUID();
export class Service {
  store: Store; home = process.env.KURA_HOME || os.homedir(); // KURA_HOME 供测试隔离（Windows 不认 HOME）
  private queue: Promise<unknown> = Promise.resolve();
  /** 变更操作串行化，防连点/并发 IPC 竞态 */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run;
  }
  get trackedCopies(): Map<string, string> {
    return new Map(Object.entries(this.state.trackedCopies || {}));
  }
  private setTracked(p: string, hash: string | null) {
    this.state.trackedCopies = this.state.trackedCopies || {};
    if (hash) this.state.trackedCopies[normalizePath(p)] = hash;
    else delete this.state.trackedCopies[normalizePath(p)];
  }
  userData: string;
  constructor(userData: string) { this.userData = userData;
    const local = process.env.LOCALAPPDATA || path.join(this.home, '.local', 'share');
    // 改名兼容：旧版默认仓库已存在就继续用旧仓库，新装才用 Kura 目录，绝不丢数据
    const legacyVault = path.join(local, LEGACY_PRODUCT_NAME, 'vault');
    const defaultVault = fs.existsSync(legacyVault) ? legacyVault : path.join(local, PRODUCT_NAME, 'vault');
    this.store = new Store(userData, defaultVault);
    this.store.recover();
  }
  get state(): AppState { return this.store.state; }
  targets(): Target[] { return [...knownTargets(this.home, process.env, path.join), ...this.state.settings.customTargets]; }
  vault() { return this.state.settings.vaultPath; }

  scanWarnings: string[] = [];
  async scanEntries(): Promise<DiskEntry[]> {
    const out: DiskEntry[] = []; this.scanWarnings = [];
    for (const t of this.targets()) {
      const names = await fs.promises.readdir(t.path).catch((e: any) => {
        if (e?.code !== 'ENOENT') this.scanWarnings.push(`${t.label} 目录读取失败（${e?.code || e?.message}），状态可能不准`);
        return [] as string[];
      });
      for (const name of names) {
        if (name.startsWith('.') || isBackupName(name)) continue; // 备份目录含 SKILL.md，不跳过会重复计数
        const p = path.join(t.path, name);
        const st = await lstatSafe(p); if (!st) continue;
        let kind: DiskEntry['kind'] = 'real'; let linkTarget: string | undefined;
        if (st.isSymbolicLink()) {
          const raw = await fs.promises.readlink(p).catch(() => '');
          linkTarget = path.isAbsolute(raw) ? raw : path.resolve(path.dirname(p), raw);
          kind = (await lstatSafe(linkTarget)) ? 'link' : 'broken-link';
        } else if (!st.isDirectory()) kind = 'file';
        else if (this.trackedCopies.has(normalizePath(p))) kind = 'copy';
        let description: string | undefined; let tokens: number | undefined;
        const md = kind === 'file' ? '' : await fs.promises.readFile(path.join(p, 'SKILL.md'), 'utf8').catch(() => '');
        if (md) { const parsed = parseSkillMd(md, name); description = parsed.description; tokens = residentTokens(parsed.name, parsed.description); }
        out.push({ targetId: t.id, name, path: p, kind, linkTarget, description, residentTokens: tokens });
      }
    }
    return out;
  }
  async snapshot() {
    const entries = await this.scanEntries();
    const deployments = this.state.skills.flatMap(s => this.targets().map(t =>
      deploymentState(s, t, entries.find(e => e.targetId === t.id && e.name.toLowerCase() === s.name.toLowerCase()),
        this.trackedCopies.get(normalizePath(path.join(t.path, s.name))))));
    return { state: this.state, targets: this.targets(), entries, deployments, warnings: this.scanWarnings,
      conflicts: detectConflicts(entries, this.state.skills), context: await this.contextSources(entries) };
  }
  private async readSkillDir(dir: string, source: string, managed: boolean): Promise<SkillRecord | null> {
    const md = await fs.promises.readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '');
    if (!md) return null;
    const parsed = parseSkillMd(md, path.basename(dir));
    const info = await treeInfo(dir);
    // 部署名强制等于文件夹名：frontmatter name 不可信（可含 ../ 路径穿越），不一致只警告
    return { id: uid(), name: path.basename(dir), description: parsed.description, vaultPath: dir, tags: [], source,
      importedAt: new Date().toISOString(), managed, bodyTokens: estimateTokens(parsed.body),
      residentTokens: residentTokens(parsed.name, parsed.description), fileCount: info.fileCount,
      sizeBytes: info.sizeBytes, health: [...parsed.health, ...(info.nestedLinks.length ? [`含嵌套链接 ${info.nestedLinks.length} 个（不跟随）`] : [])],
      hash: info.hash, hasScripts: info.hasScripts };
  }
  /** 导入扫描：发现各目录 skill，按名+哈希分组 */
  async discover() {
    const entries = await this.scanEntries();
    const groups = new Map<string, { name: string; description: string; tokens: number; locations: DiskEntry[]; known: boolean }>();
    for (const e of entries) {
      const k = e.name.toLowerCase();
      const g = groups.get(k) || { name: e.name, description: e.description || '', tokens: e.residentTokens || 0, locations: [], known: this.state.skills.some(s => s.name.toLowerCase() === k) };
      g.locations.push(e); groups.set(k, g);
    }
    return [...groups.values()];
  }
  /** 安全接管：复制→校验哈希→原目录改名备份→回链→验证，失败回滚 */
  takeover(name: string): Promise<string> { return this.lock(() => this.takeoverInner(name)); }
  private async takeoverInner(name: string): Promise<string> {
    const entries = (await this.scanEntries()).filter(e => e.name.toLowerCase() === name.toLowerCase() && e.kind === 'real');
    if (!entries.length) throw new Error('未找到可接管的真实目录（可能已是链接）');
    if (this.state.skills.some(s => s.name.toLowerCase() === name.toLowerCase())) throw new Error('仓库已有同名 skill，拒绝静默覆盖');
    const err = validateSkillName(name); if (err) throw new Error(err);
    const src = entries[0].path;
    if (!fs.existsSync(path.join(src, 'SKILL.md'))) throw new Error('该目录没有 SKILL.md，不是 skill，未接管');
    const srcInfo = await treeInfo(src);
    for (const e of entries.slice(1)) {
      const info = await treeInfo(e.path);
      if (info.hash !== srcInfo.hash) throw new Error(`多处同名但内容不同（${entries.map(x => x.path).join(' / ')}），请先手动确认保留哪份`);
    }
    if (srcInfo.nestedLinks.length) {
      for (const rel of srcInfo.nestedLinks) {
        const raw = await fs.promises.readlink(path.join(src, rel)).catch(() => '');
        const resolved = path.isAbsolute(raw) ? raw : path.resolve(path.dirname(path.join(src, rel)), raw);
        if (!isInside(resolved, src)) throw new Error(`skill 内含指向外部的链接（${rel}），为安全已中止接管`);
      }
    }
    const vaultDir = path.join(this.vault(), name);
    for (const t of this.targets()) if (isInside(this.vault(), t.path)) throw new Error('仓库位于 Agent 扫描路径内，请在设置中更换仓库位置');
    if (await lstatSafe(vaultDir)) throw new Error('仓库中已有同名目录（可能上次接管中断），请先处理：' + vaultDir);
    const log: LogEntry = { id: uid(), at: new Date().toISOString(), op: 'takeover', summary: `接管 ${name} 到仓库`, status: 'intent', inverse: [] };
    this.store.walIntent(log);
    const tmp = vaultDir + '.tmp-' + uid().slice(0, 8);
    const doneEntries: { e: DiskEntry; backup: string }[] = [];
    let vaultCreated = false;
    try {
      await fs.promises.mkdir(this.vault(), { recursive: true });
      await copyTree(src, tmp);
      const [a, b] = [await treeInfo(src), await treeInfo(tmp)];
      if (a.hash !== b.hash) throw new Error('复制校验失败（哈希不一致），已中止，原目录未动');
      await fs.promises.rename(tmp, vaultDir); vaultCreated = true;
      const inverse: InverseOp[] = [];
      for (const e of entries) {
        const backup = e.path + BACKUP_SUFFIX + '-' + Date.now() + '-' + uid().slice(0, 6);
        await retry(() => fs.promises.rename(e.path, backup));
        inverse.push({ type: 'restore-dir', from: backup, to: e.path, target: vaultDir });
        try { await createLink(vaultDir, e.path); inverse.unshift({ type: 'remove-link', path: e.path, target: vaultDir }); }
        catch (err2) { await fs.promises.rename(backup, e.path).catch(() => {}); throw err2; }
        doneEntries.push({ e, backup }); log.inverse = [...inverse]; this.store.save(); // 增量落盘，崩溃可撤销
        const check = await fs.promises.readFile(path.join(e.path, 'SKILL.md'), 'utf8').catch(() => '');
        if (!check) throw new Error('回链验证失败');
      }
      const rec = await this.readSkillDir(vaultDir, src, true);
      if (!rec) throw new Error('仓库副本读取失败');
      this.state.skills.push(rec);
      log.inverse = inverse; this.store.walDone(log.id, 'done'); this.store.save();
      return `已接管 ${name}（原目录保留为 ${BACKUP_SUFFIX} 备份）`;
    } catch (e: any) {
      // 全量回滚：已回链的条目删链+恢复原目录，仓库副本移除，不留半接管状态
      for (const d of doneEntries.reverse()) {
        await safeRemoveLink(d.e.path, vaultDir).catch(() => {});
        await fs.promises.rename(d.backup, d.e.path).catch(() => {});
      }
      await removeTreeSafe(tmp).catch(() => {});
      if (vaultCreated) await removeTreeSafe(vaultDir).catch(() => {});
      this.store.walDone(log.id, 'failed', e.message); throw e;
    }
  }
  indexOnly(name: string) { return this.lock(() => this.indexOnlyInner(name)); }
  private async indexOnlyInner(name: string) {
    const entries = (await this.scanEntries()).filter(e => e.name.toLowerCase() === name.toLowerCase());
    if (!entries.length) throw new Error('未找到');
    if (this.state.skills.some(s => s.name.toLowerCase() === name.toLowerCase())) throw new Error('已在仓库中');
    const rec = await this.readSkillDir(entries[0].linkTarget || entries[0].path, entries[0].path, false);
    if (!rec) throw new Error('缺少 SKILL.md');
    this.state.skills.push(rec); this.store.save(); return `已索引 ${name}（仅查看，不接管）`;
  }
  /** 启停：计划→WAL→执行→复扫验证。幂等。 */
  toggle(skillId: string, targetId: string, want: boolean): Promise<string> { return this.lock(() => this.toggleInner(skillId, targetId, want)); }
  private async refreshSkill(skill: SkillRecord) {
    const fresh = await this.readSkillDir(skill.vaultPath, skill.source, skill.managed).catch(() => null);
    if (fresh) Object.assign(skill, { ...fresh, id: skill.id, tags: skill.tags, importedAt: skill.importedAt });
  }
  private async toggleInner(skillId: string, targetId: string, want: boolean): Promise<string> {
    const skill = this.state.skills.find(s => s.id === skillId); if (!skill) throw new Error('skill 不存在');
    await this.refreshSkill(skill);
    const target = this.targets().find(t => t.id === targetId); if (!target) throw new Error('目标不存在');
    const entries = await this.scanEntries();
    const entry = entries.find(e => e.targetId === targetId && e.name.toLowerCase() === skill.name.toLowerCase());
    const dest = path.join(target.path, skill.name);
    const plan = planToggle(skill, target, entry, want, this.trackedCopies.get(normalizePath(dest)));
    if (plan.action === 'noop') return plan.reason;
    if (plan.action === 'conflict') throw new Error(plan.reason);
    const log: LogEntry = { id: uid(), at: new Date().toISOString(), op: want ? 'enable' : 'disable',
      summary: `${want ? '启用' : '停用'} ${skill.name} → ${target.label}`, status: 'intent',
      inverse: want ? [{ type: 'remove-link', path: dest, target: skill.vaultPath }]
        : entry?.kind === 'copy' ? [{ type: 'create-copy', path: dest, target: skill.vaultPath, hash: skill.hash }]
        : [{ type: 'create-link', path: dest, target: skill.vaultPath }] };
    this.store.walIntent(log);
    try {
      if (plan.action === 'ensure-link') {
        if (entry?.kind === 'broken-link') await safeRemoveLink(dest, skill.vaultPath); // 先清自有坏链
        const deployCopy = async () => {
          if (await lstatSafe(dest)) throw new Error('目标位置已存在，拒绝覆盖：' + dest);
          const tmpDest = dest + '.tmp-' + uid().slice(0, 8);
          try {
            await copyTree(skill.vaultPath, tmpDest);
            const info = await treeInfo(tmpDest);
            if (info.hash !== skill.hash) throw new Error('拷贝校验失败，已中止');
            await fs.promises.rename(tmpDest, dest);
          } catch (e) { await removeTreeSafe(tmpDest).catch(() => {}); throw e; }
          this.setTracked(dest, skill.hash);
          log.inverse = [{ type: 'remove-copy', path: dest, hash: skill.hash }];
        };
        if (target.linkPolicy === 'copy') await deployCopy(); // Kiro 等不跟随链接
        else {
          try { await createLink(skill.vaultPath, dest); }
          catch (e: any) {
            // 只有权限类失败才降级拷贝；目标已存在/本体缺失绝不降级（会合并覆盖真实目录）
            if (!['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(e?.code)) throw e;
            await deployCopy();
          }
        }
      } else {
        if (entry?.kind === 'copy') {
          const info = await treeInfo(dest).catch(() => null);
          if (!info || info.hash !== this.trackedCopies.get(normalizePath(dest)))
            throw new Error('拷贝内容已被外部修改，拒绝自动删除；请先确认或手动处理：' + dest);
          await removeTreeSafe(dest); this.setTracked(dest, null);
        } else await safeRemoveLink(dest, skill.vaultPath);
      }
      // Verify：复扫确认
      const after = (await this.scanEntries()).find(e => e.targetId === targetId && e.name.toLowerCase() === skill.name.toLowerCase());
      if (want && (!after || (after.kind !== 'link' && after.kind !== 'copy'))) throw new Error('验证失败：启用后扫描不到部署');
      if (!want && after) throw new Error('验证失败：停用后仍有残留（' + after.kind + '），Agent 仍会加载');
      this.store.walDone(log.id, 'done');
      return `${skill.name} 已${want ? '启用到' : '从'} ${target.label}${want ? '' : ' 停用'}（约 ${skill.residentTokens} tokens）`;
    } catch (e: any) { this.store.walDone(log.id, 'failed', e.message); throw new Error(e.message + '（如被占用，请关闭 Agent/编辑器后重试）'); }
  }
  async batchToggle(items: { skillId: string; targetId: string; want: boolean }[]) {
    const results: { ok: boolean; msg: string }[] = [];
    for (const it of items) {
      try { results.push({ ok: true, msg: await this.toggle(it.skillId, it.targetId, it.want) }); }
      catch (e: any) { results.push({ ok: false, msg: e.message }); }
    }
    return results;
  }
  undo(logId: string) { return this.lock(() => this.undoInner(logId)); }
  private async undoInner(logId: string) {
    const log = this.state.log.find(l => l.id === logId);
    if (!log?.inverse?.length) throw new Error('该操作不可撤销');
    if (log.status !== 'done') throw new Error('只有已完成的操作可撤销（当前：' + log.status + '）');
    for (const inv of log.inverse) {
      if (inv.type === 'remove-link') await safeRemoveLink(inv.path, inv.target); // 验指向，改指向别处的链接拒绝删
      else if (inv.type === 'create-link') await createLink(inv.target, inv.path);
      else if (inv.type === 'remove-copy') {
        if (inv.hash) { const info = await treeInfo(inv.path).catch(() => null);
          if (info && info.hash !== inv.hash) throw new Error('拷贝已被外部修改，拒绝撤销删除：' + inv.path); }
        await removeTreeSafe(inv.path); this.setTracked(inv.path, null);
      }
      else if (inv.type === 'create-copy') {
        if (await lstatSafe(inv.path)) throw new Error('目标已被占用，拒绝覆盖：' + inv.path);
        await copyTree(inv.target, inv.path);
        const info = await treeInfo(inv.path);
        this.setTracked(inv.path, info.hash);
      }
      else if (inv.type === 'restore-dir') {
        const cur = await lstatSafe(inv.to);
        if (cur?.isSymbolicLink()) await safeRemoveLink(inv.to, inv.target);
        else if (cur) throw new Error('目标已被外部占用，拒绝覆盖');
        await fs.promises.rename(inv.from, inv.to);
      }
    }
    if (log.op === 'takeover') {
      // 撤销接管：移除记录，仓库副本进回收站（原目录已由 inverse 恢复）
      const name = log.summary.replace(/^接管 /, '').replace(/ 到仓库$/, '');
      const rec = this.state.skills.find(x => x.name.toLowerCase() === name.toLowerCase());
      if (rec) {
        if (await lstatSafe(rec.vaultPath)) {
          const trash = path.join(this.vault(), '.trash'); await fs.promises.mkdir(trash, { recursive: true });
          await fs.promises.rename(rec.vaultPath, path.join(trash, rec.name + '-' + Date.now())).catch(() => {});
        }
        this.state.skills = this.state.skills.filter(x => x.id !== rec.id);
      }
    }
    this.store.walDone(logId, 'undone'); return '已撤销：' + log.summary;
  }
  deleteSkill(skillId: string) { return this.lock(() => this.deleteSkillInner(skillId)); }
  private async deleteSkillInner(skillId: string) {
    const s = this.state.skills.find(x => x.id === skillId); if (!s) throw new Error('不存在');
    const entries = await this.scanEntries();
    for (const t of this.targets()) {
      const e = entries.find(x => x.targetId === t.id && x.name.toLowerCase() === s.name.toLowerCase());
      if (!e) continue;
      if ((e.kind === 'link' || e.kind === 'broken-link') && e.linkTarget && normalizePath(e.linkTarget) === normalizePath(s.vaultPath))
        await safeRemoveLink(e.path, s.vaultPath);
      else if (e.kind === 'copy') {
        const info = await treeInfo(e.path).catch(() => null);
        if (!info || info.hash !== this.trackedCopies.get(normalizePath(e.path)))
          throw new Error(`部署拷贝已被外部修改，拒绝删除 skill（先处理 ${e.path}）`);
        await removeTreeSafe(e.path);
      }
    }
    let trashed = false;
    if (s.managed && isInside(s.vaultPath, this.vault()) && await lstatSafe(s.vaultPath)) {
      const trash = path.join(this.vault(), '.trash'); await fs.promises.mkdir(trash, { recursive: true });
      await fs.promises.rename(s.vaultPath, path.join(trash, s.name + '-' + Date.now() + '-' + uid().slice(0, 8)));
      trashed = true;
    }
    // 清理 tracked copy 部署记录
    for (const t of this.targets()) this.setTracked(path.join(t.path, s.name), null);
    this.state.skills = this.state.skills.filter(x => x.id !== skillId);
    this.state.presets.forEach(p => p.skillIds = p.skillIds.filter(id => id !== skillId));
    this.state.settings.alwaysOn = this.state.settings.alwaysOn.filter(id => id !== skillId);
    this.store.save();
    return trashed ? `${s.name} 已移入仓库回收站` : `${s.name} 已移除（本体不在仓库内，未动原文件）`;
  }
  async detail(skillId: string) {
    const s = this.state.skills.find(x => x.id === skillId); if (!s) throw new Error('不存在');
    const md = await fs.promises.readFile(path.join(s.vaultPath, 'SKILL.md'), 'utf8').catch(() => '');
    const info = await treeInfo(s.vaultPath).catch(() => null);
    return { skill: s, markdown: md, files: info?.files || [] };
  }
  seedDemo() { return this.lock(() => this.seedDemoInner()); }
  private async seedDemoInner() {
    const demos: [string, string][] = [
      ['pdf-tools', '处理 PDF 文件：合并、拆分、提取文本与表格。当用户提到 PDF、合同、发票文件时使用。'],
      ['web-research', '深度网络调研：多来源检索、交叉验证、生成带引用的研究报告。需要查资料、做竞品分析时使用。'],
      ['code-review', '代码审查：检查 bug、安全问题与可维护性，给出分级建议。提交 PR 或要求 review 时使用。'],
      ['ppt-maker', '制作演示文稿：从大纲到逐页内容与视觉建议。用户要做 PPT、汇报、路演时使用。'],
      ['data-cleaning', '数据清洗：处理 CSV/Excel 的缺失值、去重、格式统一与异常检测。'],
    ];
    await fs.promises.mkdir(this.vault(), { recursive: true });
    let added = 0;
    for (const [name, desc] of demos) {
      if (this.state.skills.some(s => s.name === name)) continue;
      const dir = path.join(this.vault(), name);
      if (await lstatSafe(dir)) continue; // 已有同名目录绝不覆盖用户文件
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n示例 skill，可删除。\n`);
      const rec = await this.readSkillDir(dir, '示例数据', true); if (rec) { this.state.skills.push(rec); added++; }
    }
    this.store.save(); return added ? `已载入 ${added} 个示例 skill` : '示例已在仓库中';
  }
  // ---------- 上下文来源（仪表盘） ----------
  async contextSources(entries: DiskEntry[]): Promise<ContextSource[]> {
    const out: ContextSource[] = [];
    for (const agent of AGENTS) {
      out.push({ id: `baseline-${agent}`, kind: 'baseline', agent, label: '系统基线', nominalTokens: 3000, residentTokens: 3000, enabled: true, toggleable: false, note: '' });
      const seen = new Set<string>();
      for (const tid of AGENT_SCANS[agent] || []) {
        for (const e of entries.filter(x => x.targetId === tid && x.kind !== 'broken-link' && x.kind !== 'file')) {
          const key = e.name.toLowerCase();
          const dup = seen.has(key); seen.add(key);
          out.push({ id: `skill-${agent}-${tid}-${key}`, kind: 'skill', agent, label: e.name + (dup ? '（重复加载）' : ''),
            nominalTokens: e.residentTokens || 0, residentTokens: e.residentTokens || 0, enabled: true, toggleable: true, path: e.path });
        }
      }
    }
    out.push(...await this.memorySources(), ...await this.subagentSources(), ...await this.mcpSources());
    return out;
  }
  private async memorySources(): Promise<ContextSource[]> {
    const files: [string, string][] = [
      ['Claude Code', path.join(process.env.CLAUDE_CONFIG_DIR || path.join(this.home, '.claude'), 'CLAUDE.md')],
      ['Codex', path.join(process.env.CODEX_HOME || path.join(this.home, '.codex'), fs.existsSync(path.join(process.env.CODEX_HOME || path.join(this.home, '.codex'), 'AGENTS.override.md')) ? 'AGENTS.override.md' : 'AGENTS.md')],
      ['Gemini', path.join(this.home, '.gemini', 'GEMINI.md')],
      ['Antigravity', path.join(this.home, '.gemini', 'AGENTS.md')],
      ['Antigravity', path.join(this.home, '.gemini', 'GEMINI.md')],
      ['Copilot', path.join(this.home, '.copilot', 'copilot-instructions.md')],
      ['OpenCode', path.join(this.home, '.config', 'opencode', 'AGENTS.md')],
      ['Windsurf', path.join(this.home, '.devin', 'global_rules.md')],
      ['Cline', path.join(this.home, '.agents', 'AGENTS.md')],
    ];
    const out: ContextSource[] = [];
    for (const [agent, p] of files) {
      const text = await fs.promises.readFile(p, 'utf8').catch(() => '');
      if (text) out.push({ id: `mem-${agent}-${p}`, kind: 'memory', agent, label: path.basename(p), nominalTokens: estimateTokens(text), residentTokens: estimateTokens(text), enabled: true, toggleable: false, path: p, note: '' });
    }
    // 规则目录型：Cursor .mdc / Roo rules / Kiro steering / Cline rules / Devin rules / Trae user_rules
    const ruleDirs: [string, string][] = [
      ['Cursor', path.join(this.home, '.cursor', 'rules')],
      ['Roo', path.join(this.home, '.roo', 'rules')],
      ['Kiro', path.join(this.home, '.kiro', 'steering')],
      ['Cline', path.join(this.home, '.cline', 'rules')],
      ['Windsurf', path.join(this.home, '.devin', 'rules')],
      ['Trae', path.join(this.home, '.trae', 'user_rules')],
      ['Trae', path.join(this.home, '.trae-cn', 'user_rules')],
    ];
    for (const [agent, dir] of ruleDirs) {
      for (const f of await fs.promises.readdir(dir).catch(() => [] as string[])) {
        if (!/\.(mdc|md)$/.test(f)) continue;
        const text = await fs.promises.readFile(path.join(dir, f), 'utf8').catch(() => '');
        if (text) out.push({ id: `mem-${agent}-${dir}-${f}`, kind: 'memory', agent, label: f, nominalTokens: estimateTokens(text), residentTokens: estimateTokens(text), enabled: true, toggleable: false, path: path.join(dir, f), note: '按全文估算' });
      }
    }
    return out;
  }
  private async subagentSources(): Promise<ContextSource[]> {
    const out: ContextSource[] = [];
    const claudeBase = process.env.CLAUDE_CONFIG_DIR || path.join(this.home, '.claude');
    const dirs: [string, string][] = [['Claude Code', path.join(claudeBase, 'agents')], ['Claude Code', path.join(claudeBase, 'commands')]];
    for (const [agent, dir] of dirs) {
      for (const f of await fs.promises.readdir(dir).catch(() => [] as string[])) {
        if (!f.endsWith('.md')) continue;
        const text = await fs.promises.readFile(path.join(dir, f), 'utf8').catch(() => '');
        const parsed = parseSkillMd(text, f.replace(/\.md$/, ''));
        const tok = residentTokens(parsed.name, parsed.description);
        out.push({ id: `sub-${dir}-${f}`, kind: 'subagent', agent, label: parsed.name, nominalTokens: tok, residentTokens: tok, enabled: true, toggleable: false, path: path.join(dir, f), note: '' });
      }
    }
    return out;
  }
  // ---------- MCP ----------
  mcpConfigPaths() {
    return {
      claude: path.join(this.home, '.claude.json'),
      codex: path.join(process.env.CODEX_HOME || path.join(this.home, '.codex'), 'config.toml'),
      gemini: path.join(this.home, '.gemini', 'settings.json'),
      opencode: path.join(this.home, '.config', 'opencode', 'opencode.json'),
      windsurf: path.join(this.home, '.codeium', 'windsurf', 'mcp_config.json'),
      devin: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'devin', 'mcp_config.json'),
      cursor: path.join(this.home, '.cursor', 'mcp.json'),
      antigravity: path.join(this.home, '.gemini', 'config', 'mcp_config.json'),
      copilot: path.join(process.env.COPILOT_HOME || path.join(this.home, '.copilot'), 'mcp-config.json'),
      vscode: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'Code', 'User', 'mcp.json'),
      clineCli: path.join(this.home, '.cline', 'data', 'settings', 'cline_mcp_settings.json'),
      clineIde: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
      roo: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json'),
      kiro: path.join(this.home, '.kiro', 'settings', 'mcp.json'),
      trae: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'Trae', 'User', 'mcp.json'),
      traeCn: path.join(process.env.APPDATA || path.join(this.home, 'AppData', 'Roaming'), 'Trae CN', 'User', 'mcp.json'),
      geminiEnablement: path.join(this.home, '.gemini', 'mcp-server-enablement.json'),
    };
  }
  async mcpSources(): Promise<ContextSource[]> {
    const out: ContextSource[] = []; const paths = this.mcpConfigPaths();
    const readJson = async (p: string) => {
      const raw = await fs.promises.readFile(p, 'utf8').catch(() => null);
      if (raw === null) return null;
      try { return JSON.parse(raw); }
      catch { // 畸形配置必须可见，不能静默当作没有 MCP
        out.push({ id: `mcp-broken-${p}`, kind: 'mcp', agent: '配置损坏', label: path.basename(p) + ' 解析失败',
          nominalTokens: 0, residentTokens: 0, enabled: true, toggleable: false, path: p, note: 'JSON 损坏，请手动修复' });
        return null;
      }
    };
    const push = (agent: string, name: string, enabled: boolean, toggleable: boolean, note: string, cfgPath: string) => {
      const est = mcpEstimate(undefined, agent);
      out.push({ id: `mcp-${agent}-${name}`, kind: 'mcp', agent, label: name, serverName: name,
        nominalTokens: est.nominal, residentTokens: enabled ? est.resident : 0, enabled, toggleable, path: cfgPath,
        note });
    };
    const claude = await readJson(paths.claude);
    if (claude?.mcpServers) for (const name of Object.keys(claude.mcpServers)) {
      const disabled = Object.values(claude.projects || {}).some((p: any) => (p?.disabledMcpServers || []).includes(name));
      push('Claude Code', name, !disabled, true, '按项目生效', paths.claude);
    }
    const gemini = await readJson(paths.gemini);
    const enablement = await readJson(paths.geminiEnablement);
    if (gemini?.mcpServers) for (const name of Object.keys(gemini.mcpServers)) {
      const excluded = (gemini.mcp?.excluded || []).includes(name);
      const notAllowed = Array.isArray(gemini.mcp?.allowed) && gemini.mcp.allowed.length > 0 && !gemini.mcp.allowed.includes(name);
      const disabledByState = enablement?.[name]?.enabled === false;
      push('Gemini', name, !excluded && !notAllowed && !disabledByState, true, '新会话生效', paths.gemini);
    }
    const oc = await readJson(paths.opencode) || await readJson(paths.opencode + 'c');
    if (oc?.mcp?.servers) for (const [name, cfg] of Object.entries<any>(oc.mcp.servers))
      push('OpenCode', name, cfg?.disabled !== true, true, 'reload 生效', paths.opencode);
    else if (oc?.mcp) for (const [name, cfg] of Object.entries<any>(oc.mcp))
      push('OpenCode', name, cfg?.enabled !== false, true, 'reload 生效', paths.opencode);
    // Windsurf 已改名 Devin Desktop：新旧两份配置都会被读，只改一份会被旧文件导入复活
    const wsSeen = new Set<string>();
    for (const p of [paths.devin, paths.windsurf]) {
      const ws = await readJson(p);
      if (ws?.mcpServers) for (const [name, cfg] of Object.entries<any>(ws.mcpServers)) {
        if (wsSeen.has(name)) continue; wsSeen.add(name);
        push('Windsurf', name, cfg?.disabled !== true, true, '', p);
      }
    }
    const ag = await readJson(paths.antigravity);
    if (ag?.mcpServers) for (const [name, cfg] of Object.entries<any>(ag.mcpServers))
      push('Antigravity', name, cfg?.disabled !== true, true, '', paths.antigravity);
    const cursor = await readJson(paths.cursor);
    if (cursor?.mcpServers) for (const name of Object.keys(cursor.mcpServers))
      push('Cursor', name, true, false, '在 Cursor 设置中开关', paths.cursor);
    // Copilot：无官方开关字段，只展示
    const cop = await readJson(paths.copilot);
    if (cop?.mcpServers) for (const name of Object.keys(cop.mcpServers))
      push('Copilot', name, true, false, '用 /mcp disable 开关', paths.copilot);
    const vs = await readJson(paths.vscode);
    if (vs?.servers) for (const name of Object.keys(vs.servers))
      push('Copilot', name, true, false, '旧 VS Code 格式，在 VS Code 中开关', paths.vscode);
    // disabled 字段型：Cline（双文件去重）/ Roo / Kiro
    const clineSeen = new Set<string>();
    for (const p of [paths.clineCli, paths.clineIde]) {
      const c = await readJson(p);
      if (c?.mcpServers) for (const [name, cfg] of Object.entries<any>(c.mcpServers)) {
        if (clineSeen.has(name)) continue; clineSeen.add(name);
        push('Cline', name, cfg?.disabled !== true, true, '重载窗口生效', p);
      }
    }
    const roo = await readJson(paths.roo);
    if (roo?.mcpServers) for (const [name, cfg] of Object.entries<any>(roo.mcpServers))
      push('Roo', name, cfg?.disabled !== true, true, '', paths.roo);
    const kiro = await readJson(paths.kiro);
    if (kiro?.mcpServers) for (const [name, cfg] of Object.entries<any>(kiro.mcpServers))
      push('Kiro', name, cfg?.disabled !== true, true, '保存即重连', paths.kiro);
    // Trae：无官方 disabled 字段，只展示
    for (const p of [paths.trae, paths.traeCn]) {
      const t = await readJson(p);
      if (t?.mcpServers) for (const name of Object.keys(t.mcpServers))
        push('Trae', name, true, false, '在 Trae 设置中开关', p);
    }
    const toml = await fs.promises.readFile(paths.codex, 'utf8').catch(() => '');
    for (const m of toml.matchAll(/\[mcp_servers\.([^\]]+)\]([\s\S]*?)(?=\n\[|$)/g)) {
      const enabled = !/^\s*enabled\s*=\s*false/m.test(m[2]);
      push('Codex', m[1].replace(/["']/g, ''), enabled, true, '需重启 Codex', paths.codex);
    }
    return out;
  }
  /** MCP 开关：只动启停字段，备份→最小 diff→校验→失败回滚，永不触碰 env/headers */
  toggleMcp(agent: string, server: string, want: boolean): Promise<string> {
    return this.lock(async () => {
      if (agent === 'Windsurf') {
        // 新旧两份都改，防旧配置导入复活；至少一份成功且含该 server
        const paths = this.mcpConfigPaths();
        let done = 0; let lastErr: Error | null = null;
        for (const f of [paths.devin, paths.windsurf]) {
          if (!await lstatSafe(f)) continue;
          try { await this.toggleMcpFile(agent, server, want, f); done++; }
          catch (e: any) { lastErr = e; }
        }
        if (!done) throw lastErr || new Error('未找到 Windsurf/Devin MCP 配置');
        return `${server} 已${want ? '启用' : '禁用'}（新会话生效）${lastErr ? '；注意另一份配置失败：' + lastErr.message : ''}`;
      }
      const paths = this.mcpConfigPaths();
      if (agent === 'Cline') {
        let done = 0; let lastErr: Error | null = null;
        for (const f of [paths.clineCli, paths.clineIde]) {
          if (!await lstatSafe(f)) continue;
          try { await this.toggleMcpFile(agent, server, want, f); done++; } catch (e: any) { lastErr = e; }
        }
        if (!done) throw lastErr || new Error('未找到 Cline MCP 配置');
        return `${server} 已${want ? '启用' : '禁用'}（重载窗口生效）${lastErr ? '；注意另一份配置失败：' + lastErr.message : ''}`;
      }
      if (agent === 'Gemini') {
        const msg = await this.toggleMcpFile(agent, server, want, paths.gemini);
        // 同步官方 enablement 状态文件，避免两套开关打架
        const cur = await fs.promises.readFile(paths.geminiEnablement, 'utf8')
          .then(t => { try { return JSON.parse(t); } catch { return {}; } }).catch(() => ({}));
        cur[server] = { enabled: want };
        await fs.promises.mkdir(path.dirname(paths.geminiEnablement), { recursive: true });
        await fs.promises.writeFile(paths.geminiEnablement, JSON.stringify(cur, null, 2) + '\n');
        return msg;
      }
      const file = agent === 'Claude Code' ? paths.claude : agent === 'Codex' ? paths.codex
        : agent === 'OpenCode' ? (fs.existsSync(paths.opencode) ? paths.opencode : paths.opencode + 'c') : agent === 'Antigravity' ? paths.antigravity
        : agent === 'Roo' ? paths.roo : agent === 'Kiro' ? paths.kiro : '';
      if (!file) throw new Error('该 Agent 的开关不在配置文件中，请在其设置界面操作');
      return this.toggleMcpFile(agent, server, want, file);
    });
  }
  /** MCP 开关单文件：只动启停字段。失败时绝不拿备份覆盖外部修改。 */
  private async toggleMcpFile(agent: string, server: string, want: boolean, file: string): Promise<string> {
    const raw = await fs.promises.readFile(file, 'utf8')
      .catch(() => { throw new Error('配置文件不存在：' + file); });
    const beforeHash = crypto.createHash('sha256').update(raw).digest('hex');
    let next: string;
    if (agent === 'Codex') {
      const esc = server.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(\\[mcp_servers\\.(?:"${esc}"|'${esc}'|${esc})\\][\\s\\S]*?)(?=\\n\\[|$)`);
      if (!re.test(raw)) throw new Error('未找到该 MCP server 配置段：' + server);
      next = raw.replace(re, (seg) => /^\s*enabled\s*=/m.test(seg)
        ? seg.replace(/^(\s*enabled\s*=\s*)(true|false)/m, `$1${want}`)
        : seg.replace(/(\[mcp_servers\.[^\]]+\]\n?)/, `$1enabled = ${want}\n`));
    } else {
      let cfg: any;
      try { cfg = JSON.parse(raw); }
      catch { throw new Error('配置文件 JSON 损坏（或含注释），已拒绝写入：' + file); }
      const keyCount = (o: any) => o && typeof o === 'object' ? Object.keys(o).length : 0;
      const beforeKeys = keyCount(cfg) + keyCount(cfg.mcpServers) + keyCount(cfg.mcp);
      if (agent === 'Claude Code') {
        if (!cfg.mcpServers?.[server]) throw new Error('未找到该 MCP server：' + server);
        cfg.projects = cfg.projects || {};
        if (!Object.keys(cfg.projects).length) throw new Error('~/.claude.json 无 projects 记录，无法按项目禁用；请先在 Claude Code 中打开过项目');
        for (const proj of Object.values<any>(cfg.projects)) {
          if (!proj || typeof proj !== 'object') continue;
          if (!Array.isArray(proj.disabledMcpServers)) proj.disabledMcpServers = [];
          proj.disabledMcpServers = want ? proj.disabledMcpServers.filter((n: string) => n !== server)
            : [...new Set([...proj.disabledMcpServers, server])];
        }
      } else if (agent === 'Gemini') {
        if (!cfg.mcpServers?.[server]) throw new Error('未找到该 MCP server：' + server);
        cfg.mcp = cfg.mcp || {}; cfg.mcp.excluded = cfg.mcp.excluded || [];
        cfg.mcp.excluded = want ? cfg.mcp.excluded.filter((n: string) => n !== server) : [...new Set([...cfg.mcp.excluded, server])];
        if (want && Array.isArray(cfg.mcp.allowed) && cfg.mcp.allowed.length && !cfg.mcp.allowed.includes(server))
          cfg.mcp.allowed = [...cfg.mcp.allowed, server];
      } else if (agent === 'OpenCode') {
        if (cfg.mcp?.servers?.[server]) cfg.mcp.servers[server].disabled = !want; // V2
        else if (cfg.mcp?.[server]) cfg.mcp[server].enabled = want; // V1
        else throw new Error('未找到该 MCP server：' + server);
      } else if (['Windsurf', 'Antigravity', 'Cline', 'Roo', 'Kiro'].includes(agent)) {
        if (!cfg.mcpServers?.[server]) throw new Error('未找到该 MCP server：' + server);
        cfg.mcpServers[server].disabled = !want;
      }
      next = JSON.stringify(cfg, null, 2) + '\n';
      const reparsed = JSON.parse(next);
      const afterKeys = keyCount(reparsed) + keyCount(reparsed.mcpServers) + keyCount(reparsed.mcp);
      if (afterKeys < beforeKeys) throw new Error('配置键数异常减少，已中止');
      if (next.length < raw.length * 0.5) throw new Error('配置异常缩水，已中止');
    }
    // 并发检测：外部改过就中止，绝不用备份覆盖回去
    const nowRaw = await fs.promises.readFile(file, 'utf8');
    if (crypto.createHash('sha256').update(nowRaw).digest('hex') !== beforeHash)
      throw new Error('配置已被外部修改，请刷新后重试');
    const backupDir = path.join(this.userData, 'mcp-backups');
    await fs.promises.mkdir(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, crypto.createHash('sha256').update(file).digest('hex').slice(0, 12) + BACKUP_SUFFIX);
    await fs.promises.writeFile(backupPath, raw, { mode: 0o600 }); // 含密钥：放私有目录不累积
    const tmp = file + '.tmp-' + process.pid;
    await fs.promises.writeFile(tmp, next);
    await retry(() => fs.promises.rename(tmp, file));
    // 写后回读校验
    const verify = await fs.promises.readFile(file, 'utf8');
    if (verify !== next) throw new Error('写入校验失败，原配置备份在 ' + backupPath);
    return `${server} 已${want ? '启用' : '禁用'}（原配置已备份${agent === 'Codex' ? '，需重启 Codex 生效' : '，新会话生效'}）`;
  }
}
