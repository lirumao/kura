use crate::domain::{LEGACY_PRODUCT_NAME, PRODUCT_NAME};
use crate::filesystem::same_path;
use chrono::Utc;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Candidate Electron userData & legacy SkillVault directories in priority order.
pub fn legacy_user_data_candidates(home: &Path, env: &HashMap<String, String>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    // Windows Electron userData: %APPDATA%\Kura, %APPDATA%\kura, %APPDATA%\SkillVault
    if let Some(appdata) = env.get("APPDATA").filter(|s| !s.is_empty()) {
        let base = PathBuf::from(appdata);
        out.push(base.join(PRODUCT_NAME));
        out.push(base.join(PRODUCT_NAME.to_lowercase()));
        out.push(base.join(LEGACY_PRODUCT_NAME));
    }
    // macOS / Linux standard config dirs
    if let Some(cfg) = dirs::config_dir() {
        out.push(cfg.join(PRODUCT_NAME));
        out.push(cfg.join(PRODUCT_NAME.to_lowercase()));
        out.push(cfg.join(LEGACY_PRODUCT_NAME));
    }
    // Linux explicit ~/.config fallback (useful in tests with overridden HOME)
    let linux_cfg = home.join(".config");
    out.push(linux_cfg.join(PRODUCT_NAME));
    out.push(linux_cfg.join(PRODUCT_NAME.to_lowercase()));
    out.push(linux_cfg.join(LEGACY_PRODUCT_NAME));
    out
}

/// Resolve default vault path while preserving legacy SkillVault vault if it already exists.
pub fn resolve_default_vault(home: &Path, env: &HashMap<String, String>) -> PathBuf {
    let local = env
        .get("LOCALAPPDATA")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local").join("share"));

    let legacy_vault = local.join(LEGACY_PRODUCT_NAME).join("vault");
    if legacy_vault.exists() {
        legacy_vault
    } else {
        local.join(PRODUCT_NAME).join("vault")
    }
}

/// Idempotent migration from Electron Kura / legacy SkillVault userData into Tauri app data dir.
/// Rules:
/// - Never overwrites valid existing `state.json` in `new_dir`.
/// - Copies `state.json`, `state.json.bak`, `wal.jsonl` without deleting originals (safe rollback!).
/// - Creates a timestamped pre-migration backup snapshot in `new_dir/migration-backup/`.
/// - Does NOT auto-redeploy any skills during migration.
/// Returns `Some(source_dir_string)` if migration occurred, `None` otherwise.
pub fn migrate_legacy_user_data(new_dir: &Path, legacy_dirs: &[PathBuf]) -> Option<String> {
    let dest_state = new_dir.join("state.json");
    if dest_state.exists() {
        // Verify if existing new state is valid JSON; if valid, NEVER overwrite!
        if fs::read_to_string(&dest_state)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .is_some()
        {
            return None;
        }
    }

    let new_str = new_dir.to_string_lossy().to_string();
    for legacy in legacy_dirs {
        if legacy.as_os_str().is_empty() {
            continue;
        }
        if same_path(&legacy.to_string_lossy(), &new_str) {
            continue;
        }
        let src_state = legacy.join("state.json");
        if !src_state.exists() {
            continue;
        }
        // Only migrate if source state.json is valid JSON (or has valid .bak)
        let src_valid = fs::read_to_string(&src_state)
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .is_some()
            || fs::read_to_string(legacy.join("state.json.bak"))
                .ok()
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .is_some();
        if !src_valid {
            continue;
        }

        if fs::create_dir_all(new_dir).is_err() {
            return None;
        }
        let backup_dir = new_dir
            .join("migration-backup")
            .join(Utc::now().timestamp().to_string());
        let _ = fs::create_dir_all(&backup_dir);

        let mut copied_any = false;
        for fname in ["state.json", "state.json.bak", "wal.jsonl"] {
            let src = legacy.join(fname);
            if src.exists() {
                let _ = fs::copy(&src, backup_dir.join(fname));
                if fs::copy(&src, new_dir.join(fname)).is_ok() {
                    copied_any = true;
                }
            }
        }
        if copied_any {
            return Some(legacy.to_string_lossy().to_string());
        }
    }
    None
}
