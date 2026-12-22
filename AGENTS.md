# Kura Engineering Standards (AGENTS.md)

## Product Scope
Kura is a lightweight Windows desktop **Agent Context Manager** with strictly four responsibilities:
1. **Observe** context token overhead per Agent.
2. **Allocate** Skills and MCP servers directly from the Workspace.
3. **Archive** unused Skills safely in an isolated central Vault.
4. **Switch** between Context Profiles with explicit pre-apply diffs.

Keep navigation strictly to three primary spaces (`工作台`, `资源仓库`, `配置套装`) plus two bottom utilities (`操作记录`, `设置`). Do not turn Kura into a bloated generic AI platform.

## Architecture & Module Boundaries
- **Frontend (`src/`)**: React 19 + TypeScript + Vite + Tailwind CSS v4.
  - `src/app/` — Thin application shell & resizable sidebar.
  - `src/features/` — `workspace`, `vault`, `profiles`, `history`, `settings`, `onboarding`.
  - `src/design-system/` — Tokens (`tokens.css`) and minimal UI primitives (`primitives.tsx`).
  - `src/stores/` — Optimistic UI state with per-resource pending scopes (no global busy lock).
  - `src/services/` — Typed Tauri 2 IPC client (`kuraApi.ts`).
- **Backend (`src-tauri/src/`)**: Tauri 2 + Rust.
  - `domain/` — Core serde contracts (`schemaVersion: 2`, backward-compatible with v1).
  - `agents/` — 12-Agent registry, real auto-detection, and minimal-diff MCP config engine (`toml_edit` + JSON).
  - `filesystem/` — Windows NTFS junction / Unix symlink ops, safe non-recursive link removal, custom safe tree deletion, SHA-256 hashing, debounced watcher.
  - `storage/` — Atomic write + `fsync` + `.bak` recovery + corrupt state quarantine + WAL crash recovery.
  - `transaction/` — Deadlock-free `ScopeLocker` for per-target / per-resource serialization.
  - `migration/` — Idempotent Electron `userData` and legacy `SkillVault` migration.
  - `commands/` — Thin least-privilege Tauri commands (no arbitrary shell or arbitrary file writes).

## Non-Negotiable Safety Invariants
1. **Never use `std::fs::remove_dir_all`** anywhere in `src-tauri/src/` — always use `filesystem::remove_tree_safe` so junctions/symlinks are never traversed into the Vault.
2. **Never delete real external directories** automatically. Verify link type + resolved target before removing any link via `safe_remove_link`.
3. **Never write MCP configs without SHA-256 concurrency verification** and key-count/shrink guards. Never expose API keys, env vars, or headers in logs or frontend snapshots.
4. **Always enforce single-instance** (`tauri-plugin-single-instance`) before opening `Store` or writing disk state.
5. **Never fake toggles** for read-only Agents (Cursor/Copilot/Trae MCP), legacy residual directories, index-only Skills, or system baseline items.

## Three-Tier Verification Workflow
Avoid running full release builds for small local edits:
1. **Local edit**: `npm run typecheck` (frontend) or `cargo check --manifest-path src-tauri/Cargo.toml` (backend).
2. **Cross-module change**: `npm run test:all` (`tsc --noEmit` + `vitest run` + `cargo test`).
3. **Release build**: `npm run build:frontend && npm run tauri:build` (verified on Windows x64 via CI `windows-latest` with real NTFS junctions).
