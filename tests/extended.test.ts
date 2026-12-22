import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs'; import * as os from 'os'; import * as path from 'path';
import { parseSkillMd, estimateTokens } from '../src/core/skill';
import { validateSkillName, planToggle, normalizePath, samePath, presetDiff } from '../src/core/engine';
import { createLink, safeRemoveLink, removeTreeSafe, treeInfo, copyTree } from '../src/core/fsops';
import { Store, normalizeState, migrateLegacyUserData } from '../src/main/store';
import type { SkillRecord, Target } from '../src/core/types';

let root: string;
beforeEach(async () => { root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kura-x-')); });
afterEach(async () => { await removeTreeSafe(root); });

describe('frontmatter 边界', () => {
  it('BOM 不破坏解析', () => {
    const p = parseSkillMd('\uFEFF---\nname: demo\ndescription: 做演示\n---\nbody', 'demo');
    expect(p.name).toBe('demo'); expect(p.health).toEqual([]);
  });
  it('块标量 description', () => {
    const p = parseSkillMd('---\nname: demo\ndescription: >\n  第一行\n  第二行\n---\n', 'demo');
    expect(p.description).toBe('第一行 第二行');
  });
  it('引号包裹', () => {
    const p = parseSkillMd('---\nname: "demo"\ndescription: \'带引号\'\n---\n', 'demo');
    expect(p.name).toBe('demo'); expect(p.description).toBe('带引号');
  });
  it('中文 description 与超长警告', () => {
    const p = parseSkillMd(`---\nname: demo\ndescription: ${'汉'.repeat(1100)}\n---\n`, 'demo');
    expect(p.health.join()).toContain('1024');
  });
  it('无 frontmatter 不崩', () => {
    const p = parseSkillMd('# just markdown', 'demo');
    expect(p.name).toBe('demo'); expect(p.health.length).toBeGreaterThan(0);
  });
  it('CRLF', () => {
    const p = parseSkillMd('---\r\nname: demo\r\ndescription: d\r\n---\r\nbody', 'demo');
    expect(p.name).toBe('demo'); expect(p.description).toBe('d');
  });
});

describe('token 估算边界', () => {
  it('空与单字', () => { expect(estimateTokens('')).toBe(0); expect(estimateTokens('a')).toBe(1); });
  it('日文假名按 CJK 密度', () => expect(estimateTokens('あ'.repeat(160))).toBe(100));
  it('混合', () => expect(estimateTokens('abcd' + '汉'.repeat(16))).toBe(11));
});

describe('文件名校验扩展', () => {
  it.each(['CON', 'con.txt', 'PRN', 'aux', 'NUL.md', 'COM1', 'lpt9', 'demo.', 'demo ', '.hidden', 'a/b', 'a:b', 'a|b', ''])(
    '拒绝 %s', (n) => expect(validateSkillName(n)).toBeTruthy());
  it.each(['pdf-tools', 'my.skill', '中文技能', 'a b', 'skill_2'])(
    '接受 %s', (n) => expect(validateSkillName(n)).toBeNull());
});

describe('路径规范化', () => {
  it('UNC 前缀等价', () => expect(samePath('\\\\?\\UNC\\server\\share\\demo', '\\\\server\\share\\demo')).toBe(true));
  it('normalizePath 幂等', () => {
    const p = '\\\\?\\C:\\Vault\\Demo\\';
    expect(normalizePath(normalizePath(p))).toBe(normalizePath(p));
  });
});

describe('状态机扩展', () => {
  const skill = { id: '1', name: 'demo', vaultPath: '/vault/demo', hash: 'h' } as SkillRecord;
  const target = { id: 't', label: 'T', path: '/x', agents: [], kind: 'agent' } as Target;
  it('自有坏链启用→修复，停用→清理', () => {
    const e = { targetId: 't', name: 'demo', path: '/x/demo', kind: 'broken-link' as const, linkTarget: '/vault/demo' };
    expect(planToggle(skill, target, e, true).action).toBe('ensure-link');
    expect(planToggle(skill, target, e, false).action).toBe('ensure-absent');
  });
  it('他人坏链拦截', () => {
    const e = { targetId: 't', name: 'demo', path: '/x/demo', kind: 'broken-link' as const, linkTarget: '/elsewhere' };
    expect(planToggle(skill, target, e, true).action).toBe('conflict');
    expect(planToggle(skill, target, e, false).action).toBe('conflict');
  });
  it('普通文件占位拦截', () => {
    const e = { targetId: 't', name: 'demo', path: '/x/demo', kind: 'file' as const };
    expect(planToggle(skill, target, e, true).action).toBe('conflict');
  });
  it('预设重复 id 与常开', () => {
    const d = presetDiff(['a', 'a'], new Set(['a', 'keep']), 'switch', ['keep']);
    expect(d.enable).toEqual([]); expect(d.disable).toEqual([]);
  });
});

describe('文件层扩展', () => {
  async function mkSkill(dir: string) {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n');
  }
  it('中文与空格路径往返', async () => {
    const vault = path.join(root, '仓 库', '我的 skill'); await mkSkill(vault);
    const dest = path.join(root, '目 标', '我的 skill');
    await createLink(vault, dest);
    expect(fs.existsSync(path.join(dest, 'SKILL.md'))).toBe(true);
    await safeRemoveLink(dest, vault);
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(path.join(vault, 'SKILL.md'))).toBe(true);
  });
  it('长路径明确报错', async () => {
    const vault = path.join(root, 'v'); await mkSkill(vault);
    const dest = path.join(root, 'a'.repeat(80), 'b'.repeat(80), 'c'.repeat(80), 'demo');
    await expect(createLink(vault, dest)).rejects.toThrow('路径过长');
  });
  it('拷贝保留可执行位、清只读', async () => {
    const src = path.join(root, 'src'); await mkSkill(src);
    await fs.promises.mkdir(path.join(src, 'scripts'));
    const sh = path.join(src, 'scripts', 'run.sh');
    await fs.promises.writeFile(sh, '#!/bin/sh\n'); await fs.promises.chmod(sh, 0o755);
    const ro = path.join(src, 'ro.txt'); await fs.promises.writeFile(ro, 'x'); await fs.promises.chmod(ro, 0o444);
    const dst = path.join(root, 'dst'); await copyTree(src, dst);
    if (process.platform !== 'win32') expect((await fs.promises.stat(path.join(dst, 'scripts', 'run.sh'))).mode & 0o111).toBeTruthy();
    await removeTreeSafe(dst); // 只读文件也要能删
    expect(fs.existsSync(dst)).toBe(false);
  });
  it('嵌套链接拷贝重建且哈希区分目标', async () => {
    const src = path.join(root, 'src'); await mkSkill(src);
    const other1 = path.join(root, 'o1'); await fs.promises.mkdir(other1);
    const other2 = path.join(root, 'o2'); await fs.promises.mkdir(other2);
    await createLink(other1, path.join(src, 'nested'));
    const h1 = (await treeInfo(src)).hash;
    const dst = path.join(root, 'dst'); await copyTree(src, dst);
    expect((await fs.promises.lstat(path.join(dst, 'nested'))).isSymbolicLink()).toBe(true);
    expect((await treeInfo(dst)).hash).toBe(h1);
    await safeRemoveLink(path.join(src, 'nested'), other1);
    await createLink(other2, path.join(src, 'nested'));
    expect((await treeInfo(src)).hash).not.toBe(h1);
  });
  it('空目录进哈希', async () => {
    const a = path.join(root, 'a'); await mkSkill(a);
    const h1 = (await treeInfo(a)).hash;
    await fs.promises.mkdir(path.join(a, 'empty'));
    expect((await treeInfo(a)).hash).not.toBe(h1);
  });
  it('隐藏文件拷贝与哈希覆盖', async () => {
    const src = path.join(root, 'src'); await mkSkill(src);
    await fs.promises.writeFile(path.join(src, '.hidden'), 'secret-ish');
    const dst = path.join(root, 'dst'); await copyTree(src, dst);
    expect(fs.existsSync(path.join(dst, '.hidden'))).toBe(true);
    expect((await treeInfo(dst)).hash).toBe((await treeInfo(src)).hash);
  });
});

describe('Store 恢复与迁移', () => {
  it('state 损坏从 .bak 恢复', async () => {
    const dir = path.join(root, 'store'); await fs.promises.mkdir(dir, { recursive: true });
    const good = { skills: [{ id: '1', name: 'keep', vaultPath: '/v/keep' }], presets: [], log: [],
      settings: { vaultPath: '/v', customTargets: [], theme: 'dark', windowPreset: 200000, alwaysOn: [] } };
    await fs.promises.writeFile(path.join(dir, 'state.json'), '{corrupt');
    await fs.promises.writeFile(path.join(dir, 'state.json.bak'), JSON.stringify(good));
    const st = new Store(dir, '/v');
    expect(st.state.skills).toHaveLength(1);
    expect(st.recoveredFromBackup).toBe(true);
    // 恢复后主文件已修复
    expect(JSON.parse(await fs.promises.readFile(path.join(dir, 'state.json'), 'utf8')).skills).toHaveLength(1);
  });
  it('字段缺失/类型错误不崩', () => {
    const s = normalizeState({ skills: 'oops', settings: { theme: 'blue' } }, '/v');
    expect(s.skills).toEqual([]); expect(s.settings.theme).toBe('light'); expect(s.settings.vaultPath).toBe('/v');
    expect(normalizeState(null, '/v').skills).toEqual([]);
    expect(normalizeState({ skills: [{ bad: 1 }, { id: '1', name: 'a', vaultPath: '/v/a' }] }, '/v').skills).toHaveLength(1);
  });
  it('改名迁移：旧 userData 有状态则复制，新目录已有则不动', async () => {
    const legacy = path.join(root, 'SkillVault'); const fresh = path.join(root, 'Kura');
    await fs.promises.mkdir(legacy, { recursive: true });
    await fs.promises.writeFile(path.join(legacy, 'state.json'), '{"skills":[]}');
    await fs.promises.writeFile(path.join(legacy, 'wal.jsonl'), '{}\n');
    expect(migrateLegacyUserData(fresh, [legacy])).toBe(legacy);
    expect(fs.existsSync(path.join(fresh, 'state.json'))).toBe(true);
    expect(fs.existsSync(path.join(legacy, 'state.json'))).toBe(true); // 不删旧的
    await fs.promises.writeFile(path.join(fresh, 'state.json'), '{"skills":[1]}');
    expect(migrateLegacyUserData(fresh, [legacy])).toBeNull();
    expect(await fs.promises.readFile(path.join(fresh, 'state.json'), 'utf8')).toContain('[1]');
  });
  it('WAL intent 崩溃恢复标记失败', async () => {
    const dir = path.join(root, 'store2');
    const st = new Store(dir, '/v');
    st.walIntent({ id: 'x', at: new Date().toISOString(), op: 'enable', summary: 's', status: 'intent' });
    const st2 = new Store(dir, '/v');
    const stuck = st2.recover();
    expect(stuck).toHaveLength(1);
    expect(st2.state.log[0].status).toBe('failed');
  });
});

describe('安全静态检查', () => {
  it('全仓无 fs.rm recursive 调用（junction 穿透防线）', async () => {
    const files = ['src/core/fsops.ts', 'src/core/engine.ts', 'src/main/service.ts', 'src/main/store.ts', 'src/main/main.ts'];
    for (const f of files) {
      const text = await fs.promises.readFile(path.join(process.cwd(), f), 'utf8');
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/\.rm\(|\.rmSync\(/);
    }
  });
});
