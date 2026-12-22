import type { Target } from './types';
/**
 * 各 Agent 扫描目录注册表（用户级，2026-12 官方文档核对）。
 * home/env 由主进程注入。readonly 目标只识别残留、不在此部署。
 */
export function knownTargets(home: string, env: Record<string, string | undefined>, join: (...p: string[]) => string): Target[] {
  const claudeBase = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const codexBase = env.CODEX_HOME || join(home, '.codex');
  const devinSkills = env.APPDATA ? join(env.APPDATA, 'devin', 'skills') : join(home, '.config', 'devin', 'skills');
  return [
    { id: 'shared-agents', label: '共享目录 .agents', path: join(home, '.agents', 'skills'), kind: 'shared',
      agents: ['Codex', 'Cursor', 'Gemini', 'Copilot', 'OpenCode', 'Windsurf', 'Cline', 'Roo', 'Kiro'],
      note: '多家共用，一个开关影响全部；Claude 与 Trae 不读全局共享目录' },
    { id: 'claude', label: 'Claude Code', path: join(claudeBase, 'skills'), agents: ['Claude Code', 'Cursor', 'Copilot', 'OpenCode'], kind: 'agent',
      note: 'Claude 不认共享目录，需单独部署；桌面端 skill 列表不可靠，以 CLI 为准；变更热更新' },
    { id: 'codex', label: 'Codex 旧目录', path: join(codexBase, 'skills'), agents: ['Cursor'], kind: 'agent', readonly: true,
      note: 'legacy 目录，Codex 现行主目录是共享 .agents；Cursor 兼容读取，仅识别残留' },
    { id: 'cursor', label: 'Cursor 专有', path: join(home, '.cursor', 'skills'), agents: ['Cursor'], kind: 'agent',
      note: 'Cursor 兼容读多目录，同名会重复加载' },
    { id: 'gemini', label: 'Gemini 专有', path: join(home, '.gemini', 'skills'), agents: ['Gemini', 'Antigravity'], kind: 'agent',
      note: 'Gemini 同层优先 .agents 别名；Antigravity CLI 也读此目录' },
    { id: 'copilot', label: 'Copilot 专有', path: join(home, '.copilot', 'skills'), agents: ['Copilot'], kind: 'agent' },
    { id: 'opencode', label: 'OpenCode 专有', path: join(home, '.config', 'opencode', 'skills'), agents: ['OpenCode'], kind: 'agent' },
    { id: 'devin', label: 'Devin / Windsurf', path: devinSkills, agents: ['Windsurf'], kind: 'agent',
      note: 'Windsurf 已改名 Devin Desktop' },
    { id: 'windsurf-legacy', label: 'Windsurf 旧目录', path: join(home, '.codeium', 'windsurf', 'skills'), agents: ['Windsurf'], kind: 'agent', readonly: true,
      note: 'legacy 目录仍被导入，仅识别残留' },
    { id: 'roo', label: 'Roo Code', path: join(home, '.roo', 'skills'), agents: ['Roo'], kind: 'agent',
      note: 'Roo 覆盖型优先级：.roo 胜 .agents，mode 专属胜通用' },
    { id: 'cline', label: 'Cline', path: join(home, '.cline', 'skills'), agents: ['Cline'], kind: 'agent',
      note: 'Cline 同名全局胜项目（与多数工具相反）' },
    { id: 'kiro', label: 'Kiro', path: join(home, '.kiro', 'skills'), agents: ['Kiro', 'Windsurf'], kind: 'agent', linkPolicy: 'copy',
      note: 'Kiro 不跟随链接，用可追踪拷贝部署' },
    { id: 'trae', label: 'Trae', path: join(home, '.trae', 'skills'), agents: ['Trae'], kind: 'agent',
      note: 'Trae 不读全局共享目录（.agents 仅项目级且需手动开启）' },
    { id: 'trae-cn', label: 'Trae CN', path: join(home, '.trae-cn', 'skills'), agents: ['Trae'], kind: 'agent',
      note: 'Trae CN 与国际版目录分离，双装需各部署一份' },
    { id: 'antigravity', label: 'Antigravity', path: join(home, '.gemini', 'config', 'skills'), agents: ['Antigravity'], kind: 'agent', linkPolicy: 'copy',
      note: 'Antigravity 不加载 junction skill（WalkDir 跳过），用可追踪拷贝部署' },
    { id: 'antigravity-legacy', label: 'Antigravity 旧目录', path: join(home, '.gemini', 'antigravity', 'skills'), agents: ['Antigravity'], kind: 'agent', readonly: true,
      note: 'legacy 目录，仅识别残留，不在此部署' },
    { id: 'antigravity-cli', label: 'Antigravity CLI', path: join(home, '.gemini', 'antigravity-cli', 'skills'), agents: ['Antigravity'], kind: 'agent', readonly: true,
      note: 'CLI 目录，仅识别' },
  ];
}
export const AGENTS = ['Claude Code', 'Codex', 'Cursor', 'Gemini', 'Antigravity', 'Copilot', 'OpenCode', 'Windsurf', 'Cline', 'Roo', 'Kiro', 'Trae'];
/** 每个 Agent 实际扫描哪些 target（总账与假停用检测；顺序≈优先级高→低） */
export const AGENT_SCANS: Record<string, string[]> = {
  'Claude Code': ['claude'],
  'Codex': ['shared-agents', 'codex'],
  'Cursor': ['cursor', 'shared-agents', 'claude', 'codex'],
  'Gemini': ['shared-agents', 'gemini'],
  'Antigravity': ['antigravity', 'antigravity-legacy', 'antigravity-cli', 'gemini'],
  'Copilot': ['copilot', 'shared-agents', 'claude'],
  'OpenCode': ['opencode', 'shared-agents', 'claude'],
  'Windsurf': ['devin', 'shared-agents', 'windsurf-legacy', 'kiro'],
  'Cline': ['cline', 'shared-agents'],
  'Roo': ['roo', 'shared-agents'],
  'Kiro': ['kiro', 'shared-agents'],
  'Trae': ['trae', 'trae-cn'],
};
/** 生效时机（官方文档口径，UI 如实标注） */
export const AGENT_TIMING: Record<string, string> = {
  'Claude Code': 'skill 热更新；MCP 新会话',
  'Codex': '自动检测，兜底重启',
  'Cursor': '重启后生效',
  'Gemini': '/skills reload 或新会话',
  'Antigravity': '新会话',
  'Copilot': '/skills reload 或新会话',
  'OpenCode': 'reload 或新会话',
  'Windsurf': '新会话',
  'Cline': '自动检测；MCP 需重载窗口',
  'Roo': 'skill 热更新（watcher）',
  'Kiro': 'MCP 保存即重连',
  'Trae': '新对话',
};
