import type { ContextSource } from './types';
export interface CategoryTotal { kind: string; label: string; resident: number; nominal: number; pct: number }
export const KIND_LABEL: Record<string, string> = { baseline: '系统基线', skill: 'Skills', mcp: 'MCP 工具', memory: '记忆文件', subagent: 'Subagents', plugin: '插件', hook: 'Hooks' };
export function summarize(sources: ContextSource[], windowTokens: number) {
  const enabled = sources.filter(s => s.enabled);
  const resident = enabled.reduce((a, s) => a + s.residentTokens, 0);
  const nominal = enabled.reduce((a, s) => a + s.nominalTokens, 0);
  const cats = new Map<string, CategoryTotal>();
  for (const s of enabled) {
    const c = cats.get(s.kind) || { kind: s.kind, label: KIND_LABEL[s.kind] || s.kind, resident: 0, nominal: 0, pct: 0 };
    c.resident += s.residentTokens; c.nominal += s.nominalTokens; cats.set(s.kind, c);
  }
  const categories = [...cats.values()].sort((a, b) => b.resident - a.resident)
    .map(c => ({ ...c, pct: windowTokens ? c.resident / windowTokens * 100 : 0 }));
  return { resident, nominal, free: Math.max(0, windowTokens - resident), pct: windowTokens ? resident / windowTokens * 100 : 0, categories,
    top: [...enabled].sort((a, b) => b.residentTokens - a.residentTokens).slice(0, 8) };
}
/** MCP 成本估算：单工具 120-160 tokens；Claude tool search 延迟后约 16/工具 */
export function mcpEstimate(toolCount: number | undefined, agent: string) {
  const tools = toolCount ?? 12; // 未知时按中型 server 估，标注估算
  const nominal = Math.round(tools * 140);
  const resident = agent === 'Claude Code' ? Math.round(tools * 16) + 80 : nominal;
  return { nominal, resident, estimated: toolCount === undefined };
}
