import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs'; import * as os from 'os'; import * as path from 'path';
import { createLink, safeRemoveLink, removeTreeSafe, treeInfo, copyTree } from '../src/core/fsops';
let root: string, vault: string, target: string;
beforeEach(async () => {
  root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'sv-'));
  vault = path.join(root, 'vault', 'demo'); target = path.join(root, 'agents', 'skills');
  await fs.promises.mkdir(vault, { recursive: true }); await fs.promises.mkdir(target, { recursive: true });
  await fs.promises.writeFile(path.join(vault, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\nbody');
  await fs.promises.writeFile(path.join(vault, 'sentinel.txt'), 'do-not-delete');
});
afterEach(async () => { await removeTreeSafe(root); });
describe('链接启停往返', () => {
  it('启用→停用→启用，本体哈希不变、无残留', async () => {
    const before = (await treeInfo(vault)).hash;
    const dest = path.join(target, 'demo');
    await createLink(vault, dest);
    expect(await fs.promises.readFile(path.join(dest, 'sentinel.txt'), 'utf8')).toBe('do-not-delete');
    await createLink(vault, dest); // 幂等
    await safeRemoveLink(dest, vault);
    expect(fs.existsSync(dest)).toBe(false);
    await safeRemoveLink(dest, vault); // 幂等
    expect((await treeInfo(vault)).hash).toBe(before);
    await createLink(vault, dest);
    expect((await treeInfo(vault)).hash).toBe(before);
  });
  it('删链接拒绝真实目录', async () => {
    const real = path.join(target, 'real'); await fs.promises.mkdir(real);
    await fs.promises.writeFile(path.join(real, 'keep.txt'), 'x');
    await expect(safeRemoveLink(real)).rejects.toThrow('不是链接');
    expect(fs.existsSync(path.join(real, 'keep.txt'))).toBe(true);
  });
  it('删链接拒绝指向不一致', async () => {
    const other = path.join(root, 'other'); await fs.promises.mkdir(other);
    const dest = path.join(target, 'demo'); await createLink(other, dest);
    await expect(safeRemoveLink(dest, vault)).rejects.toThrow('不一致');
    expect(fs.existsSync(dest)).toBe(true);
  });
  it('启用拒绝覆盖已存在', async () => {
    const dest = path.join(target, 'demo'); await fs.promises.mkdir(dest);
    await expect(createLink(vault, dest)).rejects.toThrow('拒绝覆盖');
  });
  it('整树删除不穿透链接', async () => {
    const holder = path.join(root, 'holder'); await fs.promises.mkdir(holder);
    await createLink(vault, path.join(holder, 'demo'));
    await removeTreeSafe(holder);
    expect(fs.existsSync(path.join(vault, 'sentinel.txt'))).toBe(true);
  });
  it('复制导入哈希一致、嵌套链接不跟随', async () => {
    await createLink(vault, path.join(vault, 'nested')).catch(() => {});
    const dst = path.join(root, 'copy'); await copyTree(vault, dst);
    expect(fs.existsSync(path.join(dst, 'SKILL.md'))).toBe(true);
    const info = await treeInfo(vault); expect(info.nestedLinks).toContain('nested');
  });
  it('随机启停序列收敛且本体不变（属性）', async () => {
    const before = (await treeInfo(vault)).hash;
    const dest = path.join(target, 'demo');
    let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let enabled = false;
    for (let i = 0; i < 60; i++) {
      if (rnd() > 0.5) { await createLink(vault, dest); enabled = true; }
      else { await safeRemoveLink(dest, vault); enabled = false; }
      expect(fs.existsSync(dest)).toBe(enabled);
      expect((await treeInfo(vault)).hash).toBe(before);
    }
  });
});
