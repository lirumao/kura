use crate::agents::registry::{codex_base, roaming_appdata};
use crate::context::mcp_estimate;
use crate::domain::{BACKUP_SUFFIX, ContextSource, KuraError, Result};
use crate::filesystem::retry_io;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub struct McpConfigPaths {
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub gemini: PathBuf,
    pub opencode: PathBuf,
    pub windsurf: PathBuf,
    pub devin: PathBuf,
    pub cursor: PathBuf,
    pub antigravity: PathBuf,
    pub copilot: PathBuf,
    pub vscode: PathBuf,
    pub cline_cli: PathBuf,
    pub cline_ide: PathBuf,
    pub roo: PathBuf,
    pub kiro: PathBuf,
    pub trae: PathBuf,
    pub trae_cn: PathBuf,
    pub gemini_enablement: PathBuf,
}

pub fn mcp_config_paths(home: &Path, env: &HashMap<String, String>) -> McpConfigPaths {
    let roaming = roaming_appdata(home, env);
    let copilot_base = env
        .get("COPILOT_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".copilot"));

    McpConfigPaths {
        claude: home.join(".claude.json"),
        codex: codex_base(home, env).join("config.toml"),
        gemini: home.join(".gemini").join("settings.json"),
        opencode: home.join(".config").join("opencode").join("opencode.json"),
        windsurf: home.join(".codeium").join("windsurf").join("mcp_config.json"),
        devin: roaming.join("devin").join("mcp_config.json"),
        cursor: home.join(".cursor").join("mcp.json"),
        antigravity: home.join(".gemini").join("config").join("mcp_config.json"),
        copilot: copilot_base.join("mcp-config.json"),
        vscode: roaming.join("Code").join("User").join("mcp.json"),
        cline_cli: home
            .join(".cline")
            .join("data")
            .join("settings")
            .join("cline_mcp_settings.json"),
        cline_ide: roaming
            .join("Code")
            .join("User")
            .join("globalStorage")
            .join("saoudrizwan.claude-dev")
            .join("settings")
            .join("cline_mcp_settings.json"),
        roo: roaming
            .join("Code")
            .join("User")
            .join("globalStorage")
            .join("rooveterinaryinc.roo-cline")
            .join("settings")
            .join("mcp_settings.json"),
        kiro: home.join(".kiro").join("settings").join("mcp.json"),
        trae: roaming.join("Trae").join("User").join("mcp.json"),
        trae_cn: roaming.join("Trae CN").join("User").join("mcp.json"),
        gemini_enablement: home.join(".gemini").join("mcp-server-enablement.json"),
    }
}

/// Collect MCP sources across all 12 Agents.
/// Security invariant: NEVER reads or includes env/headers/tokens/secrets in output!
pub fn collect_mcp_sources(home: &Path, env: &HashMap<String, String>) -> Vec<ContextSource> {
    let mut out = Vec::new();
    let paths = mcp_config_paths(home, env);

    let read_json = |p: &Path, out: &mut Vec<ContextSource>| -> Option<Value> {
        let raw = fs::read_to_string(p).ok()?;
        match serde_json::from_str::<Value>(&raw) {
            Ok(v) => Some(v),
            Err(_) => {
                let fname = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                let ps = p.to_string_lossy().to_string();
                out.push(ContextSource {
                    id: format!("mcp-broken-{}", ps),
                    kind: "mcp".into(),
                    agent: "配置损坏".into(),
                    label: format!("{} 解析失败", fname),
                    nominal_tokens: 0,
                    resident_tokens: 0,
                    enabled: true,
                    toggleable: false,
                    estimated: false,
                    note: Some("JSON 损坏，请手动修复".into()),
                    path: Some(ps),
                    server_name: None,
                    target_id: None,
                    skill_id: None,
                    entry_kind: None,
                });
                None
            }
        }
    };

    let push_mcp = |out: &mut Vec<ContextSource>,
                    agent: &str,
                    name: &str,
                    enabled: bool,
                    toggleable: bool,
                    note: &str,
                    cfg_path: &Path| {
        let (nominal, resident, estimated) = mcp_estimate(None, agent);
        out.push(ContextSource {
            id: format!("mcp-{}-{}", agent, name),
            kind: "mcp".into(),
            agent: agent.into(),
            label: name.into(),
            nominal_tokens: nominal,
            resident_tokens: if enabled { resident } else { 0 },
            enabled,
            toggleable,
            estimated,
            note: if note.is_empty() {
                None
            } else {
                Some(note.into())
            },
            path: Some(cfg_path.to_string_lossy().to_string()),
            server_name: Some(name.into()),
            target_id: None,
            skill_id: None,
            entry_kind: None,
        });
    };

    // Claude Code
    if let Some(claude) = read_json(&paths.claude, &mut out) {
        if let Some(servers) = claude.get("mcpServers").and_then(|v| v.as_object()) {
            let projects = claude.get("projects").and_then(|v| v.as_object());
            for name in servers.keys() {
                let disabled = projects
                    .map(|projs| {
                        projs.values().any(|proj| {
                            proj.get("disabledMcpServers")
                                .and_then(|a| a.as_array())
                                .is_some_and(|arr| arr.iter().any(|x| x.as_str() == Some(name)))
                        })
                    })
                    .unwrap_or(false);
                push_mcp(&mut out, "Claude Code", name, !disabled, true, "按项目生效", &paths.claude);
            }
        }
    }

    // Gemini
    let gemini = read_json(&paths.gemini, &mut out);
    let enablement = read_json(&paths.gemini_enablement, &mut out);
    if let Some(gem) = gemini {
        if let Some(servers) = gem.get("mcpServers").and_then(|v| v.as_object()) {
            let excluded = gem
                .get("mcp")
                .and_then(|m| m.get("excluded"))
                .and_then(|a| a.as_array());
            let allowed = gem
                .get("mcp")
                .and_then(|m| m.get("allowed"))
                .and_then(|a| a.as_array());
            for name in servers.keys() {
                let is_excluded = excluded
                    .is_some_and(|arr| arr.iter().any(|x| x.as_str() == Some(name)));
                let not_allowed = allowed
                    .is_some_and(|arr| !arr.is_empty() && !arr.iter().any(|x| x.as_str() == Some(name)));
                let disabled_by_state = enablement
                    .as_ref()
                    .and_then(|e| e.get(name))
                    .and_then(|s| s.get("enabled"))
                    .and_then(|b| b.as_bool())
                    == Some(false);
                push_mcp(
                    &mut out,
                    "Gemini",
                    name,
                    !is_excluded && !not_allowed && !disabled_by_state,
                    true,
                    "新会话生效",
                    &paths.gemini,
                );
            }
        }
    }

    // OpenCode (opencode.json or opencode.jsonc)
    let oc_jsonc = PathBuf::from(format!("{}c", paths.opencode.display()));
    let oc_used_path = if paths.opencode.exists() {
        paths.opencode.clone()
    } else {
        oc_jsonc.clone()
    };
    if let Some(oc) = read_json(&paths.opencode, &mut out).or_else(|| read_json(&oc_jsonc, &mut out)) {
        if let Some(servers) = oc
            .get("mcp")
            .and_then(|m| m.get("servers"))
            .and_then(|v| v.as_object())
        {
            for (name, cfg) in servers {
                let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                push_mcp(&mut out, "OpenCode", name, enabled, true, "reload 生效", &oc_used_path);
            }
        } else if let Some(mcp_obj) = oc.get("mcp").and_then(|v| v.as_object()) {
            for (name, cfg) in mcp_obj {
                let enabled = cfg.get("enabled").and_then(|b| b.as_bool()) != Some(false);
                push_mcp(&mut out, "OpenCode", name, enabled, true, "reload 生效", &oc_used_path);
            }
        }
    }

    // Windsurf / Devin (deduplicated across new + legacy)
    let mut ws_seen = HashSet::new();
    for p in [&paths.devin, &paths.windsurf] {
        if let Some(ws) = read_json(p, &mut out) {
            if let Some(servers) = ws.get("mcpServers").and_then(|v| v.as_object()) {
                for (name, cfg) in servers {
                    if ws_seen.insert(name.clone()) {
                        let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                        push_mcp(&mut out, "Windsurf", name, enabled, true, "", p);
                    }
                }
            }
        }
    }

    // Antigravity
    if let Some(ag) = read_json(&paths.antigravity, &mut out) {
        if let Some(servers) = ag.get("mcpServers").and_then(|v| v.as_object()) {
            for (name, cfg) in servers {
                let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                push_mcp(&mut out, "Antigravity", name, enabled, true, "", &paths.antigravity);
            }
        }
    }

    // Cursor (read-only)
    if let Some(cur) = read_json(&paths.cursor, &mut out) {
        if let Some(servers) = cur.get("mcpServers").and_then(|v| v.as_object()) {
            for name in servers.keys() {
                push_mcp(&mut out, "Cursor", name, true, false, "在 Cursor 设置中开关", &paths.cursor);
            }
        }
    }

    // Copilot (read-only)
    if let Some(cop) = read_json(&paths.copilot, &mut out) {
        if let Some(servers) = cop.get("mcpServers").and_then(|v| v.as_object()) {
            for name in servers.keys() {
                push_mcp(&mut out, "Copilot", name, true, false, "用 /mcp disable 开关", &paths.copilot);
            }
        }
    }
    if let Some(vs) = read_json(&paths.vscode, &mut out) {
        if let Some(servers) = vs.get("servers").and_then(|v| v.as_object()) {
            for name in servers.keys() {
                push_mcp(
                    &mut out,
                    "Copilot",
                    name,
                    true,
                    false,
                    "旧 VS Code 格式，在 VS Code 中开关",
                    &paths.vscode,
                );
            }
        }
    }

    // Cline (CLI + IDE deduplicated)
    let mut cline_seen = HashSet::new();
    for p in [&paths.cline_cli, &paths.cline_ide] {
        if let Some(c) = read_json(p, &mut out) {
            if let Some(servers) = c.get("mcpServers").and_then(|v| v.as_object()) {
                for (name, cfg) in servers {
                    if cline_seen.insert(name.clone()) {
                        let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                        push_mcp(&mut out, "Cline", name, enabled, true, "重载窗口生效", p);
                    }
                }
            }
        }
    }

    // Roo
    if let Some(roo) = read_json(&paths.roo, &mut out) {
        if let Some(servers) = roo.get("mcpServers").and_then(|v| v.as_object()) {
            for (name, cfg) in servers {
                let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                push_mcp(&mut out, "Roo", name, enabled, true, "", &paths.roo);
            }
        }
    }

    // Kiro
    if let Some(kiro) = read_json(&paths.kiro, &mut out) {
        if let Some(servers) = kiro.get("mcpServers").and_then(|v| v.as_object()) {
            for (name, cfg) in servers {
                let enabled = cfg.get("disabled").and_then(|b| b.as_bool()) != Some(true);
                push_mcp(&mut out, "Kiro", name, enabled, true, "保存即重连", &paths.kiro);
            }
        }
    }

    // Trae / Trae CN (read-only)
    for p in [&paths.trae, &paths.trae_cn] {
        if let Some(t) = read_json(p, &mut out) {
            if let Some(servers) = t.get("mcpServers").and_then(|v| v.as_object()) {
                for name in servers.keys() {
                    push_mcp(&mut out, "Trae", name, true, false, "在 Trae 设置中开关", p);
                }
            }
        }
    }

    // Codex (TOML via toml_edit — preserves quoted table names and ignores comments)
    if let Ok(raw) = fs::read_to_string(&paths.codex) {
        match raw.parse::<toml_edit::DocumentMut>() {
            Ok(doc) => {
                if let Some(tbl) = doc.get("mcp_servers").and_then(|v| v.as_table()) {
                    for (name, item) in tbl.iter() {
                        let enabled = item
                            .as_table_like()
                            .and_then(|t| t.get("enabled"))
                            .and_then(|v| v.as_bool())
                            != Some(false);
                        push_mcp(&mut out, "Codex", name, enabled, true, "需重启 Codex", &paths.codex);
                    }
                }
            }
            Err(_) => {
                out.push(ContextSource {
                    id: format!("mcp-broken-{}", paths.codex.display()),
                    kind: "mcp".into(),
                    agent: "配置损坏".into(),
                    label: "config.toml 解析失败".into(),
                    nominal_tokens: 0,
                    resident_tokens: 0,
                    enabled: true,
                    toggleable: false,
                    estimated: false,
                    note: Some("TOML 损坏，请手动修复".into()),
                    path: Some(paths.codex.to_string_lossy().to_string()),
                    server_name: None,
                    target_id: None,
                    skill_id: None,
                    entry_kind: None,
                });
            }
        }
    }

    out
}

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

fn write_atomic_fsync(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = PathBuf::from(format!(
        "{}.tmp-{}",
        path.display(),
        uuid::Uuid::new_v4().simple()
    ));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
    }
    retry_io(|| fs::rename(&tmp, path)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        KuraError::Io(e)
    })?;
    Ok(())
}

/// Toggle MCP server enabled state safely with minimal diff, concurrency detection, private backup, and read-back verification.
pub fn toggle_mcp(
    home: &Path,
    env: &HashMap<String, String>,
    user_data: &Path,
    agent: &str,
    server: &str,
    want: bool,
) -> Result<String> {
    let paths = mcp_config_paths(home, env);

    if agent == "Windsurf" {
        let mut done = 0usize;
        let mut last_err: Option<String> = None;
        for f in [&paths.devin, &paths.windsurf] {
            if !f.exists() {
                continue;
            }
            match toggle_mcp_file(user_data, agent, server, want, f) {
                Ok(_) => done += 1,
                Err(e) => last_err = Some(e.to_string()),
            }
        }
        if done == 0 {
            return Err(KuraError::Message(
                last_err.unwrap_or_else(|| "未找到 Windsurf/Devin MCP 配置".into()),
            ));
        }
        return Ok(format!(
            "{} 已{}（新会话生效）{}",
            server,
            if want { "启用" } else { "禁用" },
            last_err
                .map(|e| format!("；注意另一份配置失败：{}", e))
                .unwrap_or_default()
        ));
    }

    if agent == "Cline" {
        let mut done = 0usize;
        let mut last_err: Option<String> = None;
        for f in [&paths.cline_cli, &paths.cline_ide] {
            if !f.exists() {
                continue;
            }
            match toggle_mcp_file(user_data, agent, server, want, f) {
                Ok(_) => done += 1,
                Err(e) => last_err = Some(e.to_string()),
            }
        }
        if done == 0 {
            return Err(KuraError::Message(
                last_err.unwrap_or_else(|| "未找到 Cline MCP 配置".into()),
            ));
        }
        return Ok(format!(
            "{} 已{}（重载窗口生效）{}",
            server,
            if want { "启用" } else { "禁用" },
            last_err
                .map(|e| format!("；注意另一份配置失败：{}", e))
                .unwrap_or_default()
        ));
    }

    if agent == "Gemini" {
        let msg = toggle_mcp_file(user_data, agent, server, want, &paths.gemini)?;
        // Sync official enablement file
        let mut cur: Value = fs::read_to_string(&paths.gemini_enablement)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        if let Some(obj) = cur.as_object_mut() {
            obj.insert(server.to_string(), serde_json::json!({ "enabled": want }));
        }
        let formatted = format!("{}\n", serde_json::to_string_pretty(&cur)?);
        write_atomic_fsync(&paths.gemini_enablement, &formatted)?;
        return Ok(msg);
    }

    let file = match agent {
        "Claude Code" => paths.claude,
        "Codex" => paths.codex,
        "OpenCode" => {
            if paths.opencode.exists() {
                paths.opencode
            } else {
                PathBuf::from(format!("{}c", paths.opencode.display()))
            }
        }
        "Antigravity" => paths.antigravity,
        "Roo" => paths.roo,
        "Kiro" => paths.kiro,
        _ => {
            return Err(KuraError::Message(
                "该 Agent 的开关不在配置文件中，请在其设置界面操作".into(),
            ))
        }
    };

    toggle_mcp_file(user_data, agent, server, want, &file)
}

fn toggle_mcp_file(
    user_data: &Path,
    agent: &str,
    server: &str,
    want: bool,
    file: &Path,
) -> Result<String> {
    let raw = fs::read_to_string(file)
        .map_err(|_| KuraError::Message(format!("配置文件不存在：{}", file.display())))?;
    let before_hash = sha256_hex(raw.as_bytes());

    let next = if agent == "Codex" {
        let mut doc = raw.parse::<toml_edit::DocumentMut>().map_err(|_| {
            KuraError::Message(format!("TOML 配置损坏，已拒绝写入：{}", file.display()))
        })?;
        let mcp_tbl = doc
            .get_mut("mcp_servers")
            .and_then(|v| v.as_table_mut())
            .ok_or_else(|| KuraError::Message(format!("未找到该 MCP server 配置段：{}", server)))?;
        let srv_item = mcp_tbl
            .get_mut(server)
            .ok_or_else(|| KuraError::Message(format!("未找到该 MCP server 配置段：{}", server)))?;
        let srv_tbl = srv_item
            .as_table_like_mut()
            .ok_or_else(|| KuraError::Message(format!("MCP server 配置段格式异常：{}", server)))?;
        srv_tbl.insert("enabled", toml_edit::value(want));
        doc.to_string()
    } else {
        let mut cfg: Value = serde_json::from_str(&raw).map_err(|_| {
            KuraError::Message(format!(
                "配置文件 JSON 损坏（或含注释），已拒绝写入：{}",
                file.display()
            ))
        })?;

        let key_count = |v: &Value| -> usize {
            let root = v.as_object().map(|o| o.len()).unwrap_or(0);
            let ms = v
                .get("mcpServers")
                .and_then(|x| x.as_object())
                .map(|o| o.len())
                .unwrap_or(0);
            let m = v
                .get("mcp")
                .and_then(|x| x.as_object())
                .map(|o| o.len())
                .unwrap_or(0);
            root + ms + m
        };
        let before_keys = key_count(&cfg);

        match agent {
            "Claude Code" => {
                if cfg
                    .get("mcpServers")
                    .and_then(|x| x.get(server))
                    .is_none()
                {
                    return Err(KuraError::Message(format!("未找到该 MCP server：{}", server)));
                }
                let projects = cfg
                    .get_mut("projects")
                    .and_then(|x| x.as_object_mut())
                    .filter(|o| !o.is_empty())
                    .ok_or_else(|| {
                        KuraError::Message(
                            "~/.claude.json 无 projects 记录，无法按项目禁用；请先在 Claude Code 中打开过项目"
                                .into(),
                        )
                    })?;
                for proj in projects.values_mut() {
                    let Some(pobj) = proj.as_object_mut() else {
                        continue;
                    };
                    let arr = pobj
                        .entry("disabledMcpServers")
                        .or_insert_with(|| serde_json::json!([]));
                    if !arr.is_array() {
                        *arr = serde_json::json!([]);
                    }
                    let list = arr.as_array_mut().unwrap();
                    if want {
                        list.retain(|x| x.as_str() != Some(server));
                    } else if !list.iter().any(|x| x.as_str() == Some(server)) {
                        list.push(Value::String(server.to_string()));
                    }
                }
            }
            "Gemini" => {
                if cfg
                    .get("mcpServers")
                    .and_then(|x| x.get(server))
                    .is_none()
                {
                    return Err(KuraError::Message(format!("未找到该 MCP server：{}", server)));
                }
                let root = cfg.as_object_mut().unwrap();
                let mcp = root
                    .entry("mcp")
                    .or_insert_with(|| serde_json::json!({}));
                let mcp_obj = mcp.as_object_mut().unwrap();
                let excluded = mcp_obj
                    .entry("excluded")
                    .or_insert_with(|| serde_json::json!([]));
                if !excluded.is_array() {
                    *excluded = serde_json::json!([]);
                }
                let list = excluded.as_array_mut().unwrap();
                if want {
                    list.retain(|x| x.as_str() != Some(server));
                    if let Some(allowed) = mcp_obj.get_mut("allowed").and_then(|a| a.as_array_mut())
                    {
                        if !allowed.is_empty() && !allowed.iter().any(|x| x.as_str() == Some(server))
                        {
                            allowed.push(Value::String(server.to_string()));
                        }
                    }
                } else if !list.iter().any(|x| x.as_str() == Some(server)) {
                    list.push(Value::String(server.to_string()));
                }
            }
            "OpenCode" => {
                if let Some(srv) = cfg
                    .get_mut("mcp")
                    .and_then(|m| m.get_mut("servers"))
                    .and_then(|s| s.get_mut(server))
                    .and_then(|x| x.as_object_mut())
                {
                    srv.insert("disabled".into(), Value::Bool(!want));
                } else if let Some(srv) = cfg
                    .get_mut("mcp")
                    .and_then(|m| m.get_mut(server))
                    .and_then(|x| x.as_object_mut())
                {
                    srv.insert("enabled".into(), Value::Bool(want));
                } else {
                    return Err(KuraError::Message(format!("未找到该 MCP server：{}", server)));
                }
            }
            "Windsurf" | "Antigravity" | "Cline" | "Roo" | "Kiro" => {
                let srv = cfg
                    .get_mut("mcpServers")
                    .and_then(|m| m.get_mut(server))
                    .and_then(|x| x.as_object_mut())
                    .ok_or_else(|| {
                        KuraError::Message(format!("未找到该 MCP server：{}", server))
                    })?;
                srv.insert("disabled".into(), Value::Bool(!want));
            }
            _ => {
                return Err(KuraError::Message(
                    "该 Agent 的开关不在配置文件中，请在其设置界面操作".into(),
                ))
            }
        }

        let serialized = format!("{}\n", serde_json::to_string_pretty(&cfg)?);
        let reparsed: Value = serde_json::from_str(&serialized)?;
        if key_count(&reparsed) < before_keys {
            return Err(KuraError::Message("配置键数异常减少，已中止".into()));
        }
        if serialized.len() * 2 < raw.len() {
            return Err(KuraError::Message("配置异常缩水，已中止".into()));
        }
        serialized
    };

    // External concurrent edit check — NEVER overwrite concurrent changes!
    let now_raw = fs::read_to_string(file)?;
    if sha256_hex(now_raw.as_bytes()) != before_hash {
        return Err(KuraError::Message(
            "配置已被外部修改，请刷新后重试".into(),
        ));
    }

    // Private backup directory (contains user's original config with secrets)
    let backup_dir = user_data.join("mcp-backups");
    fs::create_dir_all(&backup_dir)?;
    let hash_prefix = &sha256_hex(file.to_string_lossy().as_bytes())[..12];
    let backup_path = backup_dir.join(format!("{}{}", hash_prefix, BACKUP_SUFFIX));
    fs::write(&backup_path, &raw)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&backup_path, fs::Permissions::from_mode(0o600));
    }

    write_atomic_fsync(file, &next)?;

    let verify = fs::read_to_string(file)?;
    if verify != next {
        return Err(KuraError::Message(format!(
            "写入校验失败，原配置备份在 {}",
            backup_path.display()
        )));
    }

    Ok(format!(
        "{} 已{}（原配置已备份{}）",
        server,
        if want { "启用" } else { "禁用" },
        if agent == "Codex" {
            "，需重启 Codex 生效"
        } else {
            "，新会话生效"
        }
    ))
}
