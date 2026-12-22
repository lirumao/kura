import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type {
  ActionResult,
  BatchItemResult,
  BatchToggleItem,
  DiscoveredGroup,
  ProfileDiffPreview,
  SkillDetail,
  SkillMetaPatch,
  SkillRecord,
  Snapshot,
  StatePatch,
} from '../types/kura';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface KuraApi {
  snapshot(): Promise<Snapshot>;
  discover(): Promise<DiscoveredGroup[]>;
  takeover(name: string): Promise<string>;
  indexOnly(name: string): Promise<string>;
  toggleSkill(skillId: string, targetId: string, want: boolean): Promise<ActionResult>;
  batchToggle(items: BatchToggleItem[]): Promise<BatchItemResult[]>;
  toggleMcp(agent: string, server: string, want: boolean): Promise<ActionResult>;
  undoOperation(logId: string): Promise<string>;
  deleteSkill(skillId: string): Promise<string>;
  skillDetail(skillId: string): Promise<SkillDetail>;
  updateSkillMeta(patch: SkillMetaPatch): Promise<SkillRecord>;
  saveState(patch: StatePatch): Promise<string>;
  previewProfile(profileId: string, mode: 'add' | 'switch'): Promise<ProfileDiffPreview>;
  applyProfile(profileId: string, mode: 'add' | 'switch'): Promise<BatchItemResult[]>;
  seedDemo(): Promise<string>;
  openFolder(path: string): Promise<string>;
  pickFolder(): Promise<string | null>;
  onFsChanged(cb: (paths: string[]) => void): Promise<UnlistenFn>;
  onTrayProfileApplied(cb: () => void): Promise<UnlistenFn>;
}

const tauriApi: KuraApi = {
  snapshot: () => invoke<Snapshot>('snapshot'),
  discover: () => invoke<DiscoveredGroup[]>('discover'),
  takeover: (name) => invoke<string>('takeover', { name }),
  indexOnly: (name) => invoke<string>('index_only', { name }),
  toggleSkill: (skillId, targetId, want) =>
    invoke<ActionResult>('toggle_skill', { skillId, targetId, want }),
  batchToggle: (items) => invoke<BatchItemResult[]>('batch_toggle', { items }),
  toggleMcp: (agent, server, want) =>
    invoke<ActionResult>('toggle_mcp', { agent, server, want }),
  undoOperation: (logId) => invoke<string>('undo_operation', { logId }),
  deleteSkill: (skillId) => invoke<string>('delete_skill', { skillId }),
  skillDetail: (skillId) => invoke<SkillDetail>('skill_detail', { skillId }),
  updateSkillMeta: (patch) => invoke<SkillRecord>('update_skill_meta', { patch }),
  saveState: (patch) => invoke<string>('save_state', { patch }),
  previewProfile: (profileId, mode) =>
    invoke<ProfileDiffPreview>('preview_profile', { profileId, mode }),
  applyProfile: (profileId, mode) =>
    invoke<BatchItemResult[]>('apply_profile', { profileId, mode }),
  seedDemo: () => invoke<string>('seed_demo'),
  openFolder: (path) => invoke<string>('open_folder', { path }),
  pickFolder: async () => {
    const selected = await openDialog({ directory: true, multiple: false });
    return typeof selected === 'string' ? selected : null;
  },
  onFsChanged: (cb) => listen<string[]>('kura://fs-changed', (e) => cb(e.payload)),
  onTrayProfileApplied: (cb) => listen('kura://tray-profile-applied', () => cb()),
};

export function getKuraApi(): KuraApi {
  if (isTauriRuntime()) {
    return tauriApi;
  }
  // If a test harness or browser preview injects a custom bridge on window.__KURA_BRIDGE__, use it.
  const w = window as unknown as { __KURA_BRIDGE__?: KuraApi };
  if (w.__KURA_BRIDGE__) {
    return w.__KURA_BRIDGE__;
  }
  return tauriApi;
}
