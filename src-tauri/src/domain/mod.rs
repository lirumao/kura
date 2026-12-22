use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const PRODUCT_NAME: &str = "Kura";
pub const LEGACY_PRODUCT_NAME: &str = "SkillVault";
pub const BACKUP_SUFFIX: &str = ".kura-backup";
pub const LEGACY_BACKUP_SUFFIX: &str = ".skillvault-backup";
pub const CURRENT_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LinkKind {
    Junction,
    Symlink,
    Copy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub vault_path: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub imported_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default = "default_true")]
    pub managed: bool,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub body_tokens: u64,
    #[serde(default)]
    pub resident_tokens: u64,
    #[serde(default)]
    pub file_count: u64,
    #[serde(default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub health: Vec<String>,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub has_scripts: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub label: String,
    pub path: String,
    #[serde(default)]
    pub agents: Vec<String>,
    #[serde(default = "default_target_kind")]
    pub kind: String, // "shared" | "agent" | "custom"
    #[serde(default)]
    pub readonly: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_policy: Option<String>, // "link" | "copy"
}

fn default_target_kind() -> String {
    "custom".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EntryKind {
    Real,
    Link,
    BrokenLink,
    Copy,
    File,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskEntry {
    pub target_id: String,
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resident_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeployState {
    Enabled,
    Disabled,
    Conflict,
    Broken,
    External,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub skill_id: String,
    pub target_id: String,
    pub state: DeployState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_kind: Option<LinkKind>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub skill_ids: Vec<String>,
    #[serde(default)]
    pub target_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// Keyed by "Agent::serverName" -> desired enabled boolean
    #[serde(default)]
    pub mcp_states: HashMap<String, bool>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum InverseOp {
    RemoveLink {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
    },
    CreateLink {
        path: String,
        target: String,
    },
    RestoreDir {
        from: String,
        to: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target: Option<String>,
    },
    CreateCopy {
        path: String,
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hash: Option<String>,
    },
    RemoveCopy {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hash: Option<String>,
    },
    ToggleMcp {
        agent: String,
        server: String,
        want: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: String,
    pub at: String,
    pub op: String,
    pub summary: String,
    pub status: String, // "intent" | "done" | "failed" | "undone"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inverse: Option<Vec<InverseOp>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub vault_path: String,
    #[serde(default)]
    pub custom_targets: Vec<Target>,
    #[serde(default = "default_theme")]
    pub theme: String, // "light" | "dark" | "system"
    #[serde(default = "default_window_preset")]
    pub window_preset: u64,
    #[serde(default)]
    pub always_on: Vec<String>,
    #[serde(default)]
    pub last_agent: String,
    #[serde(default)]
    pub onboarding_done: bool,
}

fn default_theme() -> String {
    "system".to_string()
}

fn default_window_preset() -> u64 {
    200_000
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub skills: Vec<SkillRecord>,
    #[serde(default)]
    pub presets: Vec<Preset>,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub log: Vec<LogEntry>,
    #[serde(default)]
    pub tracked_copies: HashMap<String, String>,
}

fn default_schema_version() -> u32 {
    CURRENT_SCHEMA_VERSION
}

impl AppState {
    pub fn default_with_vault(vault_path: String) -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            skills: Vec::new(),
            presets: Vec::new(),
            settings: Settings {
                vault_path,
                custom_targets: Vec::new(),
                theme: "system".to_string(),
                window_preset: 200_000,
                always_on: Vec::new(),
                last_agent: String::new(),
                onboarding_done: false,
            },
            log: Vec::new(),
            tracked_copies: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSource {
    pub id: String,
    pub kind: String, // "baseline" | "skill" | "mcp" | "memory" | "subagent" | "plugin" | "hook"
    pub agent: String,
    pub label: String,
    pub nominal_tokens: u64,
    pub resident_tokens: u64,
    pub enabled: bool,
    pub toggleable: bool,
    pub estimated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_kind: Option<EntryKind>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillBudgetRule {
    pub fraction: f64,
    pub tokens: u64,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub name: String,
    pub detected: bool,
    pub primary_target_id: String,
    pub scan_target_ids: Vec<String>,
    pub uses_shared_dir: bool,
    pub timing: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_listing_budget: Option<SkillBudgetRule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub name: String,
    pub kind: String,
    pub detail: String,
    #[serde(default)]
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredGroup {
    pub name: String,
    pub description: String,
    pub tokens: u64,
    pub locations: Vec<DiskEntry>,
    pub known: bool,
    pub has_content_conflict: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictLocationDiff {
    pub target_id: String,
    pub target_label: String,
    pub path: String,
    pub kind: EntryKind,
    pub hash: String,
    pub file_count: u64,
    pub size_bytes: u64,
    pub updated_at: String,
    pub matches_vault: bool,
    pub skill_md_preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDetail {
    pub skill: SkillRecord,
    pub markdown: String,
    pub files: Vec<String>,
    pub conflict_diffs: Vec<ConflictLocationDiff>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchToggleItem {
    pub skill_id: String,
    pub target_id: String,
    pub want: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItemResult {
    pub ok: bool,
    pub label: String,
    pub msg: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileChangeItem {
    pub kind: String, // "skill" | "mcp"
    pub action: String, // "enable" | "disable" | "blocked"
    pub name: String,
    pub target_label: String,
    pub token_delta: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDiffPreview {
    pub profile_id: String,
    pub profile_name: String,
    pub mode: String, // "add" | "switch"
    pub enable: Vec<ProfileChangeItem>,
    pub disable: Vec<ProfileChangeItem>,
    pub blocked: Vec<ProfileChangeItem>,
    pub protected_always_on: Vec<String>,
    pub token_delta: i64,
    pub affected_agents: Vec<String>,
    pub reload_required_agents: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub state: AppState,
    pub targets: Vec<Target>,
    pub agents: Vec<AgentInfo>,
    pub entries: Vec<DiskEntry>,
    pub deployments: Vec<Deployment>,
    pub warnings: Vec<String>,
    pub conflicts: Vec<Conflict>,
    pub context: Vec<ContextSource>,
    pub recovered_from_backup: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migrated_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrupt_warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillMetaPatch {
    pub skill_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub favorite: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatePatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub presets: Option<Vec<Preset>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Settings>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Observed {
    Absent,
    LinkToVault,
    LinkElsewhere,
    BrokenLink,
    TrackedCopyClean,
    TrackedCopyDiverged,
    ExternalRealDir,
    ExternalFile,
    PluginReadonly,
    UnknownError,
}

impl Observed {
    pub fn as_str(&self) -> &'static str {
        match self {
            Observed::Absent => "ABSENT",
            Observed::LinkToVault => "LINK_TO_VAULT",
            Observed::LinkElsewhere => "LINK_ELSEWHERE",
            Observed::BrokenLink => "BROKEN_LINK",
            Observed::TrackedCopyClean => "TRACKED_COPY_CLEAN",
            Observed::TrackedCopyDiverged => "TRACKED_COPY_DIVERGED",
            Observed::ExternalRealDir => "EXTERNAL_REAL_DIR",
            Observed::ExternalFile => "EXTERNAL_FILE",
            Observed::PluginReadonly => "PLUGIN_READONLY",
            Observed::UnknownError => "UNKNOWN_ERROR",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanAction {
    EnsureLink,
    EnsureAbsent,
    Noop,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanStep {
    pub skill_id: String,
    pub target_id: String,
    pub action: PlanAction,
    pub observed: Observed,
    pub reason: String,
}

#[derive(Debug, thiserror::Error)]
pub enum KuraError {
    #[error("{0}")]
    Message(String),
    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON 错误: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, KuraError>;
