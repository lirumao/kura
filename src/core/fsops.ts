import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { samePath } from './engine';

export const isWin = process.platform === 'win32';
export async function retry<T>(fn: () => Promise<T>, tries = 5, delay = 200): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e: any) {
      last = e;
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e?.code) || i === tries - 1) throw e;
      await new Promise(r => setTimeout(r, delay * (i + 1)));
    }
  }
  throw last;
}
export async function lstatSafe(p: string) { try { return await fs.promises.lstat(p); } catch { return null; } }
export async function isLink(p: string): Promise<boolean> {
  const st = await lstatSafe(p); return !!st && st.isSymbolicLink();
}
/** 安全删链接唯一入口：确认是链接→readlink 与期望比对→rmdir 非递归删本体→复验 */
export async function safeRemoveLink(linkPath: string, expectedTarget?: string): Promise<void> {
  const st = await lstatSafe(linkPath);
  if (!st) return; // 幂等
  if (!st.isSymbolicLink()) throw new Error(`拒绝删除：${linkPath} 不是链接（真实目录受保护）`);
  if (expectedTarget) {
    const actual = await fs.promises.readlink(linkPath).catch(() => '');
    const resolved = path.isAbsolute(actual) ? actual : path.resolve(path.dirname(linkPath), actual);
    if (!samePath(resolved, expectedTarget)) throw new Error(`拒绝删除：链接指向 ${resolved}，与期望仓库路径不一致`);
  }
  const targetExistedBefore = expectedTarget ? !!(await lstatSafe(expectedTarget)) : false;
  await retry(async () => {
    try { await fs.promises.rmdir(linkPath); }
    catch (e: any) { if (e.code === 'ENOTDIR' || e.code === 'EINVAL') await fs.promises.unlink(linkPath); else throw e; }
  });
  if (await lstatSafe(linkPath)) throw new Error('删除链接后复验失败：路径仍存在');
  // 本体删前就在、删后没了才是穿透事故；坏链本体本就缺失时清理链接是正常修复
  if (expectedTarget && targetExistedBefore && !(await lstatSafe(expectedTarget))) throw new Error('严重：链接目标本体丢失');
}
export async function createLink(target: string, linkPath: string): Promise<'junction' | 'symlink'> {
  const absTarget = path.resolve(target); const absLink = path.resolve(linkPath);
  if (isWin && absTarget.startsWith('\\\\')) throw new Error('junction 不能指向 UNC/网络路径');
  if (absLink.length > 240 || absTarget.length > 240) throw new Error('路径过长（>240），请缩短仓库或目标路径');
  if (path.basename(absLink).length > 255) throw new Error('名称过长（单段 >255）');
  const st = await lstatSafe(absTarget);
  if (!st || !st.isDirectory()) throw new Error(`链接目标不存在或不是目录：${absTarget}`);
  const existing = await lstatSafe(absLink);
  if (existing) {
    if (existing.isSymbolicLink()) {
      const actual = await fs.promises.readlink(absLink).catch(() => '');
      const resolved = path.isAbsolute(actual) ? actual : path.resolve(path.dirname(absLink), actual);
      if (samePath(resolved, absTarget)) return isWin ? 'junction' : 'symlink'; // 幂等
    }
    throw new Error(`目标位置已存在，拒绝覆盖：${absLink}`);
  }
  await fs.promises.mkdir(path.dirname(absLink), { recursive: true });
  await fs.promises.symlink(absTarget, absLink, isWin ? 'junction' : 'dir');
  return isWin ? 'junction' : 'symlink';
}
/** 整树删除：自写遍历，链接只删本体不下钻（禁用 fs.rm recursive 对含链接的树） */
export async function removeTreeSafe(root: string, visited = new Set<string>()): Promise<void> {
  const st = await lstatSafe(root); if (!st) return;
  const real = await fs.promises.realpath(root).catch(() => root);
  if (st.isSymbolicLink()) { await safeRemoveLink(root); return; }
  if (!st.isDirectory()) { await fs.promises.chmod(root, 0o666).catch(() => {}); await retry(() => fs.promises.unlink(root)); return; }
  if (visited.has(real)) return; visited.add(real);
  for (const name of await fs.promises.readdir(root)) await removeTreeSafe(path.join(root, name), visited);
  await fs.promises.chmod(root, 0o777).catch(() => {}); // 清只读，否则 Windows 删不掉
  await retry(() => fs.promises.rmdir(root));
}
export interface TreeInfo { hash: string; fileCount: number; sizeBytes: number; files: string[]; nestedLinks: string[]; hasScripts: boolean }
export async function treeInfo(root: string): Promise<TreeInfo> {
  const files: string[] = []; const nestedLinks: string[] = []; let size = 0;
  const hash = crypto.createHash('sha256');
  async function walk(dir: string, rel: string) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name); const r = rel ? `${rel}/${e.name}` : e.name;
      const st = await lstatSafe(full); if (!st) continue;
      if (st.isSymbolicLink()) { nestedLinks.push(r);
        hash.update('L\0' + r + '\0' + (await fs.promises.readlink(full).catch(() => '')) + '\0'); continue; } // 不跟随，但目标进哈希
      if (st.isDirectory()) { hash.update('D\0' + r + '\0');
        if (e.name !== '.git') await walk(full, r); else files.push(r + '/'); continue; }
      files.push(r); size += st.size;
      hash.update('F\0' + r + '\0' + st.size + '\0');
      hash.update(await fs.promises.readFile(full).catch(() => Buffer.alloc(0))); hash.update('\0');
    }
  }
  await walk(root, '');
  return { hash: hash.digest('hex'), fileCount: files.length, sizeBytes: size, files, nestedLinks, hasScripts: files.some(f => f.startsWith('scripts/')) };
}
export async function copyTree(src: string, dst: string): Promise<void> {
  await fs.promises.mkdir(dst, { recursive: true });
  for (const e of await fs.promises.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    const st = await lstatSafe(s); if (!st) continue;
    if (st.isSymbolicLink()) { // 嵌套链接原样重建，不跟随复制目标内容
      const raw = await fs.promises.readlink(s).catch(() => '');
      if (raw) await fs.promises.symlink(raw, d, isWin ? 'junction' : 'dir').catch(() => {});
      continue;
    }
    if (st.isDirectory()) await copyTree(s, d);
    else { await fs.promises.copyFile(s, d);
      await fs.promises.chmod(d, st.mode & 0o111 ? 0o755 : 0o644).catch(() => {}); } // 保留可执行位，清只读
  }
}
export function isInside(child: string, parent: string): boolean {
  const c = path.resolve(child).toLowerCase(); const p = path.resolve(parent).toLowerCase();
  return c === p || c.startsWith(p + path.sep.toLowerCase());
}
