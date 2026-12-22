export interface ParsedSkill { name: string; description: string; fields: Record<string, string>; body: string; health: string[] }
export function parseSkillMd(text: string, dirName = ''): ParsedSkill {
  const health: string[] = []; const fields: Record<string, string> = {};
  let body = text;
  const clean = text.replace(/^\uFEFF/, '');
  const m = clean.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?([\s\S]*)$/);
  if (!m) health.push('缺少 YAML frontmatter');
  else {
    body = m[2];
    let key = '';
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (kv) { key = kv[1]; const v = kv[2].trim();
        // YAML 块标量 > / | / >- / |-：值在后续缩进行
        fields[key] = /^[>|][+-]?$/.test(v) ? '' : v.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim(); }
      else if (key && /^\s+/.test(line)) fields[key] = (fields[key] + ' ' + line.trim()).trim();
    }
  }
  const name = fields.name || dirName;
  const description = fields.description || '';
  if (!fields.name) health.push('缺少 name');
  if (!description) health.push('缺少 description，Agent 无法自动触发');
  if (dirName && fields.name && fields.name !== dirName) health.push(`name 与文件夹名不一致（${fields.name} ≠ ${dirName}）`);
  if (description.length > 1024) health.push('description 超过 1024 字符规范上限');
  if (description.length > 600) health.push('description 偏长，常驻成本高');
  return { name, description, fields, body, health };
}
/** token 估算：字符/4，标注为估算。中文密度更高，做轻微修正。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return Math.max(1, Math.ceil((text.length - cjk) / 4 + cjk / 1.6));
}
export function residentTokens(name: string, description: string): number {
  return estimateTokens(`${name}: ${description}`);
}
export const CLAUDE_LISTING_BUDGET = 2000; // 200K 窗口的 1%
