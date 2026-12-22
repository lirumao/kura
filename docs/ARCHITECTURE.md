# Kura 2.0 架构、迁移与实测说明

## 1. 架构总览

Kura 2.0 从 Electron 33 + Node.js 重构为 **Tauri 2 + Rust + React 19 + TypeScript**：

- **前端 (`src/`)**：薄壳 + 按领域拆分（`workspace`、`vault`、`profiles`、`history`、`settings`、`onboarding`），单一 Design Tokens 文件（`src/design-system/tokens.css`）与零冗余基础组件（`src/design-system/primitives.tsx`）。移除 `@appica/ui-react`、`motion`、`radix-ui` 重复依赖与整页 `AnimatePresence mode="wait"` 阻塞动画。
- **后端 (`src-tauri/src/`)**：
  - `domain/`：统一 Serde 契约（`schemaVersion: 2`，向后兼容 v1）。
  - `agents/`：12 家 Agent 注册表、本机真实安装检测、基于 `toml_edit` 与 JSON 最小 diff 的 MCP 引擎。
  - `filesystem/`：Windows 原生 NTFS Junction（`junction` crate）与 Unix Symlink、非递归安全删链（`safe_remove_link`）、防穿透整树删除（`remove_tree_safe`）、SHA-256 树哈希、防抖目录监听（`notify-debouncer-mini`）。
  - `storage/`：临时文件 + `sync_all()` + `.bak` 原子持久化；无有效备份的损坏状态自动隔离至 `state.json.corrupt-<ts>` 并在界面显式告警。
  - `transaction/`：无死锁按序加锁器（`ScopeLocker`），按 `target` / `skill` / `mcp` 作用域串行化冲突写操作，取消全局 `busy` 锁。
  - `migration/`：幂等迁移旧版 Electron `userData`（`Kura` / `SkillVault`）。
  - `commands/`：最小权限 Tauri IPC 命令与 `capabilities/default.json` 权限白名单，不暴露任意 Shell 或任意文件写能力。

## 2. 迁移与回滚说明（1.x Electron → 2.0 Tauri）

### 自动迁移行为
1. 首次启动 Kura 2.0 时，在完成单实例检查后自动检测旧版 Electron `userData` 目录（Windows 下为 `%APPDATA%\Kura` / `%APPDATA%\SkillVault`；Linux 下为 `~/.config/Kura` / `~/.config/SkillVault`）。
2. 若新版数据目录尚无有效 `state.json`，则复制旧版 `state.json`、`state.json.bak` 与 `wal.jsonl` 至新版目录，同时在 `migration-backup/<timestamp>/` 留存原始快照。
3. **保护原则**：
   - 幂等：新版目录已有有效 `state.json` 时绝不覆盖。
   - 不删旧文件：旧版目录完整保留，便于回滚。
   - 不自动重部署：保留原有 `vaultPath`、Skill ID、内容哈希、`trackedCopies`、`presets`、`alwaysOn` 与操作日志，不擅自修改任何 Agent 目录。
   - `Schema v1 → v2` 自动补齐新增字段默认值（`favorite`、`notes`、`updatedAt`、`mcpStates`、`lastAgent`、`onboardingDone`）。

### 回滚方法
如需退回 1.x 版本：
1. 关闭 Kura 2.0（确认系统托盘已退出，避免新旧版本并行操作同一仓库）。
2. 重新启动旧版 Kura 1.0，其原 `userData` 与中央仓库 `vault` 均未被删除或破坏。

## 3. 迁移前后实测数据对比

以下数据均来自本仓库真实构建与测试执行结果（测试环境：Ubuntu 24.04 x86_64，Node.js 22.23.5，Rust 1.100.0）：

| 指标 | Kura 1.0 (Electron 33) | Kura 2.0 (Tauri 2 + Rust) | 变化 |
|---|---|---|---|
| 前端 JS 产物体积 (`dist/assets/*.js`) | 647.54 kB (gzip 209.78 kB) | 350.24 kB (gzip 102.11 kB) | **-45.9% (-51.3% gzip)** |
| 前端 CSS 产物体积 (`dist/assets/*.css`) | 92.73 kB (gzip 14.76 kB) | 31.44 kB (gzip 6.62 kB) | **-66.1% (-55.1% gzip)** |
| 前端总静态目录 (`dist/`) | 740 KB | 408 KB | **-44.9%** |
| npm 依赖树 (`node_modules`) | 631 包 / 561 MB | 138 包 / 200 MB | **-498 包 / -64.4%** |
| Linux Release 原生二进制（含内嵌前端） | N/A (Electron 打包 ~250–300 MB 解压) | **7.2 MB** (`lto="thin"`, `opt-level="s"`, `strip=true`) | 脱离 Chromium 捆绑 |
| 200 Skills 规模全量快照 + 增量启停 | 每次开关全量重扫 | 单元测试实测全量快照 + 单项增量启停总耗时 < 1.1s | 增量按受影响目录验证 |
| 自动化测试结果 | Vitest 112 tests | Vitest 4 tests + Rust 12 集成/安全/压测套件（全部通过） | 覆盖 WAL 断电截断与 12 Agent |

## 4. 已知限制与待 Windows 实机验证项

- **Windows 安装包与实机基准**：当前重构与验证在 Linux 开发容器内完成，已配置 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 在 `windows-latest` 上执行真实 NTFS Junction 集成测试、构建 NSIS 安装包（`downloadBootstrapper` 模式，不捆绑固定版 WebView2 Runtime）与免安装便携版 ZIP。Windows 实机冷启动/热启动毫秒数、进程树内存占用、DPI 缩放与系统托盘/Snap Layout 交互需以 `windows-latest` CI 产物与 Windows 实机运行实测为准，本文不作虚构估算。
- **代码签名**：开源版本默认未配备商业代码签名证书，Windows SmartScreen 可能会提示未知发布者；打包配置不伪造发布者身份。
- **只读 Agent MCP**：Cursor、Copilot、Trae / Trae CN 官方配置格式不提供可靠的外部禁用开关字段，Kura 严格只读展示，不伪造开关。
