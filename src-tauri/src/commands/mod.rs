use crate::domain::{
    BatchItemResult, BatchToggleItem, DiscoveredGroup, ProfileDiffPreview, SkillDetail,
    SkillMetaPatch, SkillRecord, Snapshot, StatePatch,
};
use crate::service::Service;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

pub struct AppContext {
    pub service: Arc<Service>,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub msg: String,
    pub log_id: Option<String>,
}

#[tauri::command]
pub async fn snapshot(ctx: State<'_, AppContext>) -> Result<Snapshot, String> {
    let svc = ctx.service.clone();
    tokio::task::spawn_blocking(move || svc.snapshot())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn discover(ctx: State<'_, AppContext>) -> Result<Vec<DiscoveredGroup>, String> {
    let svc = ctx.service.clone();
    tokio::task::spawn_blocking(move || svc.discover())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn takeover(ctx: State<'_, AppContext>, name: String) -> Result<String, String> {
    ctx.service.takeover(&name).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn index_only(ctx: State<'_, AppContext>, name: String) -> Result<String, String> {
    ctx.service
        .index_only(&name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn toggle_skill(
    ctx: State<'_, AppContext>,
    skill_id: String,
    target_id: String,
    want: bool,
) -> Result<ActionResult, String> {
    let (msg, log_id) = ctx
        .service
        .toggle(&skill_id, &target_id, want)
        .await
        .map_err(|e| e.to_string())?;
    Ok(ActionResult { msg, log_id })
}

#[tauri::command]
pub async fn batch_toggle(
    ctx: State<'_, AppContext>,
    items: Vec<BatchToggleItem>,
) -> Result<Vec<BatchItemResult>, String> {
    Ok(ctx.service.batch_toggle(items).await)
}

#[tauri::command]
pub async fn toggle_mcp(
    ctx: State<'_, AppContext>,
    agent: String,
    server: String,
    want: bool,
) -> Result<ActionResult, String> {
    let (msg, log_id) = ctx
        .service
        .toggle_mcp_logged(&agent, &server, want)
        .await
        .map_err(|e| e.to_string())?;
    Ok(ActionResult {
        msg,
        log_id: Some(log_id),
    })
}

#[tauri::command]
pub async fn undo_operation(ctx: State<'_, AppContext>, log_id: String) -> Result<String, String> {
    ctx.service.undo(&log_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_skill(ctx: State<'_, AppContext>, skill_id: String) -> Result<String, String> {
    ctx.service
        .delete_skill(&skill_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn skill_detail(
    ctx: State<'_, AppContext>,
    skill_id: String,
) -> Result<SkillDetail, String> {
    let svc = ctx.service.clone();
    tokio::task::spawn_blocking(move || svc.detail(&skill_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_skill_meta(
    ctx: State<'_, AppContext>,
    patch: SkillMetaPatch,
) -> Result<SkillRecord, String> {
    ctx.service
        .update_skill_meta(patch)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_state(
    app: AppHandle,
    ctx: State<'_, AppContext>,
    patch: StatePatch,
) -> Result<String, String> {
    let refresh_tray = patch.presets.is_some();
    let res = ctx.service.save_state(patch).map_err(|e| e.to_string())?;
    if refresh_tray {
        let _ = crate::rebuild_tray_menu(&app, &ctx.service);
    }
    Ok(res)
}

#[tauri::command]
pub async fn preview_profile(
    ctx: State<'_, AppContext>,
    profile_id: String,
    mode: String,
) -> Result<ProfileDiffPreview, String> {
    let svc = ctx.service.clone();
    tokio::task::spawn_blocking(move || svc.preview_profile(&profile_id, &mode))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn apply_profile(
    ctx: State<'_, AppContext>,
    profile_id: String,
    mode: String,
) -> Result<Vec<BatchItemResult>, String> {
    ctx.service
        .apply_profile(&profile_id, &mode)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn seed_demo(ctx: State<'_, AppContext>) -> Result<String, String> {
    ctx.service.seed_demo().await.map_err(|e| e.to_string())
}

/// Safely open ONLY an existing local directory in the OS file explorer.
/// Rejects files, executables, and URLs to prevent arbitrary command execution.
#[tauri::command]
pub async fn open_folder(app: AppHandle, path: String) -> Result<String, String> {
    let p = Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|_| "目录不存在".to_string())?;
    if !meta.is_dir() {
        return Err("只能打开文件夹".to_string());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok("已打开".to_string())
}
