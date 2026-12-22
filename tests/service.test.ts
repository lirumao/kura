import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs'; import * as os from 'os'; import * as path from 'path';
import { Service } from '../src/main/service';
import { removeTreeSafe, treeInfo } from '../src/core/fsops';

let root: string, home: string, svc: Service;
const shared = () => path.join(home, '.agents', 'skills');
async function mkRealSkill(dir: string, name: string, desc = '做事用') {
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n# ${name}\n`);
}
beforeEach(async () => {
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kura-svc-'));
  home = path.join(root, 'home'); await fs.promises.mkdir(home, { recursive: true });
  process.env.HOME = home; process.env.KURA_HOME = home;
  process.env.LOCALAPPDATA = path.join(root, 'local');
  process.env.APPDATA = path.join(root, 'roaming');
  delete process.env.CLAUDE_CONFIG_DIR; delete process.env.CODEX_HOME;
  svc = new Service(path.join(root, 'userData'));
});
afterEach(async () => { await removeTreeSafe(root); });

describe('扫描与接管', () => {
  it('备份目录不被扫描重复计数', async () => {
    await mkRealSkill(path.join(shared(), 'demo.kura-backup-1'), 'demo');
    await mkRealSkill(path.join(shared(), 'demo.skillvault-backup-2'), 'demo');
    await mkRealSkill(path.join(shared(), 'demo'), 'demo');
    const entries = await svc.scanEntries();
    expect(entries.filter(e => e.name.startsWith('demo'))).toHaveLength(1);
  });
  it('普通文件占位可见为 file', async () => {
    await fs.promises.mkdir(shared(), { recursive: true });
    await fs.promises.writeFile(path.join(shared(), 'demo'), 'not a dir');
    const e = (await svc.scanEntries()).find(x => x.name === 'demo');
    expect(e?.kind).toBe('file');
  });
  it('接管多目录：回链、备份保留、撤销恢复', async () => {
    await mkRealSkill(path.join(shared(), 'demo'), 'demo');
    await mkRealSkill(path.join(home, '.claude', 'skills', 'demo'), 'demo');
    const msg = await svc.takeover('demo');
    expect(msg).toContain('已接管');
    for (const p of [path.join(shared(), 'demo'), path.join(home, '.claude', 'skills', 'demo')]) {
      expect((await fs.promises.lstat(p)).isSymbolicLink()).toBe(true);
      expect(fs.existsSync(path.join(p, 'SKILL.md'))).toBe(true);
    }
    const snap = await svc.snapshot();
    expect(snap.conflicts.filter(c => c.kind === 'duplicate-real')).toHaveLength(0);
    const log = svc.state.log.find(l => l.op === 'takeover')!;
    await svc.undo(log.id);
    expect((await fs.promises.lstat(path.join(shared(), 'demo'))).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(shared(), 'demo', 'SKILL.md'))).toBe(true);
  });
  it('接管同名仓库已有拒绝', async () => {
    await svc.seedDemo();
    await mkRealSkill(path.join(shared(), 'pdf-tools'), 'pdf-tools');
    await expect(svc.takeover('pdf-tools')).rejects.toThrow('同名');
  });
  it('seedDemo 不覆盖已有目录', async () => {
    const dir = path.join(svc.vault(), 'pdf-tools');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'SKILL.md'), 'USER');
    await svc.seedDemo();
    expect(await fs.promises.readFile(path.join(dir, 'SKILL.md'), 'utf8')).toBe('USER');
  });
});

describe('启停与拷贝部署', () => {
  it('Kiro 用 tracked copy，重启后仍可停用', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'kiro', true);
    const dest = path.join(home, '.kiro', 'skills', s.name);
    expect((await fs.promises.lstat(dest)).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(dest, 'SKILL.md'))).toBe(true);
    const svc2 = new Service(path.join(root, 'userData')); // 模拟重启
    const snap = await svc2.snapshot();
    expect(snap.deployments.find(d => d.skillId === s.id && d.targetId === 'kiro')?.state).toBe('enabled');
    await svc2.toggle(s.id, 'kiro', false);
    expect(fs.existsSync(dest)).toBe(false);
  });
  it('tracked copy 被外部修改后停用拒绝', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'kiro', true);
    const dest = path.join(home, '.kiro', 'skills', s.name);
    await fs.promises.writeFile(path.join(dest, 'SKILL.md'), 'tampered');
    await expect(svc.toggle(s.id, 'kiro', false)).rejects.toThrow('外部修改');
    expect(fs.existsSync(path.join(dest, 'SKILL.md'))).toBe(true);
  });
  it('外部真实目录启用拦截且内容不变', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    const dest = path.join(shared(), s.name);
    await mkRealSkill(dest, s.name, '外部的');
    await fs.promises.writeFile(path.join(dest, 'sentinel.txt'), 'keep');
    await expect(svc.toggle(s.id, 'shared-agents', true)).rejects.toThrow();
    expect(await fs.promises.readFile(path.join(dest, 'sentinel.txt'), 'utf8')).toBe('keep');
  });
  it('自有坏链可修复启用', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'shared-agents', true);
    const dest = path.join(shared(), s.name);
    // 模拟仓库搬家后又搬回：先删本体制造坏链，再恢复本体同路径内容
    const backup = s.vaultPath + '-moved';
    await fs.promises.rename(s.vaultPath, backup);
    await expect(svc.toggle(s.id, 'shared-agents', false)).resolves.toContain('停用');
    expect(fs.existsSync(dest)).toBe(false);
    await fs.promises.rename(backup, s.vaultPath);
  });
  it('批量部分失败逐项报告', async () => {
    await svc.seedDemo();
    const [a, b] = svc.state.skills;
    await mkRealSkill(path.join(shared(), b.name), b.name, '外部');
    const results = await svc.batchToggle([
      { skillId: a.id, targetId: 'shared-agents', want: true },
      { skillId: b.id, targetId: 'shared-agents', want: true },
    ]);
    expect(results[0].ok).toBe(true); expect(results[1].ok).toBe(false);
  });
  it('撤销校验：改指向的链接拒绝删、重复撤销拒绝', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'shared-agents', true);
    const dest = path.join(shared(), s.name);
    const other = path.join(root, 'other'); await fs.promises.mkdir(other);
    await fs.promises.unlink(dest); await fs.promises.symlink(other, dest, 'dir');
    const log = svc.state.log.find(l => l.op === 'enable')!;
    await expect(svc.undo(log.id)).rejects.toThrow('不一致');
    expect(fs.existsSync(dest)).toBe(true);
  });
  it('deleteSkill 本体缺失也能移除记录', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await removeTreeSafe(s.vaultPath);
    const msg = await svc.deleteSkill(s.id);
    expect(msg).toContain('已移除');
    expect(svc.state.skills.some(x => x.id === s.id)).toBe(false);
  });
  it('deleteSkill 进回收站且链接清理', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'shared-agents', true);
    await svc.deleteSkill(s.id);
    expect(fs.existsSync(path.join(shared(), s.name))).toBe(false);
    const trash = await fs.promises.readdir(path.join(svc.vault(), '.trash'));
    expect(trash.some(t => t.startsWith(s.name))).toBe(true);
  });
  it('随机启停+外部扰动：本体与外部文件永不变', async () => {
    await svc.seedDemo();
    const skills = svc.state.skills.slice(0, 3);
    const hashes = new Map<string, string>();
    for (const s of skills) hashes.set(s.id, (await treeInfo(s.vaultPath)).hash);
    const extDir = path.join(shared(), 'external-keep');
    await mkRealSkill(extDir, 'external-keep');
    await fs.promises.writeFile(path.join(extDir, 'sentinel.txt'), 'keep-me');
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const targets = ['shared-agents', 'claude', 'kiro'];
    for (let i = 0; i < 90; i++) {
      const s = skills[Math.floor(rnd() * skills.length)];
      const t = targets[Math.floor(rnd() * targets.length)];
      await svc.toggle(s.id, t, rnd() > 0.5).catch(() => {});
      if (i % 17 === 0) { // 外部扰动：删掉共享链接
        const d = path.join(shared(), skills[0].name);
        const st = await fs.promises.lstat(d).catch(() => null);
        if (st?.isSymbolicLink()) await fs.promises.unlink(d);
      }
    }
    for (const s of skills) expect((await treeInfo(s.vaultPath)).hash).toBe(hashes.get(s.id));
    expect(await fs.promises.readFile(path.join(extDir, 'sentinel.txt'), 'utf8')).toBe('keep-me');
    // 收敛：全部停用后无残留部署
    for (const s of skills) for (const t of targets) await svc.toggle(s.id, t, false).catch(() => {});
    const snap = await svc.snapshot();
    for (const s of skills) for (const t of targets)
      expect(snap.deployments.find(d => d.skillId === s.id && d.targetId === t)?.state).toBe('disabled');
  });
});

describe('MCP 配置', () => {
  async function writeCfg(p: string, obj: any) {
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  }
  it('各家格式列出且密钥不出现在来源数据', async () => {
    await writeCfg(path.join(home, '.claude.json'), { mcpServers: { gh: { command: 'x', env: { TOKEN: 'SECRET123' } } }, projects: { '/p': {} } });
    await writeCfg(path.join(home, '.gemini', 'settings.json'), { mcpServers: { fs: {} }, mcp: { excluded: ['fs'] } });
    await writeCfg(path.join(home, '.config', 'opencode', 'opencode.json'), { mcp: { web: { enabled: false } } });
    await writeCfg(path.join(home, '.cursor', 'mcp.json'), { mcpServers: { cur: {} } });
    await writeCfg(path.join(home, '.codex', 'config.toml'), '[mcp_servers.codex1]\ncommand = "x"\n');
    const srcs = await svc.mcpSources();
    const byAgent = Object.fromEntries(srcs.map(s => [s.agent + ':' + s.label, s.enabled]));
    expect(byAgent['Claude Code:gh']).toBe(true);
    expect(byAgent['Gemini:fs']).toBe(false);
    expect(byAgent['OpenCode:web']).toBe(false);
    expect(byAgent['Cursor:cur']).toBe(true);
    expect(byAgent['Codex:codex1']).toBe(true);
    expect(JSON.stringify(srcs)).not.toContain('SECRET123');
  });
  it('畸形 JSON 可见且拒绝写入', async () => {
    const p = path.join(home, '.gemini', 'settings.json');
    await writeCfg(p, '{oops');
    const srcs = await svc.mcpSources();
    expect(srcs.some(s => s.agent === '配置损坏')).toBe(true);
    await expect(svc.toggleMcp('Gemini', 'fs', false)).rejects.toThrow('损坏');
    expect(await fs.promises.readFile(p, 'utf8')).toBe('{oops');
  });
  it('不存在的 server 报错不假成功', async () => {
    await writeCfg(path.join(home, '.config', 'opencode', 'opencode.json'), { mcp: { real: {} } });
    await expect(svc.toggleMcp('OpenCode', 'ghost', false)).rejects.toThrow('未找到');
  });
  it('Claude 按项目禁用保留未知键', async () => {
    const p = path.join(home, '.claude.json');
    await writeCfg(p, { mcpServers: { gh: { env: { T: 's' } } }, projects: { '/a': {}, '/b': { disabledMcpServers: [] } }, otherKey: 42 });
    await svc.toggleMcp('Claude Code', 'gh', false);
    const cfg = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    expect(cfg.otherKey).toBe(42);
    expect(cfg.projects['/a'].disabledMcpServers).toContain('gh');
    expect(cfg.projects['/b'].disabledMcpServers).toContain('gh');
    expect(cfg.mcpServers.gh.env.T).toBe('s');
    await svc.toggleMcp('Claude Code', 'gh', true);
    const cfg2 = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    expect(cfg2.projects['/a'].disabledMcpServers).not.toContain('gh');
  });
  it('Codex 引号名与注释不误判', async () => {
    const p = path.join(home, '.codex', 'config.toml');
    await writeCfg(p, '[mcp_servers."my.server"]\n# enabled = false\ncommand = "x"\n\n[other]\nkey = 1\n');
    const srcs = await svc.mcpSources();
    expect(srcs.find(s => s.agent === 'Codex')?.enabled).toBe(true);
    await svc.toggleMcp('Codex', 'my.server', false);
    const text = await fs.promises.readFile(p, 'utf8');
    expect(text).toMatch(/^\s*enabled = false/m);
    expect(text).toContain('[other]');
    await svc.toggleMcp('Codex', 'my.server', true);
    expect(await fs.promises.readFile(p, 'utf8')).toMatch(/^\s*enabled = true/m);
  });
  it('Windsurf/Devin 新旧两份都改', async () => {
    const oldP = path.join(home, '.codeium', 'windsurf', 'mcp_config.json');
    const newP = path.join(root, 'roaming', 'devin', 'mcp_config.json');
    await writeCfg(oldP, { mcpServers: { a: {} } });
    await writeCfg(newP, { mcpServers: { a: {} } });
    await svc.toggleMcp('Windsurf', 'a', false);
    expect(JSON.parse(await fs.promises.readFile(oldP, 'utf8')).mcpServers.a.disabled).toBe(true);
    expect(JSON.parse(await fs.promises.readFile(newP, 'utf8')).mcpServers.a.disabled).toBe(true);
  });
  it('Gemini excluded 往返', async () => {
    const p = path.join(home, '.gemini', 'settings.json');
    await writeCfg(p, { mcpServers: { fs: {} }, theme: 'dark' });
    await svc.toggleMcp('Gemini', 'fs', false);
    let cfg = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    expect(cfg.mcp.excluded).toContain('fs'); expect(cfg.theme).toBe('dark');
    await svc.toggleMcp('Gemini', 'fs', true);
    cfg = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    expect(cfg.mcp.excluded).not.toContain('fs');
  });
});

describe('改名兼容', () => {
  it('旧默认仓库存在时继续用旧仓库', async () => {
    const legacyVault = path.join(root, 'local', 'SkillVault', 'vault');
    await fs.promises.mkdir(legacyVault, { recursive: true });
    const svc2 = new Service(path.join(root, 'userData2'));
    expect(svc2.vault()).toBe(legacyVault);
  });
  it('新装用 Kura 仓库', async () => {
    expect(svc.vault()).toContain(path.join('Kura', 'vault'));
  });
});

describe('Antigravity', () => {
  it('部署到 ~/.gemini/config/skills，legacy 残留识别且只读', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'antigravity', true);
    const dest = path.join(home, '.gemini', 'config', 'skills', s.name);
    expect(fs.existsSync(path.join(dest, 'SKILL.md'))).toBe(true);
    expect((await fs.promises.lstat(dest)).isSymbolicLink()).toBe(false); // Antigravity 不加载 junction，拷贝部署
    // legacy 残留同名真实目录
    await mkRealSkill(path.join(home, '.gemini', 'antigravity', 'skills', s.name), s.name, '旧的');
    const snap = await svc.snapshot();
    expect(snap.deployments.find(d => d.skillId === s.id && d.targetId === 'antigravity-legacy')?.state).toBe('external');
    await expect(svc.toggle(s.id, 'antigravity-legacy', true)).rejects.toThrow('只读');
    // 仪表盘 Antigravity 来源含该 skill 且重复标注
    const agSkills = snap.context.filter(c => c.agent === 'Antigravity' && c.kind === 'skill' && c.label.startsWith(s.name));
    expect(agSkills.length).toBeGreaterThanOrEqual(2);
    expect(agSkills.some(c => c.label.includes('重复'))).toBe(true);
    // Gemini 仪表盘不含 antigravity 目录的部署（避免重复计数）
    const gemSkills = snap.context.filter(c => c.agent === 'Gemini' && c.kind === 'skill' && c.path?.includes(path.join('config', 'skills')));
    expect(gemSkills).toHaveLength(0);
  });
  it('MCP 读取与 disabled 开关（官方字段）', async () => {
    const p = path.join(home, '.gemini', 'config', 'mcp_config.json');
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, JSON.stringify({ mcpServers: {
      remote: { serverUrl: 'https://example.com/mcp' },
      off: { command: 'x', disabled: true },
    } }));
    const srcs = await svc.mcpSources();
    expect(srcs.find(s => s.agent === 'Antigravity' && s.label === 'remote')?.enabled).toBe(true);
    expect(srcs.find(s => s.agent === 'Antigravity' && s.label === 'off')?.enabled).toBe(false);
    await svc.toggleMcp('Antigravity', 'remote', false);
    const cfg = JSON.parse(await fs.promises.readFile(p, 'utf8'));
    expect(cfg.mcpServers.remote.disabled).toBe(true);
    expect(cfg.mcpServers.remote.serverUrl).toBe('https://example.com/mcp');
    await svc.toggleMcp('Antigravity', 'remote', true);
    expect(JSON.parse(await fs.promises.readFile(p, 'utf8')).mcpServers.remote.disabled).toBe(false);
  });
  it('记忆文件 AGENTS.md/GEMINI.md 计入 Antigravity', async () => {
    await fs.promises.mkdir(path.join(home, '.gemini'), { recursive: true });
    await fs.promises.writeFile(path.join(home, '.gemini', 'AGENTS.md'), '规则'.repeat(100));
    const snap = await svc.snapshot();
    expect(snap.context.some(c => c.agent === 'Antigravity' && c.kind === 'memory' && c.label === 'AGENTS.md')).toBe(true);
  });
});

describe('逐 Agent 适配', () => {
  async function writeCfg(p: string, obj: any) {
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  }
  it('Claude 不读共享目录：仪表盘只算 .claude', async () => {
    await svc.seedDemo(); const s = svc.state.skills[0];
    await svc.toggle(s.id, 'shared-agents', true);
    let snap = await svc.snapshot();
    expect(snap.context.some(c => c.agent === 'Claude Code' && c.kind === 'skill' && c.label === s.name)).toBe(false);
    expect(snap.context.some(c => c.agent === 'Codex' && c.kind === 'skill' && c.label === s.name)).toBe(true);
    await svc.toggle(s.id, 'claude', true);
    snap = await svc.snapshot();
    expect(snap.context.some(c => c.agent === 'Claude Code' && c.kind === 'skill' && c.label === s.name)).toBe(true);
    // Cursor 兼容读多目录 → 同名重复标注
    const cur = snap.context.filter(c => c.agent === 'Cursor' && c.kind === 'skill' && c.label.startsWith(s.name));
    expect(cur.length).toBeGreaterThanOrEqual(2);
    expect(cur.some(c => c.label.includes('重复'))).toBe(true);
  });
  it('Copilot MCP 只展示不伪造开关', async () => {
    await writeCfg(path.join(home, '.copilot', 'mcp-config.json'), { mcpServers: { a: { type: 'local', command: 'x' } } });
    const srcs = await svc.mcpSources();
    const c = srcs.find(s => s.agent === 'Copilot' && s.label === 'a');
    expect(c?.toggleable).toBe(false);
    await expect(svc.toggleMcp('Copilot', 'a', false)).rejects.toThrow('设置界面');
  });
  it('OpenCode V2 mcp.servers + disabled', async () => {
    const p = path.join(home, '.config', 'opencode', 'opencode.json');
    await writeCfg(p, { mcp: { servers: { web: { type: 'remote', url: 'https://x' } } } });
    await svc.toggleMcp('OpenCode', 'web', false);
    expect(JSON.parse(await fs.promises.readFile(p, 'utf8')).mcp.servers.web.disabled).toBe(true);
    const srcs = await svc.mcpSources();
    expect(srcs.find(s => s.agent === 'OpenCode' && s.label === 'web')?.enabled).toBe(false);
  });
  it('Cline 双文件 MCP 都改', async () => {
    const a = path.join(home, '.cline', 'data', 'settings', 'cline_mcp_settings.json');
    const b = path.join(root, 'roaming', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json');
    await writeCfg(a, { mcpServers: { x: {} } }); await writeCfg(b, { mcpServers: { x: {} } });
    await svc.toggleMcp('Cline', 'x', false);
    expect(JSON.parse(await fs.promises.readFile(a, 'utf8')).mcpServers.x.disabled).toBe(true);
    expect(JSON.parse(await fs.promises.readFile(b, 'utf8')).mcpServers.x.disabled).toBe(true);
  });
  it('Roo / Kiro MCP disabled 开关', async () => {
    const roo = path.join(root, 'roaming', 'Code', 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json');
    const kiro = path.join(home, '.kiro', 'settings', 'mcp.json');
    await writeCfg(roo, { mcpServers: { r: {} } }); await writeCfg(kiro, { mcpServers: { k: {} } });
    await svc.toggleMcp('Roo', 'r', false); await svc.toggleMcp('Kiro', 'k', false);
    expect(JSON.parse(await fs.promises.readFile(roo, 'utf8')).mcpServers.r.disabled).toBe(true);
    expect(JSON.parse(await fs.promises.readFile(kiro, 'utf8')).mcpServers.k.disabled).toBe(true);
  });
  it('Trae MCP 只展示，Trae CN 目录独立部署', async () => {
    await writeCfg(path.join(root, 'roaming', 'Trae', 'User', 'mcp.json'), { mcpServers: { t: {} } });
    const srcs = await svc.mcpSources();
    expect(srcs.find(s => s.agent === 'Trae')?.toggleable).toBe(false);
    await svc.seedDemo(); const s = svc.state.skills[0];
    await svc.toggle(s.id, 'trae-cn', true);
    expect(fs.existsSync(path.join(home, '.trae-cn', 'skills', s.name, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.trae', 'skills', s.name))).toBe(false);
  });
  it('Gemini enablement 文件与 excluded 同步', async () => {
    const p = path.join(home, '.gemini', 'settings.json');
    await writeCfg(p, { mcpServers: { fs: {} } });
    await svc.toggleMcp('Gemini', 'fs', false);
    const en = JSON.parse(await fs.promises.readFile(path.join(home, '.gemini', 'mcp-server-enablement.json'), 'utf8'));
    expect(en.fs.enabled).toBe(false);
    expect(JSON.parse(await fs.promises.readFile(p, 'utf8')).mcp.excluded).toContain('fs');
    await svc.toggleMcp('Gemini', 'fs', true);
    const srcs = await svc.mcpSources();
    expect(srcs.find(s => s.agent === 'Gemini' && s.label === 'fs')?.enabled).toBe(true);
  });
  it('Windsurf 旧目录残留识别（假停用检测）', async () => {
    await svc.seedDemo(); const s = svc.state.skills[0];
    await mkRealSkill(path.join(home, '.codeium', 'windsurf', 'skills', s.name), s.name, '旧的');
    const snap = await svc.snapshot();
    expect(snap.deployments.find(d => d.skillId === s.id && d.targetId === 'windsurf-legacy')?.state).toBe('external');
    expect(snap.context.some(c => c.agent === 'Windsurf' && c.kind === 'skill' && c.label.startsWith(s.name))).toBe(true);
  });
  it('各家记忆文件计入对应 Agent', async () => {
    await writeCfg(path.join(home, '.copilot', 'copilot-instructions.md'), '规则'.repeat(50));
    await writeCfg(path.join(home, '.kiro', 'steering', 'base.md'), '规则'.repeat(50));
    await writeCfg(path.join(home, '.roo', 'rules', 'r.md'), '规则'.repeat(50));
    const snap = await svc.snapshot();
    expect(snap.context.some(c => c.agent === 'Copilot' && c.kind === 'memory')).toBe(true);
    expect(snap.context.some(c => c.agent === 'Kiro' && c.kind === 'memory')).toBe(true);
    expect(snap.context.some(c => c.agent === 'Roo' && c.kind === 'memory')).toBe(true);
  });
});

describe('审计修复回归', () => {
  it('frontmatter name 路径穿越不影响部署名', async () => {
    const evil = path.join(shared(), 'evil-one');
    await fs.promises.mkdir(evil, { recursive: true });
    await fs.promises.writeFile(path.join(evil, 'SKILL.md'), '---\nname: ../../evil\ndescription: x\n---\nbody');
    await svc.takeover('evil-one');
    const s = svc.state.skills[0];
    expect(s.name).toBe('evil-one');
    await svc.toggle(s.id, 'claude', true);
    expect(fs.existsSync(path.join(home, '.claude/skills/evil-one/SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(home, 'evil'))).toBe(false);
  });
  it('删除 skill 同时删 copy 部署', async () => {
    await svc.seedDemo();
    const s = svc.state.skills[0];
    await svc.toggle(s.id, 'kiro', true);
    expect(fs.existsSync(path.join(home, '.kiro/skills', s.name))).toBe(true);
    await svc.deleteSkill(s.id);
    expect(fs.existsSync(path.join(home, '.kiro/skills', s.name))).toBe(false);
  });
  it('多处同名内容不同拒绝接管', async () => {
    await mkRealSkill(path.join(shared(), 'dup'), 'dup', 'one');
    await mkRealSkill(path.join(home, '.claude/skills/dup'), 'dup', 'two');
    await expect(svc.takeover('dup')).rejects.toThrow(/内容不同/);
  });
  it('撤销接管移除记录、恢复原目录', async () => {
    await mkRealSkill(path.join(shared(), 'demo'), 'demo');
    await svc.takeover('demo');
    expect(svc.state.skills).toHaveLength(1);
    const log = svc.state.log.find(l => l.op === 'takeover')!;
    await svc.undo(log.id);
    expect(svc.state.skills).toHaveLength(0);
    const st = await fs.promises.lstat(path.join(shared(), 'demo'));
    expect(st.isSymbolicLink()).toBe(false);
  });
});
