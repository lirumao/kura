use crate::context::{estimate_tokens, parse_skill_md, resident_tokens, resolve_claude_skill_budget};
use crate::domain::{AgentInfo, ContextSource, Target};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const AGENTS: &[&str] = &[
    "Claude Code",
    "Codex",
    "Cursor",
    "Gemini",
    "Antigravity",
    "Copilot",
    "OpenCode",
    "Windsurf",
    "Cline",
    "Roo",
    "Kiro",
    "Trae",
];

pub fn agent_scans(agent: &str) -> &'static [&'static str] {
    match agent {
        "Claude Code" => &["claude"],
        "Codex" => &["shared-agents", "codex"],
        "Cursor" => &["cursor", "shared-agents", "claude", "codex"],
        "Gemini" => &["shared-agents", "gemini"],
        "Antigravity" => &["antigravity", "antigravity-legacy", "antigravity-cli", "gemini"],
        "Copilot" => &["copilot", "shared-agents", "claude"],
        "OpenCode" => &["opencode", "shared-agents", "claude"],
        "Windsurf" => &["devin", "shared-agents", "windsurf-legacy", "kiro"],
        "Cline" => &["cline", "shared-agents"],
        "Roo" => &["roo", "shared-agents"],
        "Kiro" => &["kiro", "shared-agents"],
        "Trae" => &["trae", "trae-cn"],
        _ => &[],
    }
}

pub fn agent_primary_target(agent: &str) -> &'static str {
    match agent {
        "Claude Code" => "claude",
        "Codex" => "shared-agents",
        "Cursor" => "cursor",
        "Gemini" => "gemini",
        "Antigravity" => "antigravity",
        "Copilot" => "copilot",
        "OpenCode" => "opencode",
        "Windsurf" => "devin",
        "Cline" => "cline",
        "Roo" => "roo",
        "Kiro" => "kiro",
        "Trae" => "trae",
        _ => "shared-agents",
    }
}

pub fn agent_timing(agent: &str) -> &'static str {
    match agent {
        "Claude Code" => "skill 热更新；MCP 新会话",
        "Codex" => "自动检测，兜底重启",
        "Cursor" => "重启后生效",
        "Gemini" => "/skills reload 或新会话",
        "Antigravity" => "新会话",
        "Copilot" => "/skills reload 或新会话",
        "OpenCode" => "reload 或新会话",
        "Windsurf" => "新会话",
        "Cline" => "自动检测；MCP 需重载窗口",
        "Roo" => "skill 热更新（watcher）",
        "Kiro" => "MCP 保存即重连",
        "Trae" => "新对话",
        _ => "新会话",
    }
}

pub fn claude_base(home: &Path, env: &HashMap<String, String>) -> PathBuf {
    env.get("CLAUDE_CONFIG_DIR")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".claude"))
}

pub fn codex_base(home: &Path, env: &HashMap<String, String>) -> PathBuf {
    env.get("CODEX_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"))
}

pub fn roaming_appdata(home: &Path, env: &HashMap<String, String>) -> PathBuf {
    env.get("APPDATA")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join("AppData").join("Roaming"))
}

pub fn known_targets(home: &Path, env: &HashMap<String, String>) -> Vec<Target> {
    let claude = claude_base(home, env);
    let codex = codex_base(home, env);
    let devin_skills = env
        .get("APPDATA")
        .filter(|s| !s.is_empty())
        .map(|a| PathBuf::from(a).join("devin").join("skills"))
        .unwrap_or_else(|| home.join(".config").join("devin").join("skills"));

    let s = |p: PathBuf| p.to_string_lossy().to_string();
    let v = |arr: &[&str]| arr.iter().map(|x| x.to_string()).collect();

    vec![
        Target {
            id: "shared-agents".into(),
            label: "共享目录 .agents".into(),
            path: s(home.join(".agents").join("skills")),
            agents: v(&["Codex", "Cursor", "Gemini", "Copilot", "OpenCode", "Windsurf", "Cline", "Roo", "Kiro"]),
            kind: "shared".into(),
            readonly: false,
            note: Some("多家共用，一个开关影响全部；Claude 与 Trae 不读全局共享目录".into()),
            link_policy: None,
        },
        Target {
            id: "claude".into(),
            label: "Claude Code".into(),
            path: s(claude.join("skills")),
            agents: v(&["Claude Code", "Cursor", "Copilot", "OpenCode"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Claude 不认共享目录，需单独部署；以 CLI 为准；变更热更新".into()),
            link_policy: None,
        },
        Target {
            id: "codex".into(),
            label: "Codex 旧目录".into(),
            path: s(codex.join("skills")),
            agents: v(&["Cursor"]),
            kind: "agent".into(),
            readonly: true,
            note: Some("legacy 目录，Codex 现行主目录是共享 .agents；Cursor 兼容读取，仅识别残留".into()),
            link_policy: None,
        },
        Target {
            id: "cursor".into(),
            label: "Cursor 专有".into(),
            path: s(home.join(".cursor").join("skills")),
            agents: v(&["Cursor"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Cursor 兼容读多目录，同名会重复加载".into()),
            link_policy: None,
        },
        Target {
            id: "gemini".into(),
            label: "Gemini 专有".into(),
            path: s(home.join(".gemini").join("skills")),
            agents: v(&["Gemini", "Antigravity"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Gemini 同层优先 .agents 别名；Antigravity CLI 也读此目录".into()),
            link_policy: None,
        },
        Target {
            id: "copilot".into(),
            label: "Copilot 专有".into(),
            path: s(home.join(".copilot").join("skills")),
            agents: v(&["Copilot"]),
            kind: "agent".into(),
            readonly: false,
            note: None,
            link_policy: None,
        },
        Target {
            id: "opencode".into(),
            label: "OpenCode 专有".into(),
            path: s(home.join(".config").join("opencode").join("skills")),
            agents: v(&["OpenCode"]),
            kind: "agent".into(),
            readonly: false,
            note: None,
            link_policy: None,
        },
        Target {
            id: "devin".into(),
            label: "Devin / Windsurf".into(),
            path: s(devin_skills),
            agents: v(&["Windsurf"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Windsurf 已改名 Devin Desktop".into()),
            link_policy: None,
        },
        Target {
            id: "windsurf-legacy".into(),
            label: "Windsurf 旧目录".into(),
            path: s(home.join(".codeium").join("windsurf").join("skills")),
            agents: v(&["Windsurf"]),
            kind: "agent".into(),
            readonly: true,
            note: Some("legacy 目录仍被导入，仅识别残留".into()),
            link_policy: None,
        },
        Target {
            id: "roo".into(),
            label: "Roo Code".into(),
            path: s(home.join(".roo").join("skills")),
            agents: v(&["Roo"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Roo 覆盖型优先级：.roo 胜 .agents，mode 专属胜通用".into()),
            link_policy: None,
        },
        Target {
            id: "cline".into(),
            label: "Cline".into(),
            path: s(home.join(".cline").join("skills")),
            agents: v(&["Cline"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Cline 同名全局胜项目（与多数工具相反）".into()),
            link_policy: None,
        },
        Target {
            id: "kiro".into(),
            label: "Kiro".into(),
            path: s(home.join(".kiro").join("skills")),
            agents: v(&["Kiro", "Windsurf"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Kiro 不跟随链接，用可追踪拷贝部署".into()),
            link_policy: Some("copy".into()),
        },
        Target {
            id: "trae".into(),
            label: "Trae".into(),
            path: s(home.join(".trae").join("skills")),
            agents: v(&["Trae"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Trae 不读全局共享目录（.agents 仅项目级且需手动开启）".into()),
            link_policy: None,
        },
        Target {
            id: "trae-cn".into(),
            label: "Trae CN".into(),
            path: s(home.join(".trae-cn").join("skills")),
            agents: v(&["Trae"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Trae CN 与国际版目录分离，双装需各部署一份".into()),
            link_policy: None,
        },
        Target {
            id: "antigravity".into(),
            label: "Antigravity".into(),
            path: s(home.join(".gemini").join("config").join("skills")),
            agents: v(&["Antigravity"]),
            kind: "agent".into(),
            readonly: false,
            note: Some("Antigravity 不加载 junction skill（WalkDir 跳过），用可追踪拷贝部署".into()),
            link_policy: Some("copy".into()),
        },
        Target {
            id: "antigravity-legacy".into(),
            label: "Antigravity 旧目录".into(),
            path: s(home.join(".gemini").join("antigravity").join("skills")),
            agents: v(&["Antigravity"]),
            kind: "agent".into(),
            readonly: true,
            note: Some("legacy 目录，仅识别残留，不在此部署".into()),
            link_policy: None,
        },
        Target {
            id: "antigravity-cli".into(),
            label: "Antigravity CLI".into(),
            path: s(home.join(".gemini").join("antigravity-cli").join("skills")),
            agents: v(&["Antigravity"]),
            kind: "agent".into(),
            readonly: true,
            note: Some("CLI 目录，仅识别".into()),
            link_policy: None,
        },
    ]
}

/// Detect which Agents are actually present on this machine by probing their real config/skill/MCP paths.
pub fn detect_agents(
    home: &Path,
    env: &HashMap<String, String>,
    window_tokens: u64,
) -> Vec<AgentInfo> {
    let claude = claude_base(home, env);
    let codex = codex_base(home, env);
    let roaming = roaming_appdata(home, env);
    let copilot_base = env
        .get("COPILOT_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".copilot"));

    let probe_paths = |agent: &str| -> Vec<PathBuf> {
        match agent {
            "Claude Code" => vec![claude.clone(), home.join(".claude.json")],
            "Codex" => vec![codex.clone(), home.join(".agents").join("skills")],
            "Cursor" => vec![home.join(".cursor")],
            "Gemini" => vec![
                home.join(".gemini").join("settings.json"),
                home.join(".gemini").join("skills"),
                home.join(".gemini").join("GEMINI.md"),
            ],
            "Antigravity" => vec![
                home.join(".gemini").join("config"),
                home.join(".gemini").join("antigravity"),
                home.join(".gemini").join("antigravity-cli"),
            ],
            "Copilot" => vec![copilot_base.clone()],
            "OpenCode" => vec![home.join(".config").join("opencode")],
            "Windsurf" => vec![
                roaming.join("devin"),
                home.join(".config").join("devin"),
                home.join(".devin"),
                home.join(".codeium").join("windsurf"),
            ],
            "Cline" => vec![
                home.join(".cline"),
                roaming
                    .join("Code")
                    .join("User")
                    .join("globalStorage")
                    .join("saoudrizwan.claude-dev"),
            ],
            "Roo" => vec![
                home.join(".roo"),
                roaming
                    .join("Code")
                    .join("User")
                    .join("globalStorage")
                    .join("rooveterinaryinc.roo-cline"),
            ],
            "Kiro" => vec![home.join(".kiro")],
            "Trae" => vec![
                home.join(".trae"),
                home.join(".trae-cn"),
                roaming.join("Trae"),
                roaming.join("Trae CN"),
            ],
            _ => vec![],
        }
    };

    AGENTS
        .iter()
        .map(|&name| {
            let scans = agent_scans(name);
            let detected = probe_paths(name).iter().any(|p| p.exists());
            let budget = if name == "Claude Code" {
                Some(resolve_claude_skill_budget(&claude, env, window_tokens))
            } else {
                None
            };
            AgentInfo {
                name: name.to_string(),
                detected,
                primary_target_id: agent_primary_target(name).to_string(),
                scan_target_ids: scans.iter().map(|s| s.to_string()).collect(),
                uses_shared_dir: scans.contains(&"shared-agents"),
                timing: agent_timing(name).to_string(),
                skill_listing_budget: budget,
            }
        })
        .collect()
}

pub fn collect_memory_sources(home: &Path, env: &HashMap<String, String>) -> Vec<ContextSource> {
    let claude = claude_base(home, env);
    let codex = codex_base(home, env);
    let codex_file = if codex.join("AGENTS.override.md").exists() {
        codex.join("AGENTS.override.md")
    } else {
        codex.join("AGENTS.md")
    };

    let files: Vec<(&str, PathBuf)> = vec![
        ("Claude Code", claude.join("CLAUDE.md")),
        ("Codex", codex_file),
        ("Gemini", home.join(".gemini").join("GEMINI.md")),
        ("Antigravity", home.join(".gemini").join("AGENTS.md")),
        ("Antigravity", home.join(".gemini").join("GEMINI.md")),
        ("Copilot", home.join(".copilot").join("copilot-instructions.md")),
        ("OpenCode", home.join(".config").join("opencode").join("AGENTS.md")),
        ("Windsurf", home.join(".devin").join("global_rules.md")),
        ("Cline", home.join(".agents").join("AGENTS.md")),
    ];

    let mut out = Vec::new();
    for (agent, p) in files {
        if let Ok(text) = fs::read_to_string(&p) {
            if !text.is_empty() {
                let tok = estimate_tokens(&text);
                let label = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                let ps = p.to_string_lossy().to_string();
                out.push(ContextSource {
                    id: format!("mem-{}-{}", agent, ps),
                    kind: "memory".into(),
                    agent: agent.into(),
                    label,
                    nominal_tokens: tok,
                    resident_tokens: tok,
                    enabled: true,
                    toggleable: false,
                    estimated: true,
                    note: Some("常驻全局指令文件".into()),
                    path: Some(ps),
                    server_name: None,
                    target_id: None,
                    skill_id: None,
                    entry_kind: None,
                });
            }
        }
    }

    let rule_dirs: Vec<(&str, PathBuf)> = vec![
        ("Cursor", home.join(".cursor").join("rules")),
        ("Roo", home.join(".roo").join("rules")),
        ("Kiro", home.join(".kiro").join("steering")),
        ("Cline", home.join(".cline").join("rules")),
        ("Windsurf", home.join(".devin").join("rules")),
        ("Trae", home.join(".trae").join("user_rules")),
        ("Trae", home.join(".trae-cn").join("user_rules")),
    ];

    for (agent, dir) in rule_dirs {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !(fname.ends_with(".mdc") || fname.ends_with(".md")) {
                continue;
            }
            let p = entry.path();
            if let Ok(text) = fs::read_to_string(&p) {
                if !text.is_empty() {
                    let tok = estimate_tokens(&text);
                    let ps = p.to_string_lossy().to_string();
                    out.push(ContextSource {
                        id: format!("mem-{}-{}-{}", agent, dir.display(), fname),
                        kind: "memory".into(),
                        agent: agent.into(),
                        label: fname,
                        nominal_tokens: tok,
                        resident_tokens: tok,
                        enabled: true,
                        toggleable: false,
                        estimated: true,
                        note: Some("按全文估算".into()),
                        path: Some(ps),
                        server_name: None,
                        target_id: None,
                        skill_id: None,
                        entry_kind: None,
                    });
                }
            }
        }
    }
    out
}

pub fn collect_subagent_sources(home: &Path, env: &HashMap<String, String>) -> Vec<ContextSource> {
    let claude = claude_base(home, env);
    let dirs = [
        ("Claude Code", claude.join("agents")),
        ("Claude Code", claude.join("commands")),
    ];
    let mut out = Vec::new();
    for (agent, dir) in dirs {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for entry in rd.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            if !fname.ends_with(".md") {
                continue;
            }
            let p = entry.path();
            let text = fs::read_to_string(&p).unwrap_or_default();
            let stem = fname.strip_suffix(".md").unwrap_or(&fname);
            let parsed = parse_skill_md(&text, stem);
            let tok = resident_tokens(&parsed.name, &parsed.description);
            out.push(ContextSource {
                id: format!("sub-{}-{}", dir.display(), fname),
                kind: "subagent".into(),
                agent: agent.into(),
                label: parsed.name,
                nominal_tokens: tok,
                resident_tokens: tok,
                enabled: true,
                toggleable: false,
                estimated: true,
                note: None,
                path: Some(p.to_string_lossy().to_string()),
                server_name: None,
                target_id: None,
                skill_id: None,
                entry_kind: None,
            });
        }
    }
    out
}
