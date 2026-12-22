use notify_debouncer_mini::{new_debouncer, notify::RecursiveMode, DebounceEventResult};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub struct FsWatcherHandle {
    _stop_tx: mpsc::Sender<()>,
}

/// Start a resilient debounced filesystem watcher for existing target and vault directories.
/// If any path cannot be watched (e.g. doesn't exist yet or OS watch limit), it degrades gracefully
/// without blocking app startup.
pub fn start_watcher(app: AppHandle, paths: Vec<PathBuf>) -> Option<FsWatcherHandle> {
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let app_clone = app.clone();

    let res = std::thread::Builder::new()
        .name("kura-fs-watcher".to_string())
        .spawn(move || {
            let emit_handle = app_clone.clone();
            let mut debouncer = match new_debouncer(
                Duration::from_millis(350),
                move |res: DebounceEventResult| {
                    if let Ok(events) = res {
                        let changed: Vec<String> = events
                            .into_iter()
                            .map(|e| e.path.to_string_lossy().to_string())
                            .take(32)
                            .collect();
                        if !changed.is_empty() {
                            let _ = emit_handle.emit("kura://fs-changed", changed);
                        }
                    }
                },
            ) {
                Ok(d) => d,
                Err(_) => return,
            };

            for p in paths {
                if p.exists() && p.is_dir() {
                    let _ = debouncer.watcher().watch(&p, RecursiveMode::NonRecursive);
                }
            }

            let _ = stop_rx.recv();
        });

    res.ok().map(|_| FsWatcherHandle { _stop_tx: stop_tx })
}
