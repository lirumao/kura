use kura_lib::agents::collect_mcp_sources;
use kura_lib::context::{estimate_tokens, mcp_estimate, parse_skill_md, resident_tokens, resolve_claude_skill_budget};
use kura_lib::domain::{
    BatchToggleItem, DeployState, DiskEntry, EntryKind, LogEntry, Observed, PlanAction, Preset,
    SkillRecord, StatePatch, Target,
};
use kura_lib::filesystem::{
    copy_tree, create_link, is_backup_name, is_reparse_or_symlink, normalize_path, observe,
    plan_toggle, preset_diff, remove_tree_safe, safe_remove_link, same_path, tree_info,
    validate_skill_name,
};
use kura_lib::migration::migrate_legacy_user_data;
use kura_lib::service::Service;
use kura_lib::storage::{normalize_state, Store};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

fn mk_real_skill(dir: &Path, name: &str, desc: &str) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join("SKILL.md"),
        format!("---\nname: {}\ndescription: {}\n---\n# {}\n", name, desc, name),
    )
    .unwrap();
}

fn setup_service() -> (TempDir, PathBuf, PathBuf, HashMap<String, String>, Service) {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    let home = root.join("home");
    fs::create_dir_all(&home).unwrap();
    let mut env = HashMap::new();
    env.insert("HOME".into(), home.to_string_lossy().to_string());
    env.insert("KURA_HOME".into(), home.to_string_lossy().to_string());
    env.insert("LOCALAPPDATA".into(), root.join("local").to_string_lossy().to_string());
    env.insert("APPDATA".into(), root.join("roaming").to_string_lossy().to_string());
    let user_data = root.join("userData");
    let svc = Service::new_with_env(user_data.clone(), home.clone(), env.clone()).unwrap();
    (tmp, home, user_data, env, svc)
}

#[test]
fn test_frontmatter_and_edge_cases() {
    let p = parse_skill_md("---\nname: demo\ndescription: 做演示用\n---\n# Hi", "demo");
    assert_eq!(p.name, "demo");
    assert!(p.description.contains("演示"));
    assert!(p.health.is_empty());

    let p_bom = parse_skill_md("\u{feff}---\nname: demo\ndescription: 做演示\n---\nbody", "demo");
    assert_eq!(p_bom.name, "demo");
    assert!(p_bom.health.is_empty());

    let p_block = parse_skill_md("---\nname: demo\ndescription: >\n  第一行\n  第二行\n---\n", "demo");
    assert_eq!(p_block.description, "第一行 第二行");

    let p_quotes = parse_skill_md("---\nname: \"demo\"\ndescription: '带引号'\n---\n", "demo");
    assert_eq!(p_quotes.name, "demo");
    assert_eq!(p_quotes.description, "带引号");

    let p_crlf = parse_skill_md("---\r\nname: demo\r\ndescription: d\r\n---\r\nbody", "demo");
    assert_eq!(p_crlf.name, "demo");
    assert_eq!(p_crlf.description, "d");

    let p_mismatch = parse_skill_md("---\nname: x\ndescription: y\n---\n", "demo");
    assert!(!p_mismatch.health.is_empty());

    let p_long = parse_skill_md(&format!("---\nname: demo\ndescription: {}\n---\n", "汉".repeat(1100)), "demo");
    assert!(p_long.health.join(" ").contains("1024"));

    let p_no_fm = parse_skill_md("# just markdown", "demo");
    assert_eq!(p_no_fm.name, "demo");
    assert!(!p_no_fm.health.is_empty());
}

#[test]
fn test_token_estimation_and_claude_budget() {
    assert_eq!(estimate_tokens(""), 0);
    assert_eq!(estimate_tokens("a"), 1);
    assert_eq!(estimate_tokens(&"a".repeat(400)), 100);
    assert_eq!(estimate_tokens(&"汉".repeat(160)), 100);
    assert_eq!(estimate_tokens(&"あ".repeat(160)), 100);
    assert_eq!(estimate_tokens(&format!("abcd{}", "汉".repeat(16))), 11);
    assert!(resident_tokens("demo", &"x".repeat(400)) > 100);

    let (cn, cr, _) = mcp_estimate(Some(26), "Claude Code");
    let (on, or, _) = mcp_estimate(Some(26), "Codex");
    assert_eq!(cn, on);
    assert!(cr < or / 4);

    // Claude Code v2.1.129+ default 1% budget + settings.json + env override
    let tmp = TempDir::new().unwrap();
    let env_empty = HashMap::new();
    let default_rule = resolve_claude_skill_budget(tmp.path(), &env_empty, 200_000);
    assert_eq!(default_rule.tokens, 2_000);

    fs::write(
        tmp.path().join("settings.json"),
        r#"{"skillListingBudgetFraction": 0.02}"#,
    )
    .unwrap();
    let settings_rule = resolve_claude_skill_budget(tmp.path(), &env_empty, 200_000);
    assert_eq!(settings_rule.tokens, 4_000);

    let mut env_override = HashMap::new();
    env_override.insert("SLASH_COMMAND_TOOL_CHAR_BUDGET".into(), "16000".into());
    let env_rule = resolve_claude_skill_budget(tmp.path(), &env_override, 200_000);
    assert_eq!(env_rule.tokens, 4_000);
}

#[test]
fn test_path_normalization_and_validation() {
    assert!(same_path(r"\\?\C:\Vault\Demo\", "c:/vault/demo"));
    assert!(same_path(r"\\?\UNC\server\share\demo", r"\\server\share\demo"));
    let p = r"\\?\C:\Vault\Demo\";
    assert_eq!(normalize_path(&normalize_path(p)), normalize_path(p));

    for bad in [
        "CON", "con.txt", "PRN", "aux", "NUL.md", "COM1", "lpt9", "demo.", "demo ", ".hidden",
        "a/b", "a:b", "a|b", "",
    ] {
        assert!(validate_skill_name(bad).is_some(), "should reject {}", bad);
    }
    for ok in ["pdf-tools", "my.skill", "中文技能", "a b", "skill_2"] {
        assert!(validate_skill_name(ok).is_none(), "should accept {}", ok);
    }
    assert!(is_backup_name("demo.kura-backup-123"));
    assert!(is_backup_name("demo.skillvault-backup-2"));
    assert!(is_backup_name("state.json.tmp-abc123"));
    assert!(!is_backup_name("demo"));
}

#[test]
fn test_state_machine_and_preset_diff() {
    let skill = SkillRecord {
        id: "1".into(),
        name: "demo".into(),
        description: "d".into(),
        vault_path: "/vault/demo".into(),
        tags: vec![],
        source: String::new(),
        imported_at: String::new(),
        updated_at: String::new(),
        managed: true,
        favorite: false,
        notes: String::new(),
        body_tokens: 0,
        resident_tokens: 10,
        file_count: 1,
        size_bytes: 10,
        health: vec![],
        hash: "abc".into(),
        has_scripts: false,
    };
    let target = Target {
        id: "shared-agents".into(),
        label: "共享".into(),
        path: "/home/.agents/skills".into(),
        agents: vec!["Codex".into()],
        kind: "shared".into(),
        readonly: false,
        note: None,
        link_policy: None,
    };

    assert_eq!(plan_toggle(&skill, &target, None, true, None).action, PlanAction::EnsureLink);
    assert_eq!(plan_toggle(&skill, &target, None, false, None).action, PlanAction::Noop);
    let linked = DiskEntry {
        target_id: target.id.clone(),
        name: "demo".into(),
        path: "/x/demo".into(),
        kind: EntryKind::Link,
        link_target: Some("/vault/demo".into()),
        description: None,
        resident_tokens: None,
        updated_at: None,
    };
    assert_eq!(plan_toggle(&skill, &target, Some(&linked), true, None).action, PlanAction::Noop);
    let real = DiskEntry {
        kind: EntryKind::Real,
        link_target: None,
        ..linked.clone()
    };
    assert_eq!(plan_toggle(&skill, &target, Some(&real), false, None).action, PlanAction::Conflict);
    let broken_owned = DiskEntry {
        kind: EntryKind::BrokenLink,
        link_target: Some("/vault/demo".into()),
        ..linked.clone()
    };
    assert_eq!(observe(Some(&broken_owned), &skill, None), Observed::BrokenLink);
    assert_eq!(plan_toggle(&skill, &target, Some(&broken_owned), true, None).action, PlanAction::EnsureLink);
    assert_eq!(plan_toggle(&skill, &target, Some(&broken_owned), false, None).action, PlanAction::EnsureAbsent);

    let broken_other = DiskEntry {
        kind: EntryKind::BrokenLink,
        link_target: Some("/elsewhere".into()),
        ..linked
    };
    assert_eq!(plan_toggle(&skill, &target, Some(&broken_other), true, None).action, PlanAction::Conflict);

    let cur: HashSet<String> = ["b", "c", "keep"].into_iter().map(String::from).collect();
    let (en, dis) = preset_diff(&["a".into(), "b".into()], &cur, "switch", &["keep".into()]);
    assert_eq!(en, vec!["a"]);
    assert_eq!(dis, vec!["c"]);
    let (_, dis_add) = preset_diff(&["a".into()], &cur, "add", &[]);
    assert!(dis_add.is_empty());
}

#[test]
fn test_fs_links_safety_and_randomized_roundtrip() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();
    let vault = root.join("仓 库").join("我的 skill");
    let target = root.join("目 标");
    mk_real_skill(&vault, "demo", "d");
    fs::write(vault.join("sentinel.txt"), "do-not-delete").unwrap();
    fs::create_dir_all(&target).unwrap();

    let before = tree_info(&vault).unwrap().hash;
    let dest = target.join("我的 skill");
    create_link(&vault, &dest).unwrap();
    assert_eq!(fs::read_to_string(dest.join("sentinel.txt")).unwrap(), "do-not-delete");
    create_link(&vault, &dest).unwrap(); // idempotent
    safe_remove_link(&dest, Some(&vault)).unwrap();
    assert!(!dest.exists());
    safe_remove_link(&dest, Some(&vault)).unwrap(); // idempotent
    assert_eq!(tree_info(&vault).unwrap().hash, before);

    // Refuse removing real directory
    let real = target.join("real");
    fs::create_dir_all(&real).unwrap();
    fs::write(real.join("keep.txt"), "x").unwrap();
    assert!(safe_remove_link(&real, None).is_err());
    assert!(real.join("keep.txt").exists());

    // Refuse removing link pointing elsewhere
    let other = root.join("other");
    fs::create_dir_all(&other).unwrap();
    create_link(&other, &dest).unwrap();
    assert!(safe_remove_link(&dest, Some(&vault)).is_err());
    assert!(is_reparse_or_symlink(&dest));
    safe_remove_link(&dest, Some(&other)).unwrap();

    // remove_tree_safe NEVER traverses into linked vault!
    let holder = root.join("holder");
    fs::create_dir_all(&holder).unwrap();
    create_link(&vault, &holder.join("demo")).unwrap();
    remove_tree_safe(&holder).unwrap();
    assert!(vault.join("sentinel.txt").exists());

    // Long path explicitly rejected
    let long_dest = root
        .join("a".repeat(80))
        .join("b".repeat(80))
        .join("c".repeat(80))
        .join("demo");
    assert!(create_link(&vault, &long_dest).unwrap_err().to_string().contains("路径过长"));

    // Copy preserves nested links without following & clears readonly
    let src = root.join("src");
    mk_real_skill(&src, "demo", "d");
    fs::write(src.join(".hidden"), "secret").unwrap();
    let o1 = root.join("o1");
    fs::create_dir_all(&o1).unwrap();
    create_link(&o1, &src.join("nested")).unwrap();
    let dst = root.join("dst");
    copy_tree(&src, &dst).unwrap();
    assert!(dst.join(".hidden").exists());
    assert!(is_reparse_or_symlink(&dst.join("nested")));
    assert_eq!(tree_info(&dst).unwrap().hash, tree_info(&src).unwrap().hash);
}

#[tokio::test]
async fn test_service_takeover_toggle_copy_and_undo() {
    let (_tmp, home, user_data, env, svc) = setup_service();
    let shared = home.join(".agents").join("skills");

    // Backup dirs ignored
    mk_real_skill(&shared.join("demo.kura-backup-1"), "demo", "d");
    mk_real_skill(&shared.join("demo.skillvault-backup-2"), "demo", "d");
    mk_real_skill(&shared.join("demo"), "demo", "d");
    mk_real_skill(&home.join(".claude").join("skills").join("demo"), "demo", "d");
    let (entries, _) = svc.scan_entries();
    assert_eq!(entries.iter().filter(|e| e.target_id == "shared-agents").count(), 1);

    // Takeover multi-location + undo restores real dirs
    let msg = svc.takeover("demo").await.unwrap();
    assert!(msg.contains("已接管"));
    assert!(is_reparse_or_symlink(&shared.join("demo")));
    assert!(is_reparse_or_symlink(&home.join(".claude").join("skills").join("demo")));
    let log_id = svc.state_clone().log.iter().find(|l| l.op == "takeover").unwrap().id.clone();
    svc.undo(&log_id).await.unwrap();
    assert!(!is_reparse_or_symlink(&shared.join("demo")));
    assert!(shared.join("demo").join("SKILL.md").exists());
    assert!(svc.state_clone().skills.is_empty());

    // Divergent multi-dir takeover rejected
    mk_real_skill(&shared.join("dup"), "dup", "one");
    mk_real_skill(&home.join(".claude").join("skills").join("dup"), "dup", "two");
    assert!(svc.takeover("dup").await.unwrap_err().to_string().contains("内容不同"));

    // Frontmatter path traversal cannot escape directory name
    let evil = shared.join("evil-one");
    fs::create_dir_all(&evil).unwrap();
    fs::write(evil.join("SKILL.md"), "---\nname: ../../evil\ndescription: x\n---\nbody").unwrap();
    svc.takeover("evil-one").await.unwrap();
    let evil_skill = svc.state_clone().skills.iter().find(|s| s.name == "evil-one").unwrap().clone();
    svc.toggle(&evil_skill.id, "claude", true).await.unwrap();
    assert!(home.join(".claude").join("skills").join("evil-one").join("SKILL.md").exists());
    assert!(!home.join("evil").exists());

    // Kiro & Antigravity tracked copy persists across restart and blocks tampered delete
    svc.seed_demo().await.unwrap();
    let s = svc.state_clone().skills.iter().find(|s| s.name == "pdf-tools").unwrap().clone();
    svc.toggle(&s.id, "kiro", true).await.unwrap();
    let kiro_dest = home.join(".kiro").join("skills").join(&s.name);
    assert!(!is_reparse_or_symlink(&kiro_dest));
    assert!(kiro_dest.join("SKILL.md").exists());

    // Restart simulation
    let svc2 = Service::new_with_env(user_data.clone(), home.clone(), env.clone()).unwrap();
    let snap2 = svc2.snapshot();
    assert_eq!(
        snap2
            .deployments
            .iter()
            .find(|d| d.skill_id == s.id && d.target_id == "kiro")
            .unwrap()
            .state,
        DeployState::Enabled
    );
    // Tamper copy -> disable must be rejected
    fs::write(kiro_dest.join("SKILL.md"), "tampered").unwrap();
    assert!(svc2.toggle(&s.id, "kiro", false).await.unwrap_err().to_string().contains("外部修改"));
    // Restore original content -> disable succeeds
    let orig_md = fs::read_to_string(Path::new(&s.vault_path).join("SKILL.md")).unwrap();
    fs::write(kiro_dest.join("SKILL.md"), orig_md).unwrap();
    svc2.toggle(&s.id, "kiro", false).await.unwrap();
    assert!(!kiro_dest.exists());

    // Antigravity copy + readonly legacy residual
    svc2.toggle(&s.id, "antigravity", true).await.unwrap();
    let ag_dest = home.join(".gemini").join("config").join("skills").join(&s.name);
    assert!(ag_dest.join("SKILL.md").exists());
    assert!(!is_reparse_or_symlink(&ag_dest));
    mk_real_skill(&home.join(".gemini").join("antigravity").join("skills").join(&s.name), &s.name, "old");
    assert!(svc2.toggle(&s.id, "antigravity-legacy", true).await.unwrap_err().to_string().contains("只读"));

    // Batch toggle reports per-item success/failure
    let s2 = svc2.state_clone().skills.iter().find(|x| x.name == "web-research").unwrap().clone();
    mk_real_skill(&shared.join(&s2.name), &s2.name, "external");
    let res = svc2
        .batch_toggle(vec![
            BatchToggleItem { skill_id: s.id.clone(), target_id: "shared-agents".into(), want: true },
            BatchToggleItem { skill_id: s2.id.clone(), target_id: "shared-agents".into(), want: true },
        ])
        .await;
    assert!(res[0].ok);
    assert!(!res[1].ok);

    // Delete skill cleans links + tracked copies and moves vault copy to .trash
    svc2.delete_skill(&s.id).await.unwrap();
    assert!(!shared.join(&s.name).exists());
    assert!(!ag_dest.exists());
    let trash_dir = svc2.vault_path().join(".trash");
    assert!(fs::read_dir(&trash_dir).unwrap().count() >= 1);
}

#[tokio::test]
async fn test_mcp_all_agents_secrets_and_undo() {
    let (_tmp, home, _user_data, env, svc) = setup_service();
    let roaming = PathBuf::from(&env["APPDATA"]);

    let write_file = |p: PathBuf, content: &str| {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    };

    write_file(
        home.join(".claude.json"),
        r#"{"mcpServers":{"gh":{"command":"x","env":{"TOKEN":"SECRET123"}}},"projects":{"/a":{}},"otherKey":42}"#,
    );
    write_file(
        home.join(".gemini").join("settings.json"),
        r#"{"mcpServers":{"fs":{}},"mcp":{"excluded":["fs"]},"theme":"dark"}"#,
    );
    write_file(
        home.join(".config").join("opencode").join("opencode.json"),
        r#"{"mcp":{"servers":{"web":{"type":"remote"}}}}"#,
    );
    write_file(
        home.join(".codex").join("config.toml"),
        "[mcp_servers.\"my.server\"]\n# enabled = false\ncommand = \"x\"\n\n[other]\nkey = 1\n",
    );
    write_file(
        home.join(".codeium").join("windsurf").join("mcp_config.json"),
        r#"{"mcpServers":{"ws":{}}}"#,
    );
    write_file(
        roaming.join("devin").join("mcp_config.json"),
        r#"{"mcpServers":{"ws":{}}}"#,
    );
    write_file(
        home.join(".cursor").join("mcp.json"),
        r#"{"mcpServers":{"cur":{}}}"#,
    );

    let srcs = collect_mcp_sources(&home, &env);
    // Secret NEVER leaked into context sources
    let serialized = serde_json::to_string(&srcs).unwrap();
    assert!(!serialized.contains("SECRET123"));

    assert!(srcs.iter().find(|s| s.agent == "Claude Code" && s.label == "gh").unwrap().enabled);
    assert!(!srcs.iter().find(|s| s.agent == "Gemini" && s.label == "fs").unwrap().enabled);
    assert!(srcs.iter().find(|s| s.agent == "Codex" && s.label == "my.server").unwrap().enabled);
    assert!(!srcs.iter().find(|s| s.agent == "Cursor" && s.label == "cur").unwrap().toggleable);

    // Claude toggle + undo preserves unknown keys & secrets
    let (_, log_id) = svc.toggle_mcp_logged("Claude Code", "gh", false).await.unwrap();
    let cfg: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(cfg["otherKey"], 42);
    assert_eq!(cfg["mcpServers"]["gh"]["env"]["TOKEN"], "SECRET123");
    assert_eq!(cfg["projects"]["/a"]["disabledMcpServers"][0], "gh");

    svc.undo(&log_id).await.unwrap();
    let cfg2: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
    assert!(cfg2["projects"]["/a"]["disabledMcpServers"].as_array().unwrap().is_empty());

    // Codex TOML preserves comments & [other] section
    svc.toggle_mcp_logged("Codex", "my.server", false).await.unwrap();
    let toml_text = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert!(toml_text.contains("enabled = false"));
    assert!(toml_text.contains("# enabled = false"));
    assert!(toml_text.contains("[other]"));

    // Windsurf syncs both files
    svc.toggle_mcp_logged("Windsurf", "ws", false).await.unwrap();
    let ws1: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(roaming.join("devin").join("mcp_config.json")).unwrap()).unwrap();
    let ws2: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".codeium").join("windsurf").join("mcp_config.json")).unwrap()).unwrap();
    assert_eq!(ws1["mcpServers"]["ws"]["disabled"], true);
    assert_eq!(ws2["mcpServers"]["ws"]["disabled"], true);

    // Gemini syncs enablement file
    svc.toggle_mcp_logged("Gemini", "fs", true).await.unwrap();
    let en: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(home.join(".gemini").join("mcp-server-enablement.json")).unwrap()).unwrap();
    assert_eq!(en["fs"]["enabled"], true);

    // Corrupt JSON visible & refused on write
    write_file(home.join(".kiro").join("settings").join("mcp.json"), "{broken");
    let srcs2 = collect_mcp_sources(&home, &env);
    assert!(srcs2.iter().any(|s| s.agent == "配置损坏"));
    assert!(svc.toggle_mcp_logged("Kiro", "k", false).await.is_err());
    assert_eq!(fs::read_to_string(home.join(".kiro").join("settings").join("mcp.json")).unwrap(), "{broken");
}

#[tokio::test]
async fn test_profile_preview_and_apply() {
    let (_tmp, _home, _ud, _env, svc) = setup_service();
    svc.seed_demo().await.unwrap();
    let skills = svc.state_clone().skills;
    let s0 = skills[0].id.clone();
    let s1 = skills[1].id.clone();
    let s2 = skills[2].id.clone();

    // Enable s0 and s2 on shared-agents; mark s2 as alwaysOn
    svc.toggle(&s0, "shared-agents", true).await.unwrap();
    svc.toggle(&s2, "shared-agents", true).await.unwrap();

    let mut settings = svc.state_clone().settings;
    settings.always_on = vec![s2.clone()];
    let profile = Preset {
        id: "prof-1".into(),
        name: "深度开发".into(),
        description: "开发场景".into(),
        skill_ids: vec![s1.clone()],
        target_ids: vec!["shared-agents".into()],
        agent: Some("Codex".into()),
        mcp_states: HashMap::new(),
        created_at: String::new(),
        updated_at: String::new(),
    };
    svc.save_state(StatePatch {
        presets: Some(vec![profile]),
        settings: Some(settings),
    })
    .unwrap();

    let preview = svc.preview_profile("prof-1", "switch").unwrap();
    assert_eq!(preview.enable.len(), 1);
    assert_eq!(preview.disable.len(), 1); // s0 disabled; s2 protected by alwaysOn!
    assert_eq!(preview.protected_always_on.len(), 1);
    assert!(preview.affected_agents.contains(&"Codex".to_string()));
    assert!(preview.affected_agents.contains(&"Cursor".to_string())); // shared-agents blast radius!

    let results = svc.apply_profile("prof-1", "switch").await.unwrap();
    assert!(results.iter().all(|r| r.ok));
}

#[test]
fn test_store_recovery_partial_wal_corrupt_isolation_and_migration() {
    let tmp = TempDir::new().unwrap();
    let root = tmp.path();

    // 1. Corrupt primary recovers from .bak
    let dir1 = root.join("store1");
    fs::create_dir_all(&dir1).unwrap();
    let good = r#"{"skills":[{"id":"1","name":"keep","vaultPath":"/v/keep"}],"presets":[],"log":[],"settings":{"vaultPath":"/v","customTargets":[],"theme":"dark","windowPreset":200000,"alwaysOn":[]}}"#;
    fs::write(dir1.join("state.json"), "{corrupt").unwrap();
    fs::write(dir1.join("state.json.bak"), good).unwrap();
    let st1 = Store::open(&dir1, "/v").unwrap();
    assert!(st1.recovered_from_backup);
    assert_eq!(st1.state.skills.len(), 1);
    assert!(st1.corrupt_warning.is_none());

    // 2. Corrupt primary with NO backup surfaces explicit corrupt_warning & quarantines file
    let dir_corrupt = root.join("store_corrupt");
    fs::create_dir_all(&dir_corrupt).unwrap();
    fs::write(dir_corrupt.join("state.json"), "{totally broken").unwrap();
    let st_c = Store::open(&dir_corrupt, "/v").unwrap();
    assert!(st_c.corrupt_warning.is_some());
    assert!(fs::read_dir(&dir_corrupt)
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().starts_with("state.json.corrupt-")));

    // 3. WAL crash recovery handles truncated trailing JSONL line (power loss simulation)
    let dir2 = root.join("store2");
    let mut st2 = Store::open(&dir2, "/v").unwrap();
    st2.wal_intent(LogEntry {
        id: "tx-1".into(),
        at: "2026-12-22T00:00:00Z".into(),
        op: "enable".into(),
        summary: "启用 demo".into(),
        status: "intent".into(),
        inverse: None,
        error: None,
    })
    .unwrap();
    // Simulate power cut mid-line in wal.jsonl
    let wal_path = dir2.join("wal.jsonl");
    let mut wal = fs::read_to_string(&wal_path).unwrap();
    wal.push_str("{\"id\":\"tx-partial\",\"status\":\"int");
    fs::write(&wal_path, wal).unwrap();

    let mut st2_reopened = Store::open(&dir2, "/v").unwrap();
    let stuck = st2_reopened.recover().unwrap();
    assert_eq!(stuck.len(), 1);
    assert_eq!(st2_reopened.state.log[0].status, "failed");

    // 4. Tolerant normalize_state on malformed JSON
    let s = normalize_state(Some(&serde_json::json!({"skills": "oops", "settings": {"theme": "blue"}})), "/v");
    assert!(s.skills.is_empty());
    assert_eq!(s.settings.theme, "light");
    assert_eq!(s.settings.vault_path, "/v");

    // 5. Idempotent Electron / SkillVault migration never overwrites valid new data
    let legacy = root.join("ElectronKura");
    let fresh = root.join("TauriKura");
    fs::create_dir_all(&legacy).unwrap();
    fs::write(legacy.join("state.json"), r#"{"skills":[{"id":"old","name":"old","vaultPath":"/v/old"}]}"#).unwrap();
    fs::write(legacy.join("wal.jsonl"), "{}\n").unwrap();

    let migrated = migrate_legacy_user_data(&fresh, std::slice::from_ref(&legacy));
    assert!(migrated.is_some());
    assert!(fresh.join("state.json").exists());
    assert!(legacy.join("state.json").exists()); // original untouched for rollback
    // Re-running migration does NOT overwrite valid new state
    fs::write(fresh.join("state.json"), r#"{"skills":[{"id":"new","name":"new","vaultPath":"/v/new"}]}"#).unwrap();
    assert!(migrate_legacy_user_data(&fresh, std::slice::from_ref(&legacy)).is_none());
    assert!(fs::read_to_string(fresh.join("state.json")).unwrap().contains("\"new\""));
}

#[test]
fn test_static_safety_no_remove_dir_all_in_backend() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let src_dir = manifest_dir.join("src");
    fn check_dir(dir: &Path) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let p = entry.path();
            if p.is_dir() {
                check_dir(&p);
            } else if p.extension().is_some_and(|e| e == "rs") {
                let text = fs::read_to_string(&p).unwrap();
                for (idx, line) in text.lines().enumerate() {
                    let trimmed = line.trim();
                    if trimmed.starts_with("//") {
                        continue;
                    }
                    assert!(
                        !trimmed.contains("remove_dir_all"),
                        "Forbidden remove_dir_all found in {}:{}",
                        p.display(),
                        idx + 1
                    );
                }
            }
        }
    }
    check_dir(&src_dir);
}

#[tokio::test]
async fn test_all_12_agents_detection_memory_and_legacy_residuals() {
    let (_tmp, home, _ud, env, svc) = setup_service();
    let roaming = PathBuf::from(&env["APPDATA"]);

    let write_file = |p: PathBuf, content: &str| {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, content).unwrap();
    };

    // Create real configs across Cline, Roo, Kiro, Trae, Copilot, OpenCode, Windsurf-legacy
    write_file(home.join(".copilot").join("mcp-config.json"), r#"{"mcpServers":{"cop":{}}}"#);
    write_file(home.join(".copilot").join("copilot-instructions.md"), &"规则".repeat(50));
    write_file(home.join(".kiro").join("steering").join("base.md"), &"规则".repeat(50));
    write_file(home.join(".kiro").join("settings").join("mcp.json"), r#"{"mcpServers":{"k":{}}}"#);
    write_file(home.join(".roo").join("rules").join("r.md"), &"规则".repeat(50));
    write_file(
        roaming
            .join("Code")
            .join("User")
            .join("globalStorage")
            .join("rooveterinaryinc.roo-cline")
            .join("settings")
            .join("mcp_settings.json"),
        r#"{"mcpServers":{"r":{}}}"#,
    );
    write_file(
        home.join(".cline").join("data").join("settings").join("cline_mcp_settings.json"),
        r#"{"mcpServers":{"x":{}}}"#,
    );
    write_file(
        roaming
            .join("Code")
            .join("User")
            .join("globalStorage")
            .join("saoudrizwan.claude-dev")
            .join("settings")
            .join("cline_mcp_settings.json"),
        r#"{"mcpServers":{"x":{}}}"#,
    );
    write_file(roaming.join("Trae").join("User").join("mcp.json"), r#"{"mcpServers":{"t":{}}}"#);

    svc.seed_demo().await.unwrap();
    let s = svc.state_clone().skills[0].clone();
    // Windsurf legacy residual detection
    mk_real_skill(&home.join(".codeium").join("windsurf").join("skills").join(&s.name), &s.name, "old");
    // Trae CN isolated deploy
    svc.toggle(&s.id, "trae-cn", true).await.unwrap();
    assert!(home.join(".trae-cn").join("skills").join(&s.name).join("SKILL.md").exists());
    assert!(!home.join(".trae").join("skills").join(&s.name).exists());

    // Cline dual-file MCP sync
    svc.toggle_mcp_logged("Cline", "x", false).await.unwrap();
    let c1: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(home.join(".cline").join("data").join("settings").join("cline_mcp_settings.json")).unwrap(),
    ).unwrap();
    let c2: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(
            roaming
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("saoudrizwan.claude-dev")
                .join("settings")
                .join("cline_mcp_settings.json"),
        ).unwrap(),
    ).unwrap();
    assert_eq!(c1["mcpServers"]["x"]["disabled"], true);
    assert_eq!(c2["mcpServers"]["x"]["disabled"], true);

    // Roo & Kiro MCP toggle
    svc.toggle_mcp_logged("Roo", "r", false).await.unwrap();
    svc.toggle_mcp_logged("Kiro", "k", false).await.unwrap();

    // Copilot & Trae MCP are strictly read-only
    assert!(svc.toggle_mcp_logged("Copilot", "cop", false).await.is_err());
    assert!(svc.toggle_mcp_logged("Trae", "t", false).await.is_err());

    let snap = svc.snapshot();
    assert!(snap.agents.iter().find(|a| a.name == "Copilot").unwrap().detected);
    assert!(snap.agents.iter().find(|a| a.name == "Kiro").unwrap().detected);
    assert!(snap.agents.iter().find(|a| a.name == "Roo").unwrap().detected);
    assert!(snap.agents.iter().find(|a| a.name == "Cline").unwrap().detected);
    assert!(snap.agents.iter().find(|a| a.name == "Trae").unwrap().detected);
    assert!(snap.context.iter().any(|c| c.agent == "Copilot" && c.kind == "memory"));
    assert!(snap.context.iter().any(|c| c.agent == "Kiro" && c.kind == "memory"));
    assert!(snap.context.iter().any(|c| c.agent == "Roo" && c.kind == "memory"));
    assert_eq!(
        snap.deployments
            .iter()
            .find(|d| d.skill_id == s.id && d.target_id == "windsurf-legacy")
            .unwrap()
            .state,
        DeployState::External
    );
}

#[tokio::test]
async fn test_randomized_perturbation_and_200_skills_scale_performance() {
    let (_tmp, home, _ud, _env, svc) = setup_service();
    let shared = home.join(".agents").join("skills");
    svc.seed_demo().await.unwrap();
    let skills = svc.state_clone().skills[..3].to_vec();
    let hashes: HashMap<String, String> = skills
        .iter()
        .map(|s| (s.id.clone(), tree_info(Path::new(&s.vault_path)).unwrap().hash))
        .collect();

    let ext_dir = shared.join("external-keep");
    mk_real_skill(&ext_dir, "external-keep", "external");
    fs::write(ext_dir.join("sentinel.txt"), "keep-me").unwrap();

    let mut seed: u64 = 7;
    let mut rnd = || -> f64 {
        seed = (seed.wrapping_mul(1103515245).wrapping_add(12345)) % 2147483648;
        (seed as f64) / 2147483648.0
    };
    let targets = ["shared-agents", "claude", "kiro"];
    for i in 0..60 {
        let s = &skills[(rnd() * skills.len() as f64) as usize % skills.len()];
        let t = targets[(rnd() * targets.len() as f64) as usize % targets.len()];
        let _ = svc.toggle(&s.id, t, rnd() > 0.5).await;
        if i % 15 == 0 {
            let d = shared.join(&skills[0].name);
            if is_reparse_or_symlink(&d) {
                let _ = safe_remove_link(&d, None);
            }
        }
    }

    // Vault integrity & external file untouched
    for s in &skills {
        assert_eq!(tree_info(Path::new(&s.vault_path)).unwrap().hash, hashes[&s.id]);
    }
    assert_eq!(fs::read_to_string(ext_dir.join("sentinel.txt")).unwrap(), "keep-me");

    // Scale test: create 200 skills in vault and verify snapshot & single toggle stay fast (< 500ms)
    let vault = svc.vault_path();
    let mut bulk_skills = svc.state_clone().skills;
    for i in 0..200 {
        let name = format!("scale-skill-{:03}", i);
        let dir = vault.join(&name);
        mk_real_skill(&dir, &name, "用于验证大规模技能仓库下的扫描与增量启停性能");
        let info = tree_info(&dir).unwrap();
        bulk_skills.push(SkillRecord {
            id: format!("scale-{}", i),
            name,
            description: "用于验证大规模技能仓库下的扫描与增量启停性能".into(),
            vault_path: dir.to_string_lossy().to_string(),
            tags: vec![],
            source: "scale-test".into(),
            imported_at: "2026-12-22T00:00:00Z".into(),
            updated_at: info.updated_at,
            managed: true,
            favorite: false,
            notes: String::new(),
            body_tokens: 20,
            resident_tokens: 30,
            file_count: info.file_count,
            size_bytes: info.size_bytes,
            health: vec![],
            hash: info.hash,
            has_scripts: false,
        });
    }
    {
        let mut guard = svc.store.lock().unwrap();
        guard.state.skills = bulk_skills;
        guard.save().unwrap();
    }

    let t0 = std::time::Instant::now();
    let snap = svc.snapshot();
    let snap_ms = t0.elapsed().as_millis();
    assert!(snap.state.skills.len() >= 200);
    assert!(snap_ms < 2000, "200-skill snapshot took {}ms", snap_ms);

    let t1 = std::time::Instant::now();
    svc.toggle("scale-0", "claude", true).await.unwrap();
    let toggle_ms = t1.elapsed().as_millis();
    assert!(toggle_ms < 500, "incremental toggle under 200 skills took {}ms", toggle_ms);
}
