export type LinkKind = 'junction' | 'symlink' | 'copy';
export interface SkillRecord {
  id: string; name: string; description: string; vaultPath: string;
  tags: string[]; source: string; importedAt: string; managed: boolean;
  bodyTokens: number; residentTokens: number; fileCount: number; sizeBytes: number;
  health: string[]; hash: string; hasScripts: boolean;
}
export interface Target {
  id: string; label: string; path: string; agents: string[];
  kind: 'shared' | 'agent' | 'custom'; readonly?: boolean; note?: string;
  /** 该 Agent 不跟随链接时用可追踪拷贝部署（如 Kiro） */ linkPolicy?: 'link' | 'copy';
}
export type EntryKind = 'real' | 'link' | 'broken-link' | 'copy' | 'file';
export interface DiskEntry {
  targetId: string; name: string; path: string; kind: EntryKind;
  linkTarget?: string; description?: string; residentTokens?: number;
}
export type DeployState = 'enabled' | 'disabled' | 'conflict' | 'broken' | 'external';
export interface Deployment { skillId: string; targetId: string; state: DeployState; detail?: string; linkKind?: LinkKind }
export interface Preset { id: string; name: string; skillIds: string[]; targetIds: string[] }
export interface LogEntry {
  id: string; at: string; op: string; summary: string;
  status: 'intent' | 'done' | 'failed' | 'undone';
  inverse?: InverseOp[]; error?: string;
}
export type InverseOp =
  | { type: 'remove-link'; path: string; target?: string }
  | { type: 'create-link'; path: string; target: string }
  | { type: 'restore-dir'; from: string; to: string; target?: string }
  | { type: 'create-copy'; path: string; target: string; hash?: string }
  | { type: 'remove-copy'; path: string; hash?: string };
export interface Settings { vaultPath: string; customTargets: Target[]; theme: 'light' | 'dark'; windowPreset: 200000 | 1000000; alwaysOn: string[] }
export interface AppState { skills: SkillRecord[]; presets: Preset[]; settings: Settings; log: LogEntry[];
  /** 可追踪拷贝部署记录：normalized path -> 部署时内容 hash。必须持久化，重启后仍可停用。 */
  trackedCopies?: Record<string, string> }
export type ContextKind = 'baseline' | 'skill' | 'mcp' | 'memory' | 'subagent' | 'plugin' | 'hook';
export interface ContextSource {
  id: string; kind: ContextKind; agent: string; label: string;
  nominalTokens: number; residentTokens: number; enabled: boolean;
  toggleable: boolean; note?: string; path?: string; serverName?: string;
}
