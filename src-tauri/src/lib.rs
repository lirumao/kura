pub mod agents;
pub mod commands;
pub mod context;
pub mod domain;
pub mod filesystem;
pub mod migration;
pub mod service;
pub mod storage;
pub mod transaction;

use commands::AppContext;
use filesystem::watcher::{start_watcher, FsWatcherHandle};
use service::Service;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

pub struct WatcherState(pub Mutex<Option<FsWatcherHandle>>);

pub fn build_tray_menu(app: &AppHandle, service: &Service) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let show = MenuItem::with_id(app, "show", "打开 Kura", true, None::<&str>)?;
    menu.append(&show)?;

    let presets = service.state_clone().presets;
    if !presets.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        for p in presets.iter().take(8) {
            let item = MenuItem::with_id(
                app,
                format!("profile:{}", p.id),
                format!("切换套装：{}", p.name),
                true,
                None::<&str>,
            )?;
            menu.append(&item)?;
        }
    }

    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let quit = MenuItem::with_id(app, "quit", "退出 Kura", true, None::<&str>)?;
    menu.append(&quit)?;
    Ok(menu)
}

pub fn rebuild_tray_menu(app: &AppHandle, service: &Service) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let menu = build_tray_menu(app, service)?;
        tray.set_menu(Some(menu))?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Single-instance MUST be registered FIRST before any store/disk access!
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let app_data = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let service = Arc::new(
                Service::new(app_data)
                    .map_err(|e| std::io::Error::other(e.to_string()))?,
            );

            // Collect watchable directories (existing targets + vault)
            let mut watch_paths: Vec<PathBuf> = service
                .targets()
                .into_iter()
                .map(|t| PathBuf::from(t.path))
                .collect();
            watch_paths.push(service.vault_path());
            let watcher = start_watcher(app.handle().clone(), watch_paths);
            app.manage(WatcherState(Mutex::new(watcher)));

            // Setup System Tray with quick Context Profile switching
            if let Ok(menu) = build_tray_menu(app.handle(), &service) {
                let svc_for_tray = service.clone();
                let mut builder = TrayIconBuilder::with_id("main-tray")
                    .menu(&menu)
                    .tooltip("Kura — Agent Context Manager")
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.unminimize();
                                let _ = win.set_focus();
                            }
                        }
                    })
                    .on_menu_event(move |app, event| {
                        let id = event.id().as_ref();
                        if id == "show" {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.unminimize();
                                let _ = win.set_focus();
                            }
                        } else if id == "quit" {
                            app.exit(0);
                        } else if let Some(profile_id) = id.strip_prefix("profile:") {
                            // Route tray profile switch through the exact same safe transaction + WAL service!
                            let svc = svc_for_tray.clone();
                            let pid = profile_id.to_string();
                            let app_h = app.clone();
                            tauri::async_runtime::spawn(async move {
                                let res = svc.apply_profile(&pid, "switch").await;
                                let _ = app_h.emit(
                                    "kura://tray-profile-applied",
                                    serde_json::json!({
                                        "profileId": pid,
                                        "ok": res.is_ok(),
                                        "count": res.as_ref().map(|v| v.len()).unwrap_or(0),
                                    }),
                                );
                            });
                        }
                    });
                if let Some(icon) = app.default_window_icon().cloned() {
                    builder = builder.icon(icon);
                }
                let _ = builder.build(app);
            }

            app.manage(AppContext { service });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::snapshot,
            commands::discover,
            commands::takeover,
            commands::index_only,
            commands::toggle_skill,
            commands::batch_toggle,
            commands::toggle_mcp,
            commands::undo_operation,
            commands::delete_skill,
            commands::skill_detail,
            commands::update_skill_meta,
            commands::save_state,
            commands::preview_profile,
            commands::apply_profile,
            commands::seed_demo,
            commands::open_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kura");
}
