# Changelog

## [2.0.0] - 2026-12-22

### Architecture & Runtime
- Migrated desktop runtime from Electron 33 + Node.js to **Tauri 2 + Rust**, eliminating bundled Chromium and reducing frontend bundle by ~46% JS / ~66% CSS and native release binary to 7.2 MB (Linux x86_64 release; Windows NSIS uses `downloadBootstrapper` WebView2 Evergreen mode).
- Replaced monolithic `App.tsx` with modular feature architecture (`workspace`, `vault`, `profiles`, `history`, `settings`, `onboarding`).
- Added fine-grained per-scope async locking (`ScopeLocker`), debounced filesystem watcher (`notify-debouncer-mini`), system tray quick profile switching, and single-instance enforcement prior to disk I/O.
- Upgraded `state.json` to `schemaVersion: 2` with idempotent migration from Electron 1.x / legacy `SkillVault` and corrupt-state quarantine warnings.

### Product & UX
- Rebuilt navigation into 3 primary spaces (`工作台`, `资源仓库`, `配置套装`) plus 2 utilities (`操作记录`, `设置`).
- Merged context observation with direct resource allocation and in-place What-if Simulation + Save as Profile inside `工作台`.
- Upgraded `资源仓库` to a compact 49px list with multi-select batch actions, tags/favorites/notes, and a split-pane resizable Inspector with race-safe lazy Markdown rendering and conflict diff inspection.
- Upgraded `配置套装` to support Skills + MCP combinations with detailed pre-apply diffs (exact items, token delta, shared-dir blast radius, reload notices, and partial-failure rollback).
- Added 3-stage read-only checkup Onboarding for first-time users.
- Updated Claude Code skill listing budget detection to respect `skillListingBudgetFraction` (default 1% on Claude Code v2.1.129+) and `SLASH_COMMAND_TOOL_CHAR_BUDGET`.
- Unified app, taskbar, tray, installer, and favicon icons from the new Kura storehouse emblem.

## [1.0.0] - Initial Release
- Initial Electron 33 release with 12-Agent registry, central vault, junction/tracked-copy deployment, MCP config toggling, WAL log, and presets.
