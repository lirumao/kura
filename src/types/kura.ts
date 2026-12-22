export type LinkKind = 'junction' | 'symlink' | 'copy';

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  vaultPath: string;
  tags: string[];
  source: string;
  importedAt: string;
  updatedAt: string;
  managed: boolean;
  favorite: boolean;
  notes: string;
  bodyTokens: number;
  residentTokens: number;
  fileCount: number;
  sizeBytes: number;
  health: string[];
  hash: string;
  hasScripts: boolean;
}

export interface Target {
  id: string;
  label: string;
  path: string;
  agents: string[];
  kind: 'shared' | 'agent' | 'custom' | string;
  readonly?: boolean;
  note?: string;
  linkPolicy?: 'link' | 'copy' | string;
}

export type EntryKind = 'real' | 'link' | 'broken-link' | 'copy' | 'file';

export interface DiskEntry {
  targetId: string;
  name: string;
  path: string;
  kind: EntryKind;
  linkTarget?: string;
  description?: string;
  residentTokens?: number;
  updatedAt?: string;
}

export type DeployState = 'enabled' | 'disabled' | 'conflict' | 'broken' | 'external';

export interface Deployment {
  skillId: string;
  targetId: string;
  state: DeployState;
  detail?: string;
  linkKind?: LinkKind;
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  skillIds: string[];
  targetIds: string[];
  agent?: string;
  mcpStates: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
}

export type InverseOp =
  | { type: 'remove-link'; path: string; target?: string }
  | { type: 'create-link'; path: string; target: string }
  | { type: 'restore-dir'; from: string; to: string; target?: string }
  | { type: 'create-copy'; path: string; target: string; hash?: string }
  | { type: 'remove-copy'; path: string; hash?: string }
  | { type: 'toggle-mcp'; agent: string; server: string; want: boolean };

export interface LogEntry {
  id: string;
  at: string;
  op: string;
  summary: string;
  status: 'intent' | 'done' | 'failed' | 'undone' | string;
  inverse?: InverseOp[];
  error?: string;
}

export type ThemeMode = 'light' | 'dark' | 'system';

export interface Settings {
  vaultPath: string;
  customTargets: Target[];
  theme: ThemeMode;
  windowPreset: number;
  alwaysOn: string[];
  lastAgent: string;
  onboardingDone: boolean;
}

export interface AppState {
  schemaVersion: number;
  skills: SkillRecord[];
  presets: Preset[];
  settings: Settings;
  log: LogEntry[];
  trackedCopies: Record<string, string>;
}

export type ContextKind = 'baseline' | 'skill' | 'mcp' | 'memory' | 'subagent' | 'plugin' | 'hook' | string;

export interface ContextSource {
  id: string;
  kind: ContextKind;
  agent: string;
  label: string;
  nominalTokens: number;
  residentTokens: number;
  enabled: boolean;
  toggleable: boolean;
  estimated: boolean;
  note?: string;
  path?: string;
  serverName?: string;
  targetId?: string;
  skillId?: string;
  entryKind?: EntryKind;
}

export interface SkillBudgetRule {
  fraction: number;
  tokens: number;
  source: string;
}

export interface AgentInfo {
  name: string;
  detected: boolean;
  primaryTargetId: string;
  scanTargetIds: string[];
  usesSharedDir: boolean;
  timing: string;
  skillListingBudget?: SkillBudgetRule;
}

export interface Conflict {
  name: string;
  kind: string;
  detail: string;
  paths: string[];
}

export interface DiscoveredGroup {
  name: string;
  description: string;
  tokens: number;
  locations: DiskEntry[];
  known: boolean;
  hasContentConflict: boolean;
}

export interface ConflictLocationDiff {
  targetId: string;
  targetLabel: string;
  path: string;
  kind: EntryKind;
  hash: string;
  fileCount: number;
  sizeBytes: number;
  updatedAt: string;
  matchesVault: boolean;
  skillMdPreview: string;
}

export interface SkillDetail {
  skill: SkillRecord;
  markdown: string;
  files: string[];
  conflictDiffs: ConflictLocationDiff[];
}

export interface BatchToggleItem {
  skillId: string;
  targetId: string;
  want: boolean;
}

export interface BatchItemResult {
  ok: boolean;
  label: string;
  msg: string;
  logId?: string;
}

export interface ProfileChangeItem {
  kind: 'skill' | 'mcp' | string;
  action: 'enable' | 'disable' | 'blocked' | string;
  name: string;
  targetLabel: string;
  tokenDelta: number;
  reason?: string;
}

export interface ProfileDiffPreview {
  profileId: string;
  profileName: string;
  mode: 'add' | 'switch' | string;
  enable: ProfileChangeItem[];
  disable: ProfileChangeItem[];
  blocked: ProfileChangeItem[];
  protectedAlwaysOn: string[];
  tokenDelta: number;
  affectedAgents: string[];
  reloadRequiredAgents: string[];
}

export interface Snapshot {
  state: AppState;
  targets: Target[];
  agents: AgentInfo[];
  entries: DiskEntry[];
  deployments: Deployment[];
  warnings: string[];
  conflicts: Conflict[];
  context: ContextSource[];
  recoveredFromBackup: boolean;
  migratedFrom?: string;
  corruptWarning?: string;
}

export interface SkillMetaPatch {
  skillId: string;
  tags?: string[];
  favorite?: boolean;
  notes?: string;
}

export interface StatePatch {
  presets?: Preset[];
  settings?: Settings;
}

export interface ActionResult {
  msg: string;
  logId?: string;
}

export type NavSpace = 'workspace' | 'vault' | 'profiles' | 'history' | 'settings';
