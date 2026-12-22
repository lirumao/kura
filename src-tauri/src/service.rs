use crate::agents::{
    AGENTS, agent_scans, agent_timing, collect_mcp_sources, collect_memory_sources,
    collect_subagent_sources, detect_agents, known_targets, toggle_mcp,
};
use crate::context::{estimate_tokens, parse_skill_md, resident_tokens};
use crate::domain::{
    AppState, BACKUP_SUFFIX, BatchItemResult, BatchToggleItem, Conflict, ConflictLocationDiff,
    ContextSource, DeployState, Deployment, DiscoveredGroup, DiskEntry, EntryKind, InverseOp,
    KuraError, LogEntry, PlanAction, ProfileChangeItem, ProfileDiffPreview, Result,
    SkillDetail, SkillMetaPatch, SkillRecord, Snapshot, StatePatch, Target,
};
use crate::filesystem::{
    copy_tree, create_link, deployment_state, is_backup_name, is_inside, is_reparse_or_symlink,
    normalize_path, plan_toggle, preset_diff, read_link_resolved, remove_tree_safe, retry_io,
    safe_remove_link, same_path, tree_info, validate_skill_name,
};
use crate::migration::{legacy_user_data_candidates, migrate_legacy_user_data, resolve_default_vault};
use crate::storage::Store;
use crate::transaction::ScopeLocker;
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct Service {
    pub store: Mutex<Store>,
    pub home: PathBuf,
    pub env: HashMap<String, String>,
    pub user_data: PathBuf,
    pub migrated_from: Option<String>,
    pub locker: ScopeLocker,
}

impl Service {
    pub fn new(user_data: PathBuf) -> Result<Self> {
        let env: HashMap<String, String> = std::env::vars().collect();
        let home = env
            .get("KURA_HOME")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        Self::new_with_env(user_data, home, env)
    }

    pub fn new_with_env(
        user_data: PathBuf,
        home: PathBuf,
        env: HashMap<String, String>,
    ) -> Result<Self> {
        let legacy_candidates = legacy_user_data_candidates(&home, &env);
        let migrated_from = migrate_legacy_user_data(&user_data, &legacy_candidates);
        let default_vault = resolve_default_vault(&home, &env);
        let mut store = Store::open(&user_data, &default_vault.to_string_lossy())?;
        let _ = store.recover();
        Ok(Self {
            store: Mutex::new(store),
            home,
            env,
            user_data,
            migrated_from,
            locker: ScopeLocker::new(),
        })
    }

    pub fn targets(&self) -> Vec<Target> {
        let mut out = known_targets(&self.home, &self.env);
        let guard = self.store.lock().unwrap();
        out.extend(guard.state.settings.custom_targets.clone());
        out
    }

    pub fn vault_path(&self) -> PathBuf {
        let guard = self.store.lock().unwrap();
        PathBuf::from(&guard.state.settings.vault_path)
    }

    pub fn state_clone(&self) -> AppState {
        self.store.lock().unwrap().state.clone()
    }

    fn tracked_copies_snapshot(&self) -> HashMap<String, String> {
        self.store.lock().unwrap().state.tracked_copies.clone()
    }

    fn set_tracked(state: &mut AppState, p: &Path, hash: Option<String>) {
        let key = normalize_path(&p.to_string_lossy());
        if let Some(h) = hash {
            state.tracked_copies.insert(key, h);
        } else {
            state.tracked_copies.remove(&key);
        }
    }

    /// Scan a specific subset of targets (for incremental reconciliation) or all targets.
    pub fn scan_targets(&self, targets: &[Target]) -> (Vec<DiskEntry>, Vec<String>) {
        let tracked = self.tracked_copies_snapshot();
        let mut entries = Vec::new();
        let mut warnings = Vec::new();

        for t in targets {
            let tpath = Path::new(&t.path);
            let rd = match fs::read_dir(tpath) {
                Ok(r) => r,
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        warnings.push(format!(
                            "{} 目录读取失败（{}），状态可能不准",
                            t.label, e
                        ));
                    }
                    continue;
                }
            };

            for item in rd.flatten() {
                let name = item.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || is_backup_name(&name) {
                    continue;
                }
                let p = item.path();
                let Ok(meta) = fs::symlink_metadata(&p) else {
                    continue;
                };
                let mut kind = EntryKind::Real;
                let mut link_target: Option<String> = None;

                if is_reparse_or_symlink(&p) {
                    if let Some(resolved) = read_link_resolved(&p) {
                        kind = if fs::symlink_metadata(&resolved).is_ok() {
                            EntryKind::Link
                        } else {
                            EntryKind::BrokenLink
                        };
                        link_target = Some(resolved.to_string_lossy().to_string());
                    } else {
                        kind = EntryKind::BrokenLink;
                    }
                } else if !meta.is_dir() {
                    kind = EntryKind::File;
                } else if tracked.contains_key(&normalize_path(&p.to_string_lossy())) {
                    kind = EntryKind::Copy;
                }

                let mut description = None;
                let mut tokens = None;
                if kind != EntryKind::File && kind != EntryKind::BrokenLink {
                    if let Ok(md) = fs::read_to_string(p.join("SKILL.md")) {
                        if !md.is_empty() {
                            let parsed = parse_skill_md(&md, &name);
                            tokens = Some(resident_tokens(&parsed.name, &parsed.description));
                            description = Some(parsed.description);
                        }
                    }
                }

                let updated_at = meta.modified().ok().map(|m| {
                    let dt: DateTime<Utc> = m.into();
                    dt.to_rfc3339()
                });

                entries.push(DiskEntry {
                    target_id: t.id.clone(),
                    name,
                    path: p.to_string_lossy().to_string(),
                    kind,
                    link_target,
                    description,
                    resident_tokens: tokens,
                    updated_at,
                });
            }
        }
        (entries, warnings)
    }

    pub fn scan_entries(&self) -> (Vec<DiskEntry>, Vec<String>) {
        let targets = self.targets();
        self.scan_targets(&targets)
    }

    pub fn detect_conflicts(entries: &[DiskEntry], skills: &[SkillRecord]) -> Vec<Conflict> {
        let mut out = Vec::new();
        let mut by_name: HashMap<String, Vec<&DiskEntry>> = HashMap::new();
        for e in entries {
            by_name.entry(e.name.to_lowercase()).or_default().push(e);
        }
        let mut keys: Vec<String> = by_name.keys().cloned().collect();
        keys.sort();
        for name in keys {
            let list = &by_name[&name];
            let reals: Vec<&&DiskEntry> = list.iter().filter(|e| e.kind == EntryKind::Real).collect();
            if reals.len() > 1 {
                out.push(Conflict {
                    name: name.clone(),
                    kind: "duplicate-real".into(),
                    detail: format!("{} 处真实目录同名，可能重复加载占双份上下文", reals.len()),
                    paths: reals.iter().map(|e| e.path.clone()).collect(),
                });
            }
            let brokens: Vec<&&DiskEntry> = list
                .iter()
                .filter(|e| e.kind == EntryKind::BrokenLink)
                .collect();
            if !brokens.is_empty() {
                out.push(Conflict {
                    name: name.clone(),
                    kind: "broken-link".into(),
                    detail: "存在失效链接".into(),
                    paths: brokens.iter().map(|e| e.path.clone()).collect(),
                });
            }
        }
        let mut skill_names: HashMap<String, usize> = HashMap::new();
        for s in skills {
            *skill_names.entry(s.name.to_lowercase()).or_insert(0) += 1;
        }
        for (name, n) in skill_names {
            if n > 1 {
                out.push(Conflict {
                    name,
                    kind: "vault-duplicate".into(),
                    detail: format!("仓库内 {} 个同名 skill", n),
                    paths: vec![],
                });
            }
        }
        out
    }

    pub fn context_sources(&self, entries: &[DiskEntry], skills: &[SkillRecord]) -> Vec<ContextSource> {
        let mut out = Vec::new();
        for &agent in AGENTS {
            out.push(ContextSource {
                id: format!("baseline-{}", agent),
                kind: "baseline".into(),
                agent: agent.into(),
                label: "系统基线".into(),
                nominal_tokens: 3000,
                resident_tokens: 3000,
                enabled: true,
                toggleable: false,
                estimated: true,
                note: Some("估算值，随 Agent 系统提示词变化".into()),
                path: None,
                server_name: None,
                target_id: None,
                skill_id: None,
                entry_kind: None,
            });
            let mut seen = HashSet::new();
            for &tid in agent_scans(agent) {
                for e in entries.iter().filter(|x| {
                    x.target_id == tid
                        && x.kind != EntryKind::BrokenLink
                        && x.kind != EntryKind::File
                }) {
                    let key = e.name.to_lowercase();
                    let dup = !seen.insert(key.clone());
                    let matched_skill = skills
                        .iter()
                        .find(|s| s.name.to_lowercase() == key);
                    let toggleable = matched_skill.is_some_and(|s| s.managed)
                        && matches!(e.kind, EntryKind::Link | EntryKind::Copy);
                    let tok = e.resident_tokens.unwrap_or(0);
                    out.push(ContextSource {
                        id: format!("skill-{}-{}-{}", agent, tid, key),
                        kind: "skill".into(),
                        agent: agent.into(),
                        label: if dup {
                            format!("{}（重复加载）", e.name)
                        } else {
                            e.name.clone()
                        },
                        nominal_tokens: tok,
                        resident_tokens: tok,
                        enabled: true,
                        toggleable,
                        estimated: true,
                        note: None,
                        path: Some(e.path.clone()),
                        server_name: None,
                        target_id: Some(tid.into()),
                        skill_id: matched_skill.map(|s| s.id.clone()),
                        entry_kind: Some(e.kind.clone()),
                    });
                }
            }
        }
        out.extend(collect_memory_sources(&self.home, &self.env));
        out.extend(collect_subagent_sources(&self.home, &self.env));
        out.extend(collect_mcp_sources(&self.home, &self.env));
        out
    }

    pub fn snapshot(&self) -> Snapshot {
        let targets = self.targets();
        let (entries, warnings) = self.scan_targets(&targets);
        let (state, recovered, corrupt_warning) = {
            let guard = self.store.lock().unwrap();
            (
                guard.state.clone(),
                guard.recovered_from_backup,
                guard.corrupt_warning.clone(),
            )
        };
        let deployments: Vec<Deployment> = state
            .skills
            .iter()
            .flat_map(|s| {
                targets.iter().map(|t| {
                    let entry = entries
                        .iter()
                        .find(|e| e.target_id == t.id && e.name.eq_ignore_ascii_case(&s.name));
                    let dest = Path::new(&t.path).join(&s.name);
                    let tracked = state
                        .tracked_copies
                        .get(&normalize_path(&dest.to_string_lossy()))
                        .map(String::as_str);
                    deployment_state(s, t, entry, tracked)
                })
            })
            .collect();

        let conflicts = Self::detect_conflicts(&entries, &state.skills);
        let context = self.context_sources(&entries, &state.skills);
        let agents = detect_agents(&self.home, &self.env, state.settings.window_preset);

        Snapshot {
            state,
            targets,
            agents,
            entries,
            deployments,
            warnings,
            conflicts,
            context,
            recovered_from_backup: recovered,
            migrated_from: self.migrated_from.clone(),
            corrupt_warning,
        }
    }

    fn read_skill_dir(dir: &Path, source: &str, managed: bool) -> Result<Option<SkillRecord>> {
        let md = match fs::read_to_string(dir.join("SKILL.md")) {
            Ok(m) if !m.is_empty() => m,
            _ => return Ok(None),
        };
        let dir_name = dir
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let parsed = parse_skill_md(&md, &dir_name);
        let info = tree_info(dir)?;
        let mut health = parsed.health;
        if !info.nested_links.is_empty() {
            health.push(format!("含嵌套链接 {} 个（不跟随）", info.nested_links.len()));
        }
        // Deploy name is ALWAYS directory basename (frontmatter name is untrusted & may contain ../)
        Ok(Some(SkillRecord {
            id: uuid::Uuid::new_v4().to_string(),
            name: dir_name,
            description: parsed.description.clone(),
            vault_path: dir.to_string_lossy().to_string(),
            tags: Vec::new(),
            source: if source.is_empty() {
                "未知".to_string()
            } else {
                source.to_string()
            },
            imported_at: Utc::now().to_rfc3339(),
            updated_at: info.updated_at,
            managed,
            favorite: false,
            notes: String::new(),
            body_tokens: estimate_tokens(&parsed.body),
            resident_tokens: resident_tokens(&parsed.name, &parsed.description),
            file_count: info.file_count,
            size_bytes: info.size_bytes,
            health,
            hash: info.hash,
            has_scripts: info.has_scripts,
        }))
    }

    pub fn discover(&self) -> Vec<DiscoveredGroup> {
        let (entries, _) = self.scan_entries();
        let known_names: HashSet<String> = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .skills
                .iter()
                .map(|s| s.name.to_lowercase())
                .collect()
        };

        let mut groups: HashMap<String, DiscoveredGroup> = HashMap::new();
        for e in entries {
            let k = e.name.to_lowercase();
            let g = groups.entry(k.clone()).or_insert_with(|| DiscoveredGroup {
                name: e.name.clone(),
                description: e.description.clone().unwrap_or_default(),
                tokens: e.resident_tokens.unwrap_or(0),
                locations: Vec::new(),
                known: known_names.contains(&k),
                has_content_conflict: false,
            });
            if g.description.is_empty() {
                if let Some(d) = &e.description {
                    g.description = d.clone();
                }
            }
            if g.tokens == 0 {
                g.tokens = e.resident_tokens.unwrap_or(0);
            }
            g.locations.push(e);
        }

        let mut list: Vec<DiscoveredGroup> = groups.into_values().collect();
        for g in &mut list {
            let reals: Vec<&DiskEntry> = g
                .locations
                .iter()
                .filter(|l| l.kind == EntryKind::Real)
                .collect();
            if reals.len() > 1 {
                let mut hashes = HashSet::new();
                for r in reals {
                    if let Ok(info) = tree_info(Path::new(&r.path)) {
                        hashes.insert(info.hash);
                    }
                }
                if hashes.len() > 1 {
                    g.has_content_conflict = true;
                }
            }
        }
        list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        list
    }

    pub async fn takeover(&self, name: &str) -> Result<String> {
        let _guards = self
            .locker
            .acquire_scopes(vec![format!("skill:{}", name.to_lowercase()), "vault".into()])
            .await;
        self.takeover_inner(name)
    }

    fn takeover_inner(&self, name: &str) -> Result<String> {
        let (all_entries, _) = self.scan_entries();
        let entries: Vec<DiskEntry> = all_entries
            .into_iter()
            .filter(|e| e.name.eq_ignore_ascii_case(name) && e.kind == EntryKind::Real)
            .collect();
        if entries.is_empty() {
            return Err(KuraError::Message(
                "未找到可接管的真实目录（可能已是链接）".into(),
            ));
        }
        {
            let guard = self.store.lock().unwrap();
            if guard
                .state
                .skills
                .iter()
                .any(|s| s.name.eq_ignore_ascii_case(name))
            {
                return Err(KuraError::Message("仓库已有同名 skill，拒绝静默覆盖".into()));
            }
        }
        if let Some(err) = validate_skill_name(name) {
            return Err(KuraError::Message(err));
        }
        let src = PathBuf::from(&entries[0].path);
        if !src.join("SKILL.md").exists() {
            return Err(KuraError::Message(
                "该目录没有 SKILL.md，不是 skill，未接管".into(),
            ));
        }
        let src_info = tree_info(&src)?;
        for e in &entries[1..] {
            let info = tree_info(Path::new(&e.path))?;
            if info.hash != src_info.hash {
                let paths = entries
                    .iter()
                    .map(|x| x.path.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ");
                return Err(KuraError::Message(format!(
                    "多处同名但内容不同（{}），请先手动确认保留哪份",
                    paths
                )));
            }
        }
        for rel in &src_info.nested_links {
            let link_p = src.join(rel);
            if let Some(resolved) = read_link_resolved(&link_p) {
                if !is_inside(&resolved, &src) {
                    return Err(KuraError::Message(format!(
                        "skill 内含指向外部的链接（{}），为安全已中止接管",
                        rel
                    )));
                }
            }
        }

        let vault = self.vault_path();
        for t in self.targets() {
            if is_inside(&vault, Path::new(&t.path)) {
                return Err(KuraError::Message(
                    "仓库位于 Agent 扫描路径内，请在设置中更换仓库位置".into(),
                ));
            }
        }
        let vault_dir = vault.join(name);
        if fs::symlink_metadata(&vault_dir).is_ok() {
            return Err(KuraError::Message(format!(
                "仓库中已有同名目录（可能上次接管中断），请先处理：{}",
                vault_dir.display()
            )));
        }

        let log_id = uuid::Uuid::new_v4().to_string();
        let log = LogEntry {
            id: log_id.clone(),
            at: Utc::now().to_rfc3339(),
            op: "takeover".into(),
            summary: format!("接管 {} 到仓库", name),
            status: "intent".into(),
            inverse: Some(Vec::new()),
            error: None,
        };
        {
            self.store.lock().unwrap().wal_intent(log)?;
        }

        let tmp = PathBuf::from(format!(
            "{}.tmp-{}",
            vault_dir.display(),
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ));
        let mut done_entries: Vec<(DiskEntry, PathBuf)> = Vec::new();
        let mut vault_created = false;
        let targets = self.targets();

        let res: Result<String> = (|| {
            fs::create_dir_all(&vault)?;
            copy_tree(&src, &tmp)?;
            let a = tree_info(&src)?;
            let b = tree_info(&tmp)?;
            if a.hash != b.hash {
                return Err(KuraError::Message(
                    "复制校验失败（哈希不一致），已中止，原目录未动".into(),
                ));
            }
            retry_io(|| fs::rename(&tmp, &vault_dir))?;
            vault_created = true;

            let mut inverse: Vec<InverseOp> = Vec::new();
            for e in &entries {
                let target_policy_copy = targets
                    .iter()
                    .find(|t| t.id == e.target_id)
                    .and_then(|t| t.link_policy.as_deref())
                    == Some("copy");
                let backup = PathBuf::from(format!(
                    "{}{}-{}-{}",
                    e.path,
                    BACKUP_SUFFIX,
                    Utc::now().timestamp_millis(),
                    &uuid::Uuid::new_v4().simple().to_string()[..6]
                ));
                let ep = PathBuf::from(&e.path);
                retry_io(|| fs::rename(&ep, &backup))?;
                inverse.push(InverseOp::RestoreDir {
                    from: backup.to_string_lossy().to_string(),
                    to: e.path.clone(),
                    target: Some(vault_dir.to_string_lossy().to_string()),
                });

                if target_policy_copy {
                    if let Err(err2) = copy_tree(&vault_dir, &ep) {
                        let _ = fs::rename(&backup, &ep);
                        return Err(err2);
                    }
                    let mut guard = self.store.lock().unwrap();
                    Self::set_tracked(&mut guard.state, &ep, Some(a.hash.clone()));
                    inverse.insert(
                        0,
                        InverseOp::RemoveCopy {
                            path: e.path.clone(),
                            hash: Some(a.hash.clone()),
                        },
                    );
                } else {
                    if let Err(err2) = create_link(&vault_dir, &ep) {
                        let _ = fs::rename(&backup, &ep);
                        return Err(err2);
                    }
                    inverse.insert(
                        0,
                        InverseOp::RemoveLink {
                            path: e.path.clone(),
                            target: Some(vault_dir.to_string_lossy().to_string()),
                        },
                    );
                }

                done_entries.push((e.clone(), backup));
                {
                    let mut guard = self.store.lock().unwrap();
                    if let Some(l) = guard.state.log.iter_mut().find(|x| x.id == log_id) {
                        l.inverse = Some(inverse.clone());
                    }
                    guard.save()?;
                }
                let check = fs::read_to_string(ep.join("SKILL.md")).unwrap_or_default();
                if check.is_empty() {
                    return Err(KuraError::Message("回链验证失败".into()));
                }
            }

            let rec = Self::read_skill_dir(&vault_dir, &src.to_string_lossy(), true)?
                .ok_or_else(|| KuraError::Message("仓库副本读取失败".into()))?;
            let mut guard = self.store.lock().unwrap();
            guard.state.skills.push(rec);
            if let Some(l) = guard.state.log.iter_mut().find(|x| x.id == log_id) {
                l.inverse = Some(inverse);
            }
            guard.wal_done(&log_id, "done", None)?;
            Ok(format!("已接管 {}（原目录保留为 {} 备份）", name, BACKUP_SUFFIX))
        })();

        if let Err(ref err) = res {
            for (d, backup) in done_entries.into_iter().rev() {
                let dp = Path::new(&d.path);
                if is_reparse_or_symlink(dp) {
                    let _ = safe_remove_link(dp, Some(&vault_dir));
                } else {
                    let _ = remove_tree_safe(dp);
                }
                let _ = fs::rename(&backup, dp);
            }
            let _ = remove_tree_safe(&tmp);
            if vault_created {
                let _ = remove_tree_safe(&vault_dir);
            }
            let _ = self
                .store
                .lock()
                .unwrap()
                .wal_done(&log_id, "failed", Some(err.to_string()));
        }
        res
    }

    pub async fn index_only(&self, name: &str) -> Result<String> {
        let _guards = self
            .locker
            .acquire_scopes(vec![format!("skill:{}", name.to_lowercase())])
            .await;
        let (all_entries, _) = self.scan_entries();
        let entry = all_entries
            .into_iter()
            .find(|e| e.name.eq_ignore_ascii_case(name))
            .ok_or_else(|| KuraError::Message("未找到".into()))?;
        {
            let guard = self.store.lock().unwrap();
            if guard
                .state
                .skills
                .iter()
                .any(|s| s.name.eq_ignore_ascii_case(name))
            {
                return Err(KuraError::Message("已在仓库中".into()));
            }
        }
        let dir = entry
            .link_target
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&entry.path));
        let rec = Self::read_skill_dir(&dir, &entry.path, false)?
            .ok_or_else(|| KuraError::Message("缺少 SKILL.md".into()))?;
        let mut guard = self.store.lock().unwrap();
        guard.state.skills.push(rec);
        guard.save()?;
        Ok(format!("已索引 {}（仅查看，不接管）", name))
    }

    fn refresh_skill(&self, skill_id: &str) -> Result<SkillRecord> {
        let existing = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .skills
                .iter()
                .find(|s| s.id == skill_id)
                .cloned()
                .ok_or_else(|| KuraError::Message("skill 不存在".into()))?
        };
        if let Ok(Some(mut fresh)) = Self::read_skill_dir(
            Path::new(&existing.vault_path),
            &existing.source,
            existing.managed,
        ) {
            fresh.id = existing.id.clone();
            fresh.tags = existing.tags.clone();
            fresh.imported_at = existing.imported_at.clone();
            fresh.favorite = existing.favorite;
            fresh.notes = existing.notes.clone();
            let mut guard = self.store.lock().unwrap();
            if let Some(slot) = guard.state.skills.iter_mut().find(|s| s.id == skill_id) {
                *slot = fresh.clone();
            }
            return Ok(fresh);
        }
        Ok(existing)
    }

    /// Toggle a single skill on a target using fine-grained scoped locking and incremental single-target verification.
    pub async fn toggle(&self, skill_id: &str, target_id: &str, want: bool) -> Result<(String, Option<String>)> {
        let _guards = self
            .locker
            .acquire_scopes(vec![
                format!("target:{}", target_id),
                format!("skill-id:{}", skill_id),
            ])
            .await;
        self.toggle_inner(skill_id, target_id, want)
    }

    fn toggle_inner(&self, skill_id: &str, target_id: &str, want: bool) -> Result<(String, Option<String>)> {
        let skill = self.refresh_skill(skill_id)?;
        let target = self
            .targets()
            .into_iter()
            .find(|t| t.id == target_id)
            .ok_or_else(|| KuraError::Message("目标不存在".into()))?;

        // Incremental scan of ONLY the affected target directory!
        let (entries, _) = self.scan_targets(std::slice::from_ref(&target));
        let entry = entries
            .iter()
            .find(|e| e.target_id == target_id && e.name.eq_ignore_ascii_case(&skill.name));
        let dest = Path::new(&target.path).join(&skill.name);
        let tracked_hash = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .tracked_copies
                .get(&normalize_path(&dest.to_string_lossy()))
                .cloned()
        };
        let plan = plan_toggle(&skill, &target, entry, want, tracked_hash.as_deref());
        match plan.action {
            PlanAction::Noop => return Ok((plan.reason, None)),
            PlanAction::Conflict => return Err(KuraError::Message(plan.reason)),
            PlanAction::EnsureLink | PlanAction::EnsureAbsent => {}
        }

        let log_id = uuid::Uuid::new_v4().to_string();
        let initial_inverse = if want {
            vec![InverseOp::RemoveLink {
                path: dest.to_string_lossy().to_string(),
                target: Some(skill.vault_path.clone()),
            }]
        } else if entry.is_some_and(|e| e.kind == EntryKind::Copy) {
            vec![InverseOp::CreateCopy {
                path: dest.to_string_lossy().to_string(),
                target: skill.vault_path.clone(),
                hash: Some(skill.hash.clone()),
            }]
        } else {
            vec![InverseOp::CreateLink {
                path: dest.to_string_lossy().to_string(),
                target: skill.vault_path.clone(),
            }]
        };

        let log = LogEntry {
            id: log_id.clone(),
            at: Utc::now().to_rfc3339(),
            op: if want { "enable".into() } else { "disable".into() },
            summary: format!(
                "{} {} → {}",
                if want { "启用" } else { "停用" },
                skill.name,
                target.label
            ),
            status: "intent".into(),
            inverse: Some(initial_inverse),
            error: None,
        };
        self.store.lock().unwrap().wal_intent(log)?;

        let exec_res: Result<()> = (|| {
            let vault_dir = Path::new(&skill.vault_path);
            if plan.action == PlanAction::EnsureLink {
                if entry.is_some_and(|e| e.kind == EntryKind::BrokenLink) {
                    safe_remove_link(&dest, Some(vault_dir))?;
                }
                let deploy_copy = || -> Result<()> {
                    if fs::symlink_metadata(&dest).is_ok() {
                        return Err(KuraError::Message(format!(
                            "目标位置已存在，拒绝覆盖：{}",
                            dest.display()
                        )));
                    }
                    if let Some(parent) = dest.parent() {
                        fs::create_dir_all(parent)?;
                    }
                    let tmp_dest = PathBuf::from(format!(
                        "{}.tmp-{}",
                        dest.display(),
                        &uuid::Uuid::new_v4().simple().to_string()[..8]
                    ));
                    let cp_res = (|| -> Result<()> {
                        copy_tree(vault_dir, &tmp_dest)?;
                        let info = tree_info(&tmp_dest)?;
                        if info.hash != skill.hash {
                            return Err(KuraError::Message("拷贝校验失败，已中止".into()));
                        }
                        retry_io(|| fs::rename(&tmp_dest, &dest))?;
                        Ok(())
                    })();
                    if cp_res.is_err() {
                        let _ = remove_tree_safe(&tmp_dest);
                        return cp_res;
                    }
                    let mut guard = self.store.lock().unwrap();
                    Self::set_tracked(&mut guard.state, &dest, Some(skill.hash.clone()));
                    if let Some(l) = guard.state.log.iter_mut().find(|x| x.id == log_id) {
                        l.inverse = Some(vec![InverseOp::RemoveCopy {
                            path: dest.to_string_lossy().to_string(),
                            hash: Some(skill.hash.clone()),
                        }]);
                    }
                    Ok(())
                };

                if target.link_policy.as_deref() == Some("copy") {
                    deploy_copy()?;
                } else {
                    match create_link(vault_dir, &dest) {
                        Ok(_) => {}
                        Err(KuraError::Io(ref io_err))
                            if matches!(
                                io_err.kind(),
                                std::io::ErrorKind::PermissionDenied
                                    | std::io::ErrorKind::Unsupported
                            ) =>
                        {
                            deploy_copy()?;
                        }
                        Err(e) => return Err(e),
                    }
                }
            } else if entry.is_some_and(|e| e.kind == EntryKind::Copy) {
                let info = tree_info(&dest).ok();
                if info.as_ref().map(|i| i.hash.as_str()) != tracked_hash.as_deref() {
                    return Err(KuraError::Message(format!(
                        "拷贝内容已被外部修改，拒绝自动删除；请先确认或手动处理：{}",
                        dest.display()
                    )));
                }
                remove_tree_safe(&dest)?;
                let mut guard = self.store.lock().unwrap();
                Self::set_tracked(&mut guard.state, &dest, None);
            } else {
                safe_remove_link(&dest, Some(vault_dir))?;
            }

            // Incremental verification on the affected target
            let (after_entries, _) = self.scan_targets(std::slice::from_ref(&target));
            let after = after_entries
                .iter()
                .find(|e| e.target_id == target_id && e.name.eq_ignore_ascii_case(&skill.name));
            if want
                && !after.is_some_and(|a| matches!(a.kind, EntryKind::Link | EntryKind::Copy))
            {
                return Err(KuraError::Message("验证失败：启用后扫描不到部署".into()));
            }
            if !want && after.is_some() {
                return Err(KuraError::Message(format!(
                    "验证失败：停用后仍有残留（{:?}），Agent 仍会加载",
                    after.unwrap().kind
                )));
            }
            Ok(())
        })();

        match exec_res {
            Ok(()) => {
                self.store.lock().unwrap().wal_done(&log_id, "done", None)?;
                let msg = format!(
                    "{} 已{}{} {}（约 {} tokens）",
                    skill.name,
                    if want { "启用到" } else { "从" },
                    if want { "" } else { "" },
                    if want {
                        target.label.clone()
                    } else {
                        format!("{} 停用", target.label)
                    },
                    skill.resident_tokens
                );
                Ok((msg, Some(log_id)))
            }
            Err(e) => {
                let _ = self
                    .store
                    .lock()
                    .unwrap()
                    .wal_done(&log_id, "failed", Some(e.to_string()));
                Err(KuraError::Message(format!(
                    "{}（如被占用，请关闭 Agent/编辑器后重试）",
                    e
                )))
            }
        }
    }

    pub async fn batch_toggle(&self, items: Vec<BatchToggleItem>) -> Vec<BatchItemResult> {
        let mut results = Vec::with_capacity(items.len());
        for it in items {
            let label = format!("{}:{}", it.skill_id, it.target_id);
            match self.toggle(&it.skill_id, &it.target_id, it.want).await {
                Ok((msg, log_id)) => results.push(BatchItemResult {
                    ok: true,
                    label,
                    msg,
                    log_id,
                }),
                Err(e) => results.push(BatchItemResult {
                    ok: false,
                    label,
                    msg: e.to_string(),
                    log_id: None,
                }),
            }
        }
        results
    }

    pub async fn toggle_mcp_logged(&self, agent: &str, server: &str, want: bool) -> Result<(String, String)> {
        let _guards = self
            .locker
            .acquire_scopes(vec![format!("mcp:{}", agent)])
            .await;
        let log_id = uuid::Uuid::new_v4().to_string();
        let log = LogEntry {
            id: log_id.clone(),
            at: Utc::now().to_rfc3339(),
            op: if want { "mcp-enable".into() } else { "mcp-disable".into() },
            summary: format!("{} MCP {} ({})", if want { "启用" } else { "禁用" }, server, agent),
            status: "intent".into(),
            inverse: Some(vec![InverseOp::ToggleMcp {
                agent: agent.to_string(),
                server: server.to_string(),
                want: !want,
            }]),
            error: None,
        };
        self.store.lock().unwrap().wal_intent(log)?;
        match toggle_mcp(&self.home, &self.env, &self.user_data, agent, server, want) {
            Ok(msg) => {
                self.store.lock().unwrap().wal_done(&log_id, "done", None)?;
                Ok((msg, log_id))
            }
            Err(e) => {
                let _ = self
                    .store
                    .lock()
                    .unwrap()
                    .wal_done(&log_id, "failed", Some(e.to_string()));
                Err(e)
            }
        }
    }

    pub async fn undo(&self, log_id: &str) -> Result<String> {
        let _guards = self
            .locker
            .acquire_scopes(vec!["vault".into(), format!("undo:{}", log_id)])
            .await;

        let log = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .log
                .iter()
                .find(|l| l.id == log_id)
                .cloned()
                .ok_or_else(|| KuraError::Message("日志记录不存在".into()))?
        };
        let inverse = log
            .inverse
            .as_ref()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| KuraError::Message("该操作不可撤销".into()))?;
        if log.status != "done" {
            return Err(KuraError::Message(format!(
                "只有已完成的操作可撤销（当前：{}）",
                log.status
            )));
        }

        for inv in inverse {
            match inv {
                InverseOp::RemoveLink { path, target } => {
                    safe_remove_link(Path::new(path), target.as_deref().map(Path::new))?;
                }
                InverseOp::CreateLink { path, target } => {
                    create_link(Path::new(target), Path::new(path))?;
                }
                InverseOp::RemoveCopy { path, hash } => {
                    let p = Path::new(path);
                    if let Some(expected) = hash {
                        if let Ok(info) = tree_info(p) {
                            if &info.hash != expected {
                                return Err(KuraError::Message(format!(
                                    "拷贝已被外部修改，拒绝撤销删除：{}",
                                    path
                                )));
                            }
                        }
                    }
                    remove_tree_safe(p)?;
                    let mut guard = self.store.lock().unwrap();
                    Self::set_tracked(&mut guard.state, p, None);
                }
                InverseOp::CreateCopy { path, target, .. } => {
                    let p = Path::new(path);
                    if fs::symlink_metadata(p).is_ok() {
                        return Err(KuraError::Message(format!(
                            "目标已被占用，拒绝覆盖：{}",
                            path
                        )));
                    }
                    copy_tree(Path::new(target), p)?;
                    let info = tree_info(p)?;
                    let mut guard = self.store.lock().unwrap();
                    Self::set_tracked(&mut guard.state, p, Some(info.hash));
                }
                InverseOp::RestoreDir { from, to, target } => {
                    let to_p = Path::new(to);
                    if fs::symlink_metadata(to_p).is_ok() {
                        if is_reparse_or_symlink(to_p) {
                            safe_remove_link(to_p, target.as_deref().map(Path::new))?;
                        } else {
                            return Err(KuraError::Message(
                                "目标已被外部占用，拒绝覆盖".into(),
                            ));
                        }
                    }
                    retry_io(|| fs::rename(from, to))?;
                }
                InverseOp::ToggleMcp { agent, server, want } => {
                    toggle_mcp(&self.home, &self.env, &self.user_data, agent, server, *want)?;
                }
            }
        }

        if log.op == "takeover" {
            let name = log
                .summary
                .strip_prefix("接管 ")
                .unwrap_or(&log.summary)
                .strip_suffix(" 到仓库")
                .unwrap_or(&log.summary)
                .to_string();
            let vault = self.vault_path();
            let rec_opt = {
                let guard = self.store.lock().unwrap();
                guard
                    .state
                    .skills
                    .iter()
                    .find(|x| x.name.eq_ignore_ascii_case(&name))
                    .cloned()
            };
            if let Some(rec) = rec_opt {
                let vp = Path::new(&rec.vault_path);
                if fs::symlink_metadata(vp).is_ok() {
                    let trash = vault.join(".trash");
                    let _ = fs::create_dir_all(&trash);
                    let _ = fs::rename(
                        vp,
                        trash.join(format!("{}-{}", rec.name, Utc::now().timestamp_millis())),
                    );
                }
                let mut guard = self.store.lock().unwrap();
                guard.state.skills.retain(|x| x.id != rec.id);
            }
        }

        self.store.lock().unwrap().wal_done(log_id, "undone", None)?;
        Ok(format!("已撤销：{}", log.summary))
    }

    pub async fn delete_skill(&self, skill_id: &str) -> Result<String> {
        let _guards = self
            .locker
            .acquire_scopes(vec!["vault".into(), format!("skill-id:{}", skill_id)])
            .await;

        let s = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .skills
                .iter()
                .find(|x| x.id == skill_id)
                .cloned()
                .ok_or_else(|| KuraError::Message("不存在".into()))?
        };
        let targets = self.targets();
        let (entries, _) = self.scan_targets(&targets);
        let tracked = self.tracked_copies_snapshot();

        for t in &targets {
            let Some(e) = entries
                .iter()
                .find(|x| x.target_id == t.id && x.name.eq_ignore_ascii_case(&s.name))
            else {
                continue;
            };
            if matches!(e.kind, EntryKind::Link | EntryKind::BrokenLink)
                && e.link_target
                    .as_deref()
                    .is_some_and(|lt| same_path(lt, &s.vault_path))
            {
                safe_remove_link(Path::new(&e.path), Some(Path::new(&s.vault_path)))?;
            } else if e.kind == EntryKind::Copy {
                let info = tree_info(Path::new(&e.path)).ok();
                let exp = tracked.get(&normalize_path(&e.path)).map(String::as_str);
                if info.as_ref().map(|i| i.hash.as_str()) != exp {
                    return Err(KuraError::Message(format!(
                        "部署拷贝已被外部修改，拒绝删除 skill（先处理 {}）",
                        e.path
                    )));
                }
                remove_tree_safe(Path::new(&e.path))?;
            }
        }

        let vault = self.vault_path();
        let vp = Path::new(&s.vault_path);
        let mut trashed = false;
        if s.managed && is_inside(vp, &vault) && fs::symlink_metadata(vp).is_ok() {
            let trash = vault.join(".trash");
            fs::create_dir_all(&trash)?;
            let trash_dest = trash.join(format!(
                "{}-{}-{}",
                s.name,
                Utc::now().timestamp_millis(),
                &uuid::Uuid::new_v4().simple().to_string()[..8]
            ));
            retry_io(|| fs::rename(vp, &trash_dest))?;
            trashed = true;
        }

        let mut guard = self.store.lock().unwrap();
        for t in &targets {
            Self::set_tracked(&mut guard.state, &Path::new(&t.path).join(&s.name), None);
        }
        guard.state.skills.retain(|x| x.id != skill_id);
        for p in &mut guard.state.presets {
            p.skill_ids.retain(|id| id != skill_id);
        }
        guard.state.settings.always_on.retain(|id| id != skill_id);
        guard.save()?;

        Ok(if trashed {
            format!("{} 已移入仓库回收站", s.name)
        } else {
            format!("{} 已移除（本体不在仓库内，未动原文件）", s.name)
        })
    }

    pub fn detail(&self, skill_id: &str) -> Result<SkillDetail> {
        let s = {
            let guard = self.store.lock().unwrap();
            guard
                .state
                .skills
                .iter()
                .find(|x| x.id == skill_id)
                .cloned()
                .ok_or_else(|| KuraError::Message("不存在".into()))?
        };
        let vp = Path::new(&s.vault_path);
        let markdown = fs::read_to_string(vp.join("SKILL.md")).unwrap_or_default();
        let info = tree_info(vp).ok();

        // Compute real conflict diffs across target directories if external/diverged copies exist
        let targets = self.targets();
        let (entries, _) = self.scan_targets(&targets);
        let mut conflict_diffs = Vec::new();
        for e in entries
            .iter()
            .filter(|e| e.name.eq_ignore_ascii_case(&s.name))
        {
            if matches!(e.kind, EntryKind::Real | EntryKind::Copy) {
                if let Ok(ei) = tree_info(Path::new(&e.path)) {
                    let matches_vault = ei.hash == s.hash;
                    if !matches_vault || e.kind == EntryKind::Real {
                        let tlabel = targets
                            .iter()
                            .find(|t| t.id == e.target_id)
                            .map(|t| t.label.clone())
                            .unwrap_or_else(|| e.target_id.clone());
                        let preview = fs::read_to_string(Path::new(&e.path).join("SKILL.md"))
                            .unwrap_or_default()
                            .chars()
                            .take(600)
                            .collect();
                        conflict_diffs.push(ConflictLocationDiff {
                            target_id: e.target_id.clone(),
                            target_label: tlabel,
                            path: e.path.clone(),
                            kind: e.kind.clone(),
                            hash: ei.hash,
                            file_count: ei.file_count,
                            size_bytes: ei.size_bytes,
                            updated_at: ei.updated_at,
                            matches_vault,
                            skill_md_preview: preview,
                        });
                    }
                }
            }
        }

        Ok(SkillDetail {
            skill: s,
            markdown,
            files: info.map(|i| i.files).unwrap_or_default(),
            conflict_diffs,
        })
    }

    pub fn update_skill_meta(&self, patch: SkillMetaPatch) -> Result<SkillRecord> {
        let mut guard = self.store.lock().unwrap();
        let updated = {
            let s = guard
                .state
                .skills
                .iter_mut()
                .find(|x| x.id == patch.skill_id)
                .ok_or_else(|| KuraError::Message("skill 不存在".into()))?;
            if let Some(tags) = patch.tags {
                s.tags = tags
                    .into_iter()
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect();
            }
            if let Some(fav) = patch.favorite {
                s.favorite = fav;
            }
            if let Some(notes) = patch.notes {
                s.notes = notes;
            }
            s.clone()
        };
        guard.save()?;
        Ok(updated)
    }

    pub fn save_state(&self, patch: StatePatch) -> Result<String> {
        let mut guard = self.store.lock().unwrap();
        if let Some(presets) = patch.presets {
            guard.state.presets = presets;
        }
        if let Some(mut settings) = patch.settings {
            let mut seen = HashSet::new();
            settings.custom_targets.retain(|t| {
                let k = normalize_path(&t.path);
                !k.is_empty() && seen.insert(k)
            });
            if settings.window_preset < 8_000 {
                settings.window_preset = 200_000;
            }
            guard.state.settings = settings;
        }
        guard.save()?;
        Ok("已保存".into())
    }

    /// Detailed pre-apply diff preview for a Context Profile (skills + MCPs + shared-dir blast radius + blocked reasons).
    pub fn preview_profile(&self, profile_id: &str, mode: &str) -> Result<ProfileDiffPreview> {
        let snap = self.snapshot();
        let profile = snap
            .state
            .presets
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
            .ok_or_else(|| KuraError::Message("配置套装不存在".into()))?;

        let mut enable = Vec::new();
        let mut disable = Vec::new();
        let mut blocked = Vec::new();
        let mut protected_always_on = Vec::new();
        let mut affected_agents_set: HashSet<String> = HashSet::new();
        let mut token_delta: i64 = 0;

        for tid in &profile.target_ids {
            let Some(target) = snap.targets.iter().find(|t| &t.id == tid) else {
                blocked.push(ProfileChangeItem {
                    kind: "skill".into(),
                    action: "blocked".into(),
                    name: tid.clone(),
                    target_label: tid.clone(),
                    token_delta: 0,
                    reason: Some("目标目录不存在".into()),
                });
                continue;
            };
            let current_enabled: HashSet<String> = snap
                .deployments
                .iter()
                .filter(|d| &d.target_id == tid && d.state == DeployState::Enabled)
                .map(|d| d.skill_id.clone())
                .collect();

            if mode == "switch" {
                for id in &current_enabled {
                    if !profile.skill_ids.contains(id) && snap.state.settings.always_on.contains(id)
                    {
                        if let Some(sk) = snap.state.skills.iter().find(|s| &s.id == id) {
                            if !protected_always_on.contains(&sk.name) {
                                protected_always_on.push(sk.name.clone());
                            }
                        }
                    }
                }
            }

            let (to_en, to_dis) = preset_diff(
                &profile.skill_ids,
                &current_enabled,
                mode,
                &snap.state.settings.always_on,
            );

            for sid in to_en {
                let Some(skill) = snap.state.skills.iter().find(|s| s.id == sid) else {
                    continue;
                };
                let entry = snap
                    .entries
                    .iter()
                    .find(|e| &e.target_id == tid && e.name.eq_ignore_ascii_case(&skill.name));
                let dest = Path::new(&target.path).join(&skill.name);
                let tracked = snap
                    .state
                    .tracked_copies
                    .get(&normalize_path(&dest.to_string_lossy()))
                    .map(String::as_str);
                let plan = plan_toggle(skill, target, entry, true, tracked);
                if !skill.managed {
                    blocked.push(ProfileChangeItem {
                        kind: "skill".into(),
                        action: "blocked".into(),
                        name: skill.name.clone(),
                        target_label: target.label.clone(),
                        token_delta: 0,
                        reason: Some("仅索引资源，需先接管到仓库".into()),
                    });
                } else if plan.action == PlanAction::Conflict {
                    blocked.push(ProfileChangeItem {
                        kind: "skill".into(),
                        action: "blocked".into(),
                        name: skill.name.clone(),
                        target_label: target.label.clone(),
                        token_delta: 0,
                        reason: Some(plan.reason),
                    });
                } else if plan.action == PlanAction::EnsureLink {
                    let delta = skill.resident_tokens as i64;
                    token_delta += delta;
                    for a in &target.agents {
                        affected_agents_set.insert(a.clone());
                    }
                    enable.push(ProfileChangeItem {
                        kind: "skill".into(),
                        action: "enable".into(),
                        name: skill.name.clone(),
                        target_label: target.label.clone(),
                        token_delta: delta,
                        reason: None,
                    });
                }
            }

            for sid in to_dis {
                let Some(skill) = snap.state.skills.iter().find(|s| s.id == sid) else {
                    continue;
                };
                let entry = snap
                    .entries
                    .iter()
                    .find(|e| &e.target_id == tid && e.name.eq_ignore_ascii_case(&skill.name));
                let dest = Path::new(&target.path).join(&skill.name);
                let tracked = snap
                    .state
                    .tracked_copies
                    .get(&normalize_path(&dest.to_string_lossy()))
                    .map(String::as_str);
                let plan = plan_toggle(skill, target, entry, false, tracked);
                if plan.action == PlanAction::Conflict {
                    blocked.push(ProfileChangeItem {
                        kind: "skill".into(),
                        action: "blocked".into(),
                        name: skill.name.clone(),
                        target_label: target.label.clone(),
                        token_delta: 0,
                        reason: Some(plan.reason),
                    });
                } else if plan.action == PlanAction::EnsureAbsent {
                    let delta = -(skill.resident_tokens as i64);
                    token_delta += delta;
                    for a in &target.agents {
                        affected_agents_set.insert(a.clone());
                    }
                    disable.push(ProfileChangeItem {
                        kind: "skill".into(),
                        action: "disable".into(),
                        name: skill.name.clone(),
                        target_label: target.label.clone(),
                        token_delta: delta,
                        reason: None,
                    });
                }
            }
        }

        // MCP overrides in profile
        for (key, &want) in &profile.mcp_states {
            let Some((agent, server)) = key.split_once("::") else {
                continue;
            };
            let Some(src) = snap.context.iter().find(|c| {
                c.kind == "mcp"
                    && c.agent == agent
                    && c.server_name.as_deref() == Some(server)
            }) else {
                blocked.push(ProfileChangeItem {
                    kind: "mcp".into(),
                    action: "blocked".into(),
                    name: server.to_string(),
                    target_label: agent.to_string(),
                    token_delta: 0,
                    reason: Some("本机未检测到该 MCP 配置".into()),
                });
                continue;
            };
            if src.enabled == want {
                continue;
            }
            if !src.toggleable {
                blocked.push(ProfileChangeItem {
                    kind: "mcp".into(),
                    action: "blocked".into(),
                    name: server.to_string(),
                    target_label: agent.to_string(),
                    token_delta: 0,
                    reason: Some(format!("{} 不支持配置文件直接开关", agent)),
                });
                continue;
            }
            affected_agents_set.insert(agent.to_string());
            let est = if src.resident_tokens > 0 {
                src.resident_tokens as i64
            } else {
                src.nominal_tokens as i64
            };
            if want {
                token_delta += est;
                enable.push(ProfileChangeItem {
                    kind: "mcp".into(),
                    action: "enable".into(),
                    name: server.to_string(),
                    target_label: agent.to_string(),
                    token_delta: est,
                    reason: None,
                });
            } else {
                token_delta -= est;
                disable.push(ProfileChangeItem {
                    kind: "mcp".into(),
                    action: "disable".into(),
                    name: server.to_string(),
                    target_label: agent.to_string(),
                    token_delta: -est,
                    reason: None,
                });
            }
        }

        let mut affected_agents: Vec<String> = affected_agents_set.into_iter().collect();
        affected_agents.sort();
        let reload_required_agents: Vec<String> = affected_agents
            .iter()
            .map(|a| format!("{}（{}）", a, agent_timing(a)))
            .collect();

        Ok(ProfileDiffPreview {
            profile_id: profile.id,
            profile_name: profile.name,
            mode: mode.to_string(),
            enable,
            disable,
            blocked,
            protected_always_on,
            token_delta,
            affected_agents,
            reload_required_agents,
        })
    }

    pub async fn apply_profile(&self, profile_id: &str, mode: &str) -> Result<Vec<BatchItemResult>> {
        let snap = self.snapshot();
        let profile = snap
            .state
            .presets
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
            .ok_or_else(|| KuraError::Message("配置套装不存在".into()))?;

        let mut skill_items = Vec::new();
        for tid in &profile.target_ids {
            let current: HashSet<String> = snap
                .deployments
                .iter()
                .filter(|d| &d.target_id == tid && d.state == DeployState::Enabled)
                .map(|d| d.skill_id.clone())
                .collect();
            let (en, dis) = preset_diff(
                &profile.skill_ids,
                &current,
                mode,
                &snap.state.settings.always_on,
            );
            for sid in en {
                skill_items.push(BatchToggleItem {
                    skill_id: sid,
                    target_id: tid.clone(),
                    want: true,
                });
            }
            for sid in dis {
                skill_items.push(BatchToggleItem {
                    skill_id: sid,
                    target_id: tid.clone(),
                    want: false,
                });
            }
        }

        let mut results = self.batch_toggle(skill_items).await;
        for (key, &want) in &profile.mcp_states {
            let Some((agent, server)) = key.split_once("::") else {
                continue;
            };
            let current_on = snap
                .context
                .iter()
                .find(|c| c.kind == "mcp" && c.agent == agent && c.server_name.as_deref() == Some(server))
                .map(|c| c.enabled);
            if current_on == Some(want) {
                continue;
            }
            let label = format!("MCP:{}:{}", agent, server);
            match self.toggle_mcp_logged(agent, server, want).await {
                Ok((msg, log_id)) => results.push(BatchItemResult {
                    ok: true,
                    label,
                    msg,
                    log_id: Some(log_id),
                }),
                Err(e) => results.push(BatchItemResult {
                    ok: false,
                    label,
                    msg: e.to_string(),
                    log_id: None,
                }),
            }
        }
        Ok(results)
    }

    pub async fn seed_demo(&self) -> Result<String> {
        let _guards = self.locker.acquire_scopes(vec!["vault".into()]).await;
        let demos = [
            (
                "pdf-tools",
                "处理 PDF 文件：合并、拆分、提取文本与表格。当用户提到 PDF、合同、发票文件时使用。",
            ),
            (
                "web-research",
                "深度网络调研：多来源检索、交叉验证、生成带引用的研究报告。需要查资料、做竞品分析时使用。",
            ),
            (
                "code-review",
                "代码审查：检查 bug、安全问题与可维护性，给出分级建议。提交 PR 或要求 review 时使用。",
            ),
            (
                "ppt-maker",
                "制作演示文稿：从大纲到逐页内容与视觉建议。用户要做 PPT、汇报、路演时使用。",
            ),
            (
                "data-cleaning",
                "数据清洗：处理 CSV/Excel 的缺失值、去重、格式统一与异常检测。",
            ),
        ];
        let vault = self.vault_path();
        fs::create_dir_all(&vault)?;
        let mut added = 0usize;
        for (name, desc) in demos {
            let exists_in_state = {
                let guard = self.store.lock().unwrap();
                guard.state.skills.iter().any(|s| s.name == name)
            };
            if exists_in_state {
                continue;
            }
            let dir = vault.join(name);
            if fs::symlink_metadata(&dir).is_ok() {
                continue;
            }
            fs::create_dir_all(&dir)?;
            fs::write(
                dir.join("SKILL.md"),
                format!("---\nname: {}\ndescription: {}\n---\n\n# {}\n\n示例 skill，可删除。\n", name, desc, name),
            )?;
            if let Some(rec) = Self::read_skill_dir(&dir, "示例数据", true)? {
                let mut guard = self.store.lock().unwrap();
                guard.state.skills.push(rec);
                added += 1;
            }
        }
        self.store.lock().unwrap().save()?;
        Ok(if added > 0 {
            format!("已载入 {} 个示例 skill", added)
        } else {
            "示例已在仓库中".into()
        })
    }
}
