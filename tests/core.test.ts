import { describe, it, expect } from 'vitest';
import { parseSkillMd, estimateTokens, residentTokens } from '../src/core/skill';
import { planToggle, observe, validateSkillName, presetDiff, detectConflicts, samePath } from '../src/core/engine';
import { summarize, mcpEstimate } from '../src/core/context';
import type { SkillRecord, Target } from '../src/core/types';
const skill = { id:'1', name:'demo', description:'d', vaultPath:'/vault/demo', hash:'abc' } as SkillRecord;
const target = { id:'shared-agents', label:'共享', path:'/home/.agents/skills', agents:['Codex'], kind:'shared' } as Target;
describe('frontmatter', () => {
  it('解析 name/description', () => { const p = parseSkillMd('---\nname: demo\ndescription: 做演示用\n---\n# Hi', 'demo');
    expect(p.name).toBe('demo'); expect(p.description).toContain('演示'); expect(p.health).toEqual([]); });
  it('name 与文件夹不一致报警', () => { expect(parseSkillMd('---\nname: x\ndescription: y\n---\n', 'demo').health.length).toBeGreaterThan(0); });
  it('缺 description 报警', () => { expect(parseSkillMd('---\nname: demo\n---\n', 'demo').health.join()).toContain('description'); });
});
describe('token 估算', () => {
  it('英文字符/4', () => expect(estimateTokens('a'.repeat(400))).toBe(100));
  it('中文密度更高', () => expect(estimateTokens('汉'.repeat(160))).toBe(100));
  it('常驻含 name', () => expect(residentTokens('demo', 'x'.repeat(400))).toBeGreaterThan(100));
});
describe('状态机/计划', () => {
  it('ABSENT 启用→ensure-link', () => expect(planToggle(skill, target, undefined, true).action).toBe('ensure-link'));
  it('已启用再启用幂等 noop', () => expect(planToggle(skill, target, { targetId:target.id, name:'demo', path:'/x/demo', kind:'link', linkTarget:'/vault/demo' }, true).action).toBe('noop'));
  it('已停用再停用幂等 noop', () => expect(planToggle(skill, target, undefined, false).action).toBe('noop'));
  it('外部真实目录停用被拦截', () => expect(planToggle(skill, target, { targetId:target.id, name:'demo', path:'/x/demo', kind:'real' }, false).action).toBe('conflict'));
  it('链接指向别处启用被拦截', () => expect(planToggle(skill, target, { targetId:target.id, name:'demo', path:'/x/demo', kind:'link', linkTarget:'/elsewhere' }, true).action).toBe('conflict'));
  it('失效链接观察', () => expect(observe({ targetId:target.id, name:'demo', path:'/x', kind:'broken-link' }, skill)).toBe('BROKEN_LINK'));
  it('路径规范化剥前缀折叠大小写', () => { expect(samePath('\\\\?\\C:\\Vault\\Demo\\', 'c:/vault/demo')).toBe(true); });
});
describe('文件名校验', () => {
  it('保留名拒绝', () => expect(validateSkillName('CON')).toBeTruthy());
  it('尾随点拒绝', () => expect(validateSkillName('demo.')).toBeTruthy());
  it('正常通过', () => expect(validateSkillName('pdf-tools')).toBeNull());
});
describe('预设差异', () => {
  it('switch 停用套装外、常开除外', () => {
    const d = presetDiff(['a','b'], new Set(['b','c','keep']), 'switch', ['keep']);
    expect(d.enable).toEqual(['a']); expect(d.disable).toEqual(['c']); });
  it('add 不停用', () => expect(presetDiff(['a'], new Set(['c']), 'add', []).disable).toEqual([]));
});
describe('冲突检测', () => {
  it('同名多真实目录', () => {
    const c = detectConflicts([
      { targetId:'a', name:'demo', path:'/a/demo', kind:'real' },
      { targetId:'b', name:'demo', path:'/b/demo', kind:'real' }], []);
    expect(c[0].kind).toBe('duplicate-real'); });
});
describe('上下文模型', () => {
  it('汇总与类别', () => {
    const s = summarize([
      { id:'1', kind:'skill', agent:'Codex', label:'a', nominalTokens:140, residentTokens:140, enabled:true, toggleable:true },
      { id:'2', kind:'mcp', agent:'Codex', label:'gh', nominalTokens:3500, residentTokens:3500, enabled:true, toggleable:true },
      { id:'3', kind:'skill', agent:'Codex', label:'off', nominalTokens:140, residentTokens:140, enabled:false, toggleable:true },
    ], 200000);
    expect(s.resident).toBe(3640); expect(s.categories[0].kind).toBe('mcp'); });
  it('Claude MCP 延迟加载常驻低', () => {
    const c = mcpEstimate(26, 'Claude Code'); const o = mcpEstimate(26, 'Codex');
    expect(c.nominal).toBe(o.nominal); expect(c.resident).toBeLessThan(o.resident / 4); });
});
