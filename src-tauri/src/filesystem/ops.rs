use crate::domain::{
    BACKUP_SUFFIX, DeployState, Deployment, DiskEntry, EntryKind, KuraError, LEGACY_BACKUP_SUFFIX,
    LinkKind, Observed, PlanAction, PlanStep, Result, SkillRecord, Target,
};
use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

pub fn is_windows() -> bool {
    cfg!(windows)
}

/// Normalize path for cross-platform & Windows case-insensitive comparison.
/// Strips `\\?\UNC\`, `\\?\`, `\??\`, converts `\` -> `/`, trims trailing `/`, folds to lowercase.
pub fn normalize_path(p: &str) -> String {
    let mut s = p.to_string();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with(r"\\?\unc\") {
        s = format!(r"\\{}", &s[8..]);
    } else if s.starts_with(r"\\?\") || s.starts_with(r"\??\") {
        s = s[4..].to_string();
    }
    s = s.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.to_lowercase()
}

pub fn same_path(a: &str, b: &str) -> bool {
    normalize_path(a) == normalize_path(b)
}

pub fn is_backup_name(name: &str) -> bool {
    for suffix in [BACKUP_SUFFIX, LEGACY_BACKUP_SUFFIX] {
        if let Some(pos) = name.rfind(suffix) {
            let tail = &name[pos + suffix.len()..];
            if let Some(rest) = tail.strip_prefix('-') {
                // matches -<digits> or -<digits>-<hex>
                if !rest.is_empty()
                    && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                    && rest.chars().next().is_some_and(|c| c.is_ascii_digit())
                {
                    return true;
                }
            }
        }
    }
    if let Some(pos) = name.rfind(".tmp-") {
        let rest = &name[pos + 5..];
        if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return true;
        }
    }
    false
}

pub fn validate_skill_name(name: &str) -> Option<String> {
    if name.is_empty() || name != name.trim() {
        return Some("名称为空或含首尾空格".to_string());
    }
    if name.starts_with('.') {
        return Some("名称不能以点开头（扫描会跳过隐藏目录）".to_string());
    }
    if name.chars().count() > 100 {
        return Some("名称过长".to_string());
    }
    if name.chars().any(|c| {
        matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (c as u32) <= 0x1F
    }) {
        return Some("名称含非法字符".to_string());
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Some("名称不能以点或空格结尾".to_string());
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let is_reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt")) && {
            let suffix: Vec<char> = stem[3..].chars().collect();
            suffix.len() == 1
                && matches!(
                    suffix[0],
                    '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '¹' | '²' | '³'
                )
        });
    if is_reserved {
        return Some("名称是 Windows 保留名".to_string());
    }
    None
}

pub fn is_inside(child: &Path, parent: &Path) -> bool {
    let c = normalize_path(&absolutize(child).to_string_lossy());
    let p = normalize_path(&absolutize(parent).to_string_lossy());
    c == p || c.starts_with(&format!("{}/", p))
}

pub fn absolutize(p: &Path) -> PathBuf {
    let base = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(p)
    };
    let mut out = PathBuf::new();
    for comp in base.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn retry_io<T, F>(mut f: F) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
{
    let tries = 5;
    let mut last_err = None;
    for i in 0..tries {
        match f() {
            Ok(v) => return Ok(v),
            Err(e) => {
                let retryable = matches!(e.kind(), std::io::ErrorKind::PermissionDenied)
                    || matches!(e.raw_os_error(), Some(16) | Some(32) | Some(5));
                if !retryable || i + 1 == tries {
                    return Err(e);
                }
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(120 * (i as u64 + 1)));
            }
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("retry exhausted")))
}

/// Detect whether a path is a symlink or (on Windows) an NTFS junction reparse point.
pub fn is_reparse_or_symlink(p: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(p) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        if junction::exists(p).unwrap_or(false) {
            return true;
        }
    }
    false
}

/// Read the raw target of a symlink or Windows junction and resolve relative targets.
pub fn read_link_resolved(link_path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    if let Ok(target) = junction::get_target(link_path) {
        return Some(if target.is_absolute() {
            target
        } else {
            absolutize(&link_path.parent().unwrap_or(Path::new("")).join(target))
        });
    }
    let raw = fs::read_link(link_path).ok()?;
    Some(if raw.is_absolute() {
        raw
    } else {
        absolutize(&link_path.parent().unwrap_or(Path::new("")).join(raw))
    })
}

/// Single safe entry point for deleting a link/junction:
/// 1. Verify path is symlink/junction (NEVER delete real directories!)
/// 2. Verify link target matches expectedTarget if provided
/// 3. Non-recursively remove ONLY the link itself
/// 4. Post-verify link is absent and vault target was untouched
pub fn safe_remove_link(link_path: &Path, expected_target: Option<&Path>) -> Result<()> {
    let Ok(meta) = fs::symlink_metadata(link_path) else {
        return Ok(()); // idempotent
    };
    let is_link = is_reparse_or_symlink(link_path);
    if !is_link {
        return Err(KuraError::Message(format!(
            "拒绝删除：{} 不是链接（真实目录受保护）",
            link_path.display()
        )));
    }
    if let Some(exp) = expected_target {
        let resolved = read_link_resolved(link_path)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        if !same_path(&resolved, &exp.to_string_lossy()) {
            return Err(KuraError::Message(format!(
                "拒绝删除：链接指向 {}，与期望仓库路径不一致",
                resolved
            )));
        }
    }

    let target_existed_before = expected_target
        .map(|t| fs::symlink_metadata(t).is_ok())
        .unwrap_or(false);

    retry_io(|| {
        #[cfg(windows)]
        {
            if junction::exists(link_path).unwrap_or(false) {
                junction::delete(link_path)?;
                return fs::remove_dir(link_path);
            }
            if meta.is_dir() {
                fs::remove_dir(link_path).or_else(|_| fs::remove_file(link_path))
            } else {
                fs::remove_file(link_path).or_else(|_| fs::remove_dir(link_path))
            }
        }
        #[cfg(not(windows))]
        {
            let _ = &meta;
            fs::remove_file(link_path).or_else(|_| fs::remove_dir(link_path))
        }
    })?;

    if fs::symlink_metadata(link_path).is_ok() {
        return Err(KuraError::Message(
            "删除链接后复验失败：路径仍存在".to_string(),
        ));
    }
    if let Some(exp) = expected_target {
        if target_existed_before && fs::symlink_metadata(exp).is_err() {
            return Err(KuraError::Message("严重：链接目标本体丢失".to_string()));
        }
    }
    Ok(())
}

/// Create a Windows NTFS junction (no admin needed) or Unix directory symlink.
pub fn create_link(target: &Path, link_path: &Path) -> Result<LinkKind> {
    let abs_target = absolutize(target);
    let abs_link = absolutize(link_path);
    let target_str = abs_target.to_string_lossy();
    let link_str = abs_link.to_string_lossy();

    if is_windows() && target_str.starts_with(r"\\") {
        return Err(KuraError::Message(
            "junction 不能指向 UNC/网络路径".to_string(),
        ));
    }
    if link_str.chars().count() > 240 || target_str.chars().count() > 240 {
        return Err(KuraError::Message(
            "路径过长（>240），请缩短仓库或目标路径".to_string(),
        ));
    }
    if abs_link
        .file_name()
        .map(|n| n.to_string_lossy().chars().count())
        .unwrap_or(0)
        > 255
    {
        return Err(KuraError::Message("名称过长（单段 >255）".to_string()));
    }

    let st = fs::symlink_metadata(&abs_target).map_err(|_| {
        KuraError::Message(format!("链接目标不存在或不是目录：{}", abs_target.display()))
    })?;
    if !st.is_dir() {
        return Err(KuraError::Message(format!(
            "链接目标不存在或不是目录：{}",
            abs_target.display()
        )));
    }

    if fs::symlink_metadata(&abs_link).is_ok() {
        if is_reparse_or_symlink(&abs_link) {
            if let Some(resolved) = read_link_resolved(&abs_link) {
                if same_path(&resolved.to_string_lossy(), &target_str) {
                    return Ok(if is_windows() {
                        LinkKind::Junction
                    } else {
                        LinkKind::Symlink
                    });
                }
            }
        }
        return Err(KuraError::Message(format!(
            "目标位置已存在，拒绝覆盖：{}",
            abs_link.display()
        )));
    }

    if let Some(parent) = abs_link.parent() {
        fs::create_dir_all(parent)?;
    }

    #[cfg(windows)]
    {
        junction::create(&abs_target, &abs_link)?;
        Ok(LinkKind::Junction)
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(&abs_target, &abs_link)?;
        Ok(LinkKind::Symlink)
    }
}

/// Safe recursive tree deletion: NEVER uses `fs::remove_dir_all` (which can traverse junctions on edge cases).
/// Links/junctions are removed directly without descending into their target!
pub fn remove_tree_safe(root: &Path) -> Result<()> {
    let mut visited = HashSet::new();
    remove_tree_inner(root, &mut visited)
}

fn clear_readonly(p: &Path) {
    if let Ok(meta) = fs::symlink_metadata(p) {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = fs::set_permissions(p, perms);
        }
    }
}

fn remove_tree_inner(root: &Path, visited: &mut HashSet<String>) -> Result<()> {
    let Ok(meta) = fs::symlink_metadata(root) else {
        return Ok(());
    };
    if is_reparse_or_symlink(root) {
        return safe_remove_link(root, None);
    }
    if !meta.is_dir() {
        clear_readonly(root);
        retry_io(|| fs::remove_file(root))?;
        return Ok(());
    }
    let real = fs::canonicalize(root)
        .map(|p| normalize_path(&p.to_string_lossy()))
        .unwrap_or_else(|_| normalize_path(&root.to_string_lossy()));
    if !visited.insert(real) {
        return Ok(());
    }
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        remove_tree_inner(&entry.path(), visited)?;
    }
    clear_readonly(root);
    retry_io(|| fs::remove_dir(root))?;
    Ok(())
}

#[derive(Debug, Clone)]
pub struct TreeInfo {
    pub hash: String,
    pub file_count: u64,
    pub size_bytes: u64,
    pub files: Vec<String>,
    pub nested_links: Vec<String>,
    pub has_scripts: bool,
    pub updated_at: String,
}

pub fn tree_info(root: &Path) -> Result<TreeInfo> {
    let mut files = Vec::new();
    let mut nested_links = Vec::new();
    let mut size_bytes = 0u64;
    let mut latest_mtime: Option<std::time::SystemTime> = fs::symlink_metadata(root)
        .ok()
        .and_then(|m| m.modified().ok());
    let mut hasher = Sha256::new();

    fn walk(
        dir: &Path,
        rel: &str,
        files: &mut Vec<String>,
        nested_links: &mut Vec<String>,
        size_bytes: &mut u64,
        latest_mtime: &mut Option<std::time::SystemTime>,
        hasher: &mut Sha256,
    ) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        let mut names: Vec<String> = rd
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();

        for name in names {
            let full = dir.join(&name);
            let r = if rel.is_empty() {
                name.clone()
            } else {
                format!("{}/{}", rel, name)
            };
            let Ok(meta) = fs::symlink_metadata(&full) else {
                continue;
            };
            if let Ok(m) = meta.modified() {
                if latest_mtime.map(|prev| m > prev).unwrap_or(true) {
                    *latest_mtime = Some(m);
                }
            }
            if is_reparse_or_symlink(&full) {
                nested_links.push(r.clone());
                let raw = read_link_resolved(&full)
                    .map(|p| normalize_path(&p.to_string_lossy()))
                    .unwrap_or_default();
                hasher.update(b"L\0");
                hasher.update(r.as_bytes());
                hasher.update(b"\0");
                hasher.update(raw.as_bytes());
                hasher.update(b"\0");
                continue;
            }
            if meta.is_dir() {
                hasher.update(b"D\0");
                hasher.update(r.as_bytes());
                hasher.update(b"\0");
                if name != ".git" {
                    walk(
                        &full,
                        &r,
                        files,
                        nested_links,
                        size_bytes,
                        latest_mtime,
                        hasher,
                    );
                } else {
                    files.push(format!("{}/", r));
                }
                continue;
            }
            files.push(r.clone());
            *size_bytes += meta.len();
            hasher.update(b"F\0");
            hasher.update(r.as_bytes());
            hasher.update(b"\0");
            hasher.update(meta.len().to_string().as_bytes());
            hasher.update(b"\0");
            if let Ok(bytes) = fs::read(&full) {
                hasher.update(&bytes);
            }
            hasher.update(b"\0");
        }
    }

    walk(
        root,
        "",
        &mut files,
        &mut nested_links,
        &mut size_bytes,
        &mut latest_mtime,
        &mut hasher,
    );

    let updated_at = latest_mtime
        .map(|t| {
            let dt: DateTime<Utc> = t.into();
            dt.to_rfc3339()
        })
        .unwrap_or_default();
    let has_scripts = files.iter().any(|f| f.starts_with("scripts/"));

    Ok(TreeInfo {
        hash: hex::encode(hasher.finalize()),
        file_count: files.len() as u64,
        size_bytes,
        files,
        nested_links,
        has_scripts,
        updated_at,
    })
}

/// Copy a skill tree without following nested links (recreates them as links), preserves Unix +x, clears readonly.
pub fn copy_tree(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let s = entry.path();
        let d = dst.join(entry.file_name());
        let Ok(meta) = fs::symlink_metadata(&s) else {
            continue;
        };
        if is_reparse_or_symlink(&s) {
            if let Some(raw) = read_link_resolved(&s) {
                #[cfg(windows)]
                let _ = junction::create(&raw, &d);
                #[cfg(not(windows))]
                let _ = std::os::unix::fs::symlink(&raw, &d);
            }
            continue;
        }
        if meta.is_dir() {
            copy_tree(&s, &d)?;
        } else {
            fs::copy(&s, &d)?;
            clear_readonly(&d);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = meta.permissions().mode();
                let new_mode = if mode & 0o111 != 0 { 0o755 } else { 0o644 };
                let _ = fs::set_permissions(&d, fs::Permissions::from_mode(new_mode));
            }
        }
    }
    Ok(())
}

// ---------- Reconcile State Machine ----------

pub fn observe(entry: Option<&DiskEntry>, skill: &SkillRecord, tracked_hash: Option<&str>) -> Observed {
    let Some(e) = entry else {
        return Observed::Absent;
    };
    match e.kind {
        EntryKind::BrokenLink => Observed::BrokenLink,
        EntryKind::Link => {
            if let Some(lt) = &e.link_target {
                if same_path(lt, &skill.vault_path) {
                    Observed::LinkToVault
                } else {
                    Observed::LinkElsewhere
                }
            } else {
                Observed::LinkElsewhere
            }
        }
        EntryKind::Copy => {
            if tracked_hash.is_some_and(|h| h == skill.hash) {
                Observed::TrackedCopyClean
            } else {
                Observed::TrackedCopyDiverged
            }
        }
        EntryKind::File => Observed::ExternalFile,
        EntryKind::Real => Observed::ExternalRealDir,
    }
}

pub fn plan_toggle(
    skill: &SkillRecord,
    target: &Target,
    entry: Option<&DiskEntry>,
    want_enabled: bool,
    tracked_hash: Option<&str>,
) -> PlanStep {
    let obs = observe(entry, skill, tracked_hash);
    if target.readonly {
        return PlanStep {
            skill_id: skill.id.clone(),
            target_id: target.id.clone(),
            action: PlanAction::Conflict,
            observed: obs,
            reason: "只读来源，不可启停".to_string(),
        };
    }
    let broken_owned = obs == Observed::BrokenLink
        && entry
            .and_then(|e| e.link_target.as_deref())
            .is_some_and(|lt| same_path(lt, &skill.vault_path));

    if want_enabled {
        if obs == Observed::LinkToVault || obs == Observed::TrackedCopyClean {
            return PlanStep {
                skill_id: skill.id.clone(),
                target_id: target.id.clone(),
                action: PlanAction::Noop,
                observed: obs,
                reason: "已启用（幂等）".to_string(),
            };
        }
        if obs == Observed::Absent || broken_owned {
            return PlanStep {
                skill_id: skill.id.clone(),
                target_id: target.id.clone(),
                action: PlanAction::EnsureLink,
                observed: obs,
                reason: if broken_owned {
                    "修复失效的自有链接".to_string()
                } else {
                    "创建链接部署".to_string()
                },
            };
        }
        return PlanStep {
            skill_id: skill.id.clone(),
            target_id: target.id.clone(),
            action: PlanAction::Conflict,
            observed: obs,
            reason: format!("目标位置存在 {}，拒绝覆盖", obs.as_str()),
        };
    }

    if obs == Observed::Absent {
        return PlanStep {
            skill_id: skill.id.clone(),
            target_id: target.id.clone(),
            action: PlanAction::Noop,
            observed: obs,
            reason: "已停用（幂等）".to_string(),
        };
    }
    if obs == Observed::LinkToVault || obs == Observed::TrackedCopyClean || broken_owned {
        return PlanStep {
            skill_id: skill.id.clone(),
            target_id: target.id.clone(),
            action: PlanAction::EnsureAbsent,
            observed: obs,
            reason: "移除自有部署".to_string(),
        };
    }
    PlanStep {
        skill_id: skill.id.clone(),
        target_id: target.id.clone(),
        action: PlanAction::Conflict,
        observed: obs,
        reason: format!("{} 不是自有部署，拒绝自动删除", obs.as_str()),
    }
}

pub fn deployment_state(
    skill: &SkillRecord,
    target: &Target,
    entry: Option<&DiskEntry>,
    tracked_hash: Option<&str>,
) -> Deployment {
    let obs = observe(entry, skill, tracked_hash);
    let state = match obs {
        Observed::Absent => DeployState::Disabled,
        Observed::LinkToVault | Observed::TrackedCopyClean => DeployState::Enabled,
        Observed::BrokenLink => DeployState::Broken,
        Observed::ExternalRealDir | Observed::PluginReadonly => DeployState::External,
        Observed::LinkElsewhere
        | Observed::TrackedCopyDiverged
        | Observed::ExternalFile
        | Observed::UnknownError => DeployState::Conflict,
    };
    let link_kind = match obs {
        Observed::LinkToVault => Some(if is_windows() {
            LinkKind::Junction
        } else {
            LinkKind::Symlink
        }),
        Observed::TrackedCopyClean => Some(LinkKind::Copy),
        _ => None,
    };
    Deployment {
        skill_id: skill.id.clone(),
        target_id: target.id.clone(),
        state,
        detail: Some(obs.as_str().to_string()),
        link_kind,
    }
}

pub fn preset_diff(
    preset_skill_ids: &[String],
    current_enabled: &HashSet<String>,
    mode: &str,
    always_on: &[String],
) -> (Vec<String>, Vec<String>) {
    let mut want_seen = HashSet::new();
    let mut enable = Vec::new();
    for id in preset_skill_ids {
        if want_seen.insert(id.clone()) && !current_enabled.contains(id) {
            enable.push(id.clone());
        }
    }
    let mut disable = Vec::new();
    if mode == "switch" {
        let mut cur_vec: Vec<&String> = current_enabled.iter().collect();
        cur_vec.sort();
        for id in cur_vec {
            if !want_seen.contains(id) && !always_on.contains(id) {
                disable.push(id.clone());
            }
        }
    }
    (enable, disable)
}
