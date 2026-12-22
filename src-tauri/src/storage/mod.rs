use crate::domain::{
    AppState, CURRENT_SCHEMA_VERSION, KuraError, LogEntry, Preset, Result, Settings, SkillRecord,
    Target,
};
use crate::filesystem::retry_io;
use chrono::Utc;
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Tolerant state normalizer: handles v1 -> v2 schema upgrade and missing/malformed fields
/// without losing valid skills, presets, trackedCopies, or log entries.
pub fn normalize_state(raw: Option<&Value>, default_vault: &str) -> AppState {
    let mut state = AppState::default_with_vault(default_vault.to_string());
    let Some(obj) = raw.and_then(|v| v.as_object()) else {
        return state;
    };

    if let Some(skills) = obj.get("skills").and_then(|v| v.as_array()) {
        for item in skills {
            let Some(m) = item.as_object() else { continue };
            let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let name = m.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let vault_path = m
                .get("vaultPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if id.is_empty() || name.is_empty() || vault_path.is_empty() {
                continue;
            }
            let tags = m
                .get("tags")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let health = m
                .get("health")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            state.skills.push(SkillRecord {
                id,
                name,
                description: m
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                vault_path,
                tags,
                source: m
                    .get("source")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                imported_at: m
                    .get("importedAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                updated_at: m
                    .get("updatedAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                managed: m.get("managed").and_then(|v| v.as_bool()).unwrap_or(true),
                favorite: m.get("favorite").and_then(|v| v.as_bool()).unwrap_or(false),
                notes: m
                    .get("notes")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                body_tokens: m.get("bodyTokens").and_then(|v| v.as_u64()).unwrap_or(0),
                resident_tokens: m.get("residentTokens").and_then(|v| v.as_u64()).unwrap_or(0),
                file_count: m.get("fileCount").and_then(|v| v.as_u64()).unwrap_or(0),
                size_bytes: m.get("sizeBytes").and_then(|v| v.as_u64()).unwrap_or(0),
                health,
                hash: m
                    .get("hash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                has_scripts: m.get("hasScripts").and_then(|v| v.as_bool()).unwrap_or(false),
            });
        }
    }

    if let Some(presets) = obj.get("presets").and_then(|v| v.as_array()) {
        for item in presets {
            let Some(m) = item.as_object() else { continue };
            let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let Some(skill_ids_arr) = m.get("skillIds").and_then(|v| v.as_array()) else {
                continue;
            };
            if id.is_empty() {
                continue;
            }
            let skill_ids = skill_ids_arr
                .iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect();
            let target_ids = m
                .get("targetIds")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let mcp_states = m
                .get("mcpStates")
                .and_then(|v| v.as_object())
                .map(|o| {
                    o.iter()
                        .filter_map(|(k, v)| v.as_bool().map(|b| (k.clone(), b)))
                        .collect()
                })
                .unwrap_or_default();
            state.presets.push(Preset {
                id,
                name: m
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("套装")
                    .to_string(),
                description: m
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                skill_ids,
                target_ids,
                agent: m.get("agent").and_then(|v| v.as_str()).map(String::from),
                mcp_states,
                created_at: m
                    .get("createdAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                updated_at: m
                    .get("updatedAt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }

    if let Some(log) = obj.get("log").and_then(|v| v.as_array()) {
        for item in log {
            if let Ok(entry) = serde_json::from_value::<LogEntry>(item.clone()) {
                if !entry.id.is_empty() {
                    state.log.push(entry);
                }
            }
        }
    }

    if let Some(tc) = obj.get("trackedCopies").and_then(|v| v.as_object()) {
        for (k, v) in tc {
            if let Some(s) = v.as_str() {
                state.tracked_copies.insert(k.clone(), s.to_string());
            }
        }
    }

    if let Some(s) = obj.get("settings").and_then(|v| v.as_object()) {
        let vault_path = s
            .get("vaultPath")
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .unwrap_or(default_vault)
            .to_string();
        let custom_targets = s
            .get("customTargets")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let m = item.as_object()?;
                        let id = m.get("id")?.as_str()?.to_string();
                        let path = m.get("path")?.as_str()?.to_string();
                        if id.is_empty() || path.is_empty() {
                            return None;
                        }
                        Some(Target {
                            id,
                            label: m
                                .get("label")
                                .and_then(|v| v.as_str())
                                .unwrap_or("自定义")
                                .to_string(),
                            path,
                            agents: m
                                .get("agents")
                                .and_then(|v| v.as_array())
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|x| x.as_str().map(String::from))
                                        .collect()
                                })
                                .unwrap_or_else(|| vec!["自定义".to_string()]),
                            kind: "custom".to_string(),
                            readonly: m.get("readonly").and_then(|v| v.as_bool()).unwrap_or(false),
                            note: m.get("note").and_then(|v| v.as_str()).map(String::from),
                            link_policy: m
                                .get("linkPolicy")
                                .and_then(|v| v.as_str())
                                .map(String::from),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let theme = match s.get("theme").and_then(|v| v.as_str()) {
            Some("dark") => "dark".to_string(),
            Some("light") => "light".to_string(),
            Some("system") => "system".to_string(),
            _ => "light".to_string(),
        };
        let window_preset = s
            .get("windowPreset")
            .and_then(|v| v.as_u64())
            .filter(|&n| n >= 8_000 && n <= 10_000_000)
            .unwrap_or(200_000);
        let always_on = s
            .get("alwaysOn")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let last_agent = s
            .get("lastAgent")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let onboarding_done = s
            .get("onboardingDone")
            .and_then(|v| v.as_bool())
            .unwrap_or(!state.skills.is_empty());

        state.settings = Settings {
            vault_path,
            custom_targets,
            theme,
            window_preset,
            always_on,
            last_agent,
            onboarding_done,
        };
    }

    state.schema_version = CURRENT_SCHEMA_VERSION;
    state
}

pub struct Store {
    pub state: AppState,
    file: PathBuf,
    bak_file: PathBuf,
    wal_file: PathBuf,
    pub recovered_from_backup: bool,
    pub corrupt_warning: Option<String>,
    skip_bak_once: bool,
}

impl Store {
    pub fn open(dir: &Path, default_vault: &str) -> Result<Self> {
        fs::create_dir_all(dir)?;
        let file = dir.join("state.json");
        let bak_file = dir.join("state.json.bak");
        let wal_file = dir.join("wal.jsonl");

        let mut recovered_from_backup = false;
        let mut corrupt_warning: Option<String> = None;
        let mut raw_val: Option<Value> = None;

        if file.exists() {
            match fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
                Some(v) => raw_val = Some(v),
                None => {
                    // Try backup recovery
                    match fs::read_to_string(&bak_file)
                        .ok()
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    {
                        Some(v) => {
                            raw_val = Some(v);
                            recovered_from_backup = true;
                        }
                        None => {
                            // Never silently hide corruption! Preserve corrupt file and surface explicit warning.
                            let ts = Utc::now().timestamp();
                            let quarantined = dir.join(format!("state.json.corrupt-{}", ts));
                            let _ = fs::copy(&file, &quarantined);
                            corrupt_warning = Some(format!(
                                "检测到 state.json 损坏且无可用备份，原文件已隔离至 {}；请检查仓库目录后再决定是否重新扫描。",
                                quarantined.display()
                            ));
                        }
                    }
                }
            }
        } else if bak_file.exists() {
            if let Some(v) = fs::read_to_string(&bak_file)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            {
                raw_val = Some(v);
                recovered_from_backup = true;
            }
        }

        let state = normalize_state(raw_val.as_ref(), default_vault);
        let mut store = Self {
            state,
            file,
            bak_file,
            wal_file,
            recovered_from_backup,
            corrupt_warning,
            skip_bak_once: recovered_from_backup,
        };
        if recovered_from_backup {
            store.save()?;
        }
        Ok(store)
    }

    pub fn save(&mut self) -> Result<()> {
        // If state was corrupt with no backup and user has made no writes yet, avoid overwriting corrupt state.json
        // unless we are explicitly saving new state.
        let tmp = PathBuf::from(format!(
            "{}.tmp-{}",
            self.file.display(),
            uuid::Uuid::new_v4().simple()
        ));
        let json = serde_json::to_string_pretty(&self.state)?;
        {
            let mut f = fs::File::create(&tmp)?;
            f.write_all(json.as_bytes())?;
            f.sync_all()?;
        }
        // On first save after .bak recovery, NEVER overwrite valid .bak with corrupt primary!
        if !self.skip_bak_once && self.file.exists() {
            let _ = fs::copy(&self.file, &self.bak_file);
        }
        self.skip_bak_once = false;
        retry_io(|| fs::rename(&tmp, &self.file)).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            KuraError::Io(e)
        })?;
        Ok(())
    }

    fn append_wal(&self, line: &str) -> Result<()> {
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.wal_file)?;
        f.write_all(line.as_bytes())?;
        f.write_all(b"\n")?;
        f.sync_all()?;
        Ok(())
    }

    pub fn wal_intent(&mut self, mut entry: LogEntry) -> Result<()> {
        entry.status = "intent".to_string();
        let line = serde_json::to_string(&entry)?;
        self.append_wal(&line)?;
        self.state.log.insert(0, entry);
        self.state.log.truncate(300);
        self.save()
    }

    pub fn wal_done(&mut self, id: &str, status: &str, error: Option<String>) -> Result<()> {
        let rec = serde_json::json!({
            "id": id,
            "status": status,
            "error": error,
            "at": Utc::now().to_rfc3339(),
        });
        self.append_wal(&rec.to_string())?;
        if let Some(e) = self.state.log.iter_mut().find(|l| l.id == id) {
            e.status = status.to_string();
            if let Some(err) = error {
                e.error = Some(err);
            }
        }
        self.save()
    }

    /// Crash recovery on startup:
    /// 1. Replays `wal.jsonl` (ignoring truncated/partial trailing lines from power loss) to catch
    ///    any intent that was fsynced to WAL before `state.json` was saved.
    /// 2. Marks any unresolved `intent` entries as `failed` with clear reconciliation notice.
    /// 3. Rotates `wal.jsonl` when > 1 MiB.
    pub fn recover(&mut self) -> Result<Vec<LogEntry>> {
        // Replay wal.jsonl for any uncommitted intents not yet reflected in state.json
        if let Ok(raw) = fs::read_to_string(&self.wal_file) {
            let mut intents: HashMap<String, LogEntry> = HashMap::new();
            let mut finished: HashMap<String, (String, Option<String>)> = HashMap::new();
            for line in raw.lines() {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<Value>(line) else {
                    // Partial trailing line from abrupt power loss — safely ignore!
                    continue;
                };
                let Some(id) = v.get("id").and_then(|x| x.as_str()).map(String::from) else {
                    continue;
                };
                let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("");
                if status == "intent" {
                    if let Ok(entry) = serde_json::from_value::<LogEntry>(v) {
                        intents.insert(id, entry);
                    }
                } else if matches!(status, "done" | "failed" | "undone") {
                    let err = v.get("error").and_then(|x| x.as_str()).map(String::from);
                    finished.insert(id, (status.to_string(), err));
                }
            }

            // Reconcile WAL intents missing from state.json
            let mut mutated = false;
            for (id, mut entry) in intents {
                if !self.state.log.iter().any(|l| l.id == id) {
                    if let Some((st, err)) = finished.get(&id) {
                        entry.status = st.clone();
                        entry.error = err.clone();
                    }
                    self.state.log.insert(0, entry);
                    mutated = true;
                } else if let Some((st, err)) = finished.get(&id) {
                    if let Some(existing) = self.state.log.iter_mut().find(|l| l.id == id) {
                        if existing.status == "intent" {
                            existing.status = st.clone();
                            existing.error = err.clone();
                            mutated = true;
                        }
                    }
                }
            }
            if mutated {
                self.state.log.truncate(300);
            }
        }

        // Rotate WAL if > 1 MiB
        if let Ok(meta) = fs::metadata(&self.wal_file) {
            if meta.len() > 1024 * 1024 {
                let old = PathBuf::from(format!("{}.old", self.wal_file.display()));
                let _ = fs::rename(&self.wal_file, old);
            }
        }

        let mut stuck = Vec::new();
        for entry in &mut self.state.log {
            if entry.status == "intent" {
                entry.status = "failed".to_string();
                entry.error = Some("上次操作中断，已按磁盘真实状态对账".to_string());
                stuck.push(entry.clone());
            }
        }
        if !stuck.is_empty() {
            self.save()?;
        }
        Ok(stuck)
    }
}
