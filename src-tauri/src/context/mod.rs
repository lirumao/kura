use crate::domain::{ContextSource, SkillBudgetRule};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSkill {
    pub name: String,
    pub description: String,
    pub fields: HashMap<String, String>,
    pub body: String,
    pub health: Vec<String>,
}

pub fn parse_skill_md(text: &str, dir_name: &str) -> ParsedSkill {
    let mut health = Vec::new();
    let mut fields: HashMap<String, String> = HashMap::new();
    let clean = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut body = clean.to_string();

    if let Some((frontmatter, rest)) = split_frontmatter(clean) {
        body = rest.to_string();
        let mut current_key = String::new();
        for line in frontmatter.split('\n') {
            let line = line.strip_suffix('\r').unwrap_or(line);
            if let Some((k, v)) = parse_yaml_kv(line) {
                current_key = k.to_string();
                let trimmed = v.trim();
                let val = if matches!(trimmed, ">" | "|" | ">-" | "|-" | ">+" | "|+") {
                    String::new()
                } else {
                    strip_quotes(trimmed).trim().to_string()
                };
                fields.insert(current_key.clone(), val);
            } else if !current_key.is_empty() && line.starts_with(|c: char| c == ' ' || c == '\t') {
                let prev = fields.get(&current_key).cloned().unwrap_or_default();
                let next = if prev.is_empty() {
                    line.trim().to_string()
                } else {
                    format!("{} {}", prev, line.trim())
                };
                fields.insert(current_key.clone(), next);
            }
        }
    } else {
        health.push("缺少 YAML frontmatter".to_string());
    }

    let fm_name = fields.get("name").cloned().unwrap_or_default();
    let name = if fm_name.is_empty() {
        dir_name.to_string()
    } else {
        fm_name.clone()
    };
    let description = fields.get("description").cloned().unwrap_or_default();

    if fm_name.is_empty() {
        health.push("缺少 name".to_string());
    }
    if description.is_empty() {
        health.push("缺少 description，Agent 无法自动触发".to_string());
    }
    if !dir_name.is_empty() && !fm_name.is_empty() && fm_name != dir_name {
        health.push(format!("name 与文件夹名不一致（{} ≠ {}）", fm_name, dir_name));
    }
    let desc_chars = description.chars().count();
    if desc_chars > 1024 {
        health.push("description 超过 1024 字符规范上限".to_string());
    }
    if desc_chars > 600 {
        health.push("description 偏长，常驻成本高".to_string());
    }

    ParsedSkill {
        name,
        description,
        fields,
        body,
        health,
    }
}

fn split_frontmatter(input: &str) -> Option<(&str, &str)> {
    let mut lines = input.split_inclusive('\n');
    let first = lines.next()?;
    let first_trimmed = first.trim_end_matches(['\r', '\n']);
    if !first_trimmed.starts_with("---") || !first_trimmed[3..].chars().all(|c| c == ' ' || c == '\t') {
        return None;
    }
    let fm_start = first.len();
    let mut offset = fm_start;
    for line in lines {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.starts_with("---") && trimmed[3..].chars().all(|c| c == ' ' || c == '\t') {
            let fm_end = offset.saturating_sub(if input[..offset].ends_with("\r\n") {
                2
            } else if input[..offset].ends_with('\n') {
                1
            } else {
                0
            });
            let rest = &input[offset + line.len()..];
            return Some((&input[fm_start..fm_end], rest));
        }
        offset += line.len();
    }
    None
}

fn parse_yaml_kv(line: &str) -> Option<(&str, &str)> {
    let colon = line.find(':')?;
    let key = &line[..colon];
    if key.is_empty() {
        return None;
    }
    let mut chars = key.chars();
    let first = chars.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    let rest = &line[colon + 1..];
    if !rest.is_empty() && !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    Some((key, rest))
}

fn strip_quotes(s: &str) -> &str {
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF | 0x3040..=0x30FF | 0xAC00..=0xD7AF
    )
}

/// Token estimation: chars/4 for Latin, chars/1.6 for CJK (explicitly marked as estimated).
pub fn estimate_tokens(text: &str) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let total = text.chars().count() as f64;
    let cjk = text.chars().filter(|&c| is_cjk(c)).count() as f64;
    let est = ((total - cjk) / 4.0 + cjk / 1.6).ceil() as u64;
    est.max(1)
}

pub fn resident_tokens(name: &str, description: &str) -> u64 {
    estimate_tokens(&format!("{}: {}", name, description))
}

/// MCP cost estimation: 120-160 tokens/tool (default ~12 tools when unmeasured, explicitly labeled estimated).
/// Claude Code defers tool schemas via tool search (~16 tokens/tool + 80 overhead).
pub fn mcp_estimate(tool_count: Option<u64>, agent: &str) -> (u64, u64, bool) {
    let tools = tool_count.unwrap_or(12);
    let nominal = tools * 140;
    let resident = if agent == "Claude Code" {
        tools * 16 + 80
    } else {
        nominal
    };
    (nominal, resident, tool_count.is_none())
}

/// Verified Claude Code skill listing budget rule:
/// - Default (Claude Code v2.1.129+): 1% of context window (fallback 8,000 chars ~ 2,000 tokens).
/// - User override 1: `SLASH_COMMAND_TOOL_CHAR_BUDGET` env var (character budget -> ~chars/4 tokens).
/// - User override 2: `~/.claude/settings.json` -> `skillListingBudgetFraction` (e.g., 0.02 = 2%).
pub fn resolve_claude_skill_budget(
    claude_base: &Path,
    env: &HashMap<String, String>,
    window_tokens: u64,
) -> SkillBudgetRule {
    if let Some(raw) = env.get("SLASH_COMMAND_TOOL_CHAR_BUDGET") {
        if let Ok(chars) = raw.trim().parse::<u64>() {
            if chars > 0 {
                let tokens = (chars as f64 / 4.0).ceil() as u64;
                let fraction = if window_tokens > 0 {
                    tokens as f64 / window_tokens as f64
                } else {
                    0.01
                };
                return SkillBudgetRule {
                    fraction,
                    tokens,
                    source: format!("环境变量 SLASH_COMMAND_TOOL_CHAR_BUDGET ({} 字符)", chars),
                };
            }
        }
    }

    let settings_path = claude_base.join("settings.json");
    if let Ok(raw) = std::fs::read_to_string(&settings_path) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(frac) = v.get("skillListingBudgetFraction").and_then(|x| x.as_f64()) {
                if frac > 0.0 && frac <= 1.0 {
                    let tokens = ((window_tokens as f64) * frac).round() as u64;
                    return SkillBudgetRule {
                        fraction: frac,
                        tokens,
                        source: format!(
                            "~/.claude/settings.json skillListingBudgetFraction ({:.1}%)",
                            frac * 100.0
                        ),
                    };
                }
            }
        }
    }

    let fraction = 0.01;
    let tokens = ((window_tokens as f64) * fraction).round() as u64;
    SkillBudgetRule {
        fraction,
        tokens,
        source: "Claude Code v2.1.129+ 默认规则（上下文窗口 1%）".to_string(),
    }
}

pub fn summarize_resident(sources: &[ContextSource], agent: &str) -> u64 {
    sources
        .iter()
        .filter(|s| s.agent == agent && s.enabled)
        .map(|s| s.resident_tokens)
        .sum()
}
