import { contextBridge, ipcRenderer } from 'electron';
const api: Record<string, (...a: any[]) => Promise<any>> = {};
for (const name of ['snapshot','discover','takeover','indexOnly','toggle','batchToggle','undo','deleteSkill','detail','seedDemo','toggleMcp','saveState','openPath','pickDir','winMin','winMax','winClose'])
  api[name] = async (...args: any[]) => {
    const r = await ipcRenderer.invoke(name, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  };
contextBridge.exposeInMainWorld('api', api);
