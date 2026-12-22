import { app, BrowserWindow, ipcMain, shell, dialog } from 'electron';
import * as path from 'path';
import { Service } from './service';
import { migrateLegacyUserData } from './store';
import { LEGACY_PRODUCT_NAME } from '../core/product';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
let win: BrowserWindow | null = null;
let svc: Service;
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 840, minWidth: 960, minHeight: 640,
    frame: false, backgroundColor: '#F5F5F7', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => { win = null; });
  if (process.env.VITE_DEV) win.loadURL('http://localhost:5173');
  else win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
}
app.whenReady().then(() => {
  if (!gotLock) return; // 第二实例绝不建 Service/写 state
  // 改名 Kura：旧版 userData（SkillVault）有状态而新目录没有时迁移过来，不丢数据
  const userData = app.getPath('userData');
  migrateLegacyUserData(userData, [userData.replace(/[^\\/]+$/, LEGACY_PRODUCT_NAME)]);
  svc = new Service(userData);
  const handlers: Record<string, (...a: any[]) => any> = {
    snapshot: () => svc.snapshot(),
    discover: () => svc.discover(),
    takeover: (n: string) => svc.takeover(n),
    indexOnly: (n: string) => svc.indexOnly(n),
    toggle: (s: string, t: string, w: boolean) => svc.toggle(s, t, w),
    batchToggle: (items: any) => svc.batchToggle(items),
    undo: (id: string) => svc.undo(id),
    deleteSkill: (id: string) => svc.deleteSkill(id),
    detail: (id: string) => svc.detail(id),
    seedDemo: () => svc.seedDemo(),
    toggleMcp: (a: string, s: string, w: boolean) => svc.toggleMcp(a, s, w),
    saveState: (patch: any) => {
      // 只允许改 presets/settings，防渲染进程陈旧快照覆盖 skills/log
      if (patch?.presets) svc.state.presets = patch.presets;
      if (patch?.settings) {
        const seen = new Set<string>();
        patch.settings.customTargets = (patch.settings.customTargets || []).filter((t: any) => {
          const k = String(t.path || '').toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true;
        });
        svc.state.settings = { ...svc.state.settings, ...patch.settings };
      }
      svc.store.save(); return '已保存';
    },
    openPath: async (p: string) => {
      const fs = await import('fs');
      const st = await fs.promises.stat(p).catch(() => null);
      if (!st?.isDirectory()) throw new Error('只能打开文件夹');
      const err = await shell.openPath(p);
      if (err) throw new Error(err);
      return '已打开';
    },
    pickDir: async () => { const r = await dialog.showOpenDialog({ properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; },
    winMin: () => win?.minimize(),
    winMax: () => win?.isMaximized() ? win.unmaximize() : win?.maximize(),
    winClose: () => win?.close(),
  };
  for (const [name, fn] of Object.entries(handlers))
    ipcMain.handle(name, async (_e, ...args) => {
      try { return { ok: true, data: await fn(...args) }; }
      catch (e: any) { return { ok: false, error: e?.message || String(e) }; }
    });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('second-instance', () => { win?.restore(); win?.focus(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
