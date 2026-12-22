<p align="center">
  <img src="build/icon.svg" width="96" alt="Kura">
</p>

<h1 align="center">Kura</h1>

<p align="center">
  <strong>AI Agent 上下文资源管理器</strong><br>
  把暂时不用的 Skills 收进仓库，给你的 AI Agent 腾出清醒的上下文。
</p>

<p align="center">
  Windows 桌面端 · Tauri 2 + Rust 原生内核 · 适配 12 款主流 AI Agent
</p>

<br>

![Kura 工作台](docs/workspace.png)

## 为什么我做了 Kura

如果你同时在用 Claude Code、Codex、Cursor、Gemini CLI 或其他 AI 编程助手，大概率遇到过同一个困扰：

网上的好 Skill 越来越多，MCP 工具越装越顺手——结果不知不觉装了三四十个。但你还没敲下第一个问题，每个 Skill 的名字和描述就已经常驻在系统提示词里了；一个 MCP Server 动辄又吃掉 1,000 到 5,000 tokens。在 Claude Code（v2.1.129+）里，默认留给 Skill 列表的预算只有上下文窗口的 **1%**，超出之后描述会被直接截断，Skill 压根不会自动触发。

删掉吧，下次要用还得重新找；留着吧，每轮对话都在白白挤占宝贵的上下文注意力。

**Kura（蔵，日语里“仓库”的意思）** 就是为了解决这一件小而真实的事而生的：

> 把你收集的 Skills 本体安安静静收在一个**任何 Agent 都扫描不到的中央仓库**里。  
> 用哪个，就在对应的 Agent 目录里建一条轻量链接（NTFS Junction / 追踪拷贝）；不用了，只撤掉链接，本体稳稳留在仓库里，永远只有一份。

Kura 2.0 用 **Tauri 2 + Rust** 完整重写了内核，甩掉了过去上百兆的 Electron 运行时，也把界面彻底收敛成三个一眼就能懂的空间。

---

## Kura 能帮你做这四件事

### 1. 看清上下文花在了哪（Observe）
打开就是**工作台**。顶部自动识别这台电脑上真正装了哪些 Agent，切换 Agent 就能看到它当前的估算常驻 Token 占用、上下文窗口真实占比（绝不夸大小比例）、以及每一类开销（Skills、MCP、记忆文件、系统基线）各占多少。如果 Claude Code 的 Skill 列表超出你的预算规则，它会直接告诉你原因。

### 2. 当场调配，边试边看（Allocate）
不用在好几个页面之间跳来跳去。在工作台里就能直接启停 Skills 和 MCP 开关，预算数字实时联动；拿不准关掉哪些合适，点一下**「模拟调整」**，先勾选试算能释放多少 tokens、会影响到哪些共用 `.agents` 目录的 Agent，满意了再一键确认应用——或者顺手存成一套配置。

![资源仓库与检视面板](docs/vault.png)

### 3. 把所有 Skills 当作长期资产收好（Archive）
**资源仓库**用清爽的紧凑列表收拢你所有的 Skills：自动扫描本机已有目录并安全接管，支持搜索（`Ctrl+F`）、收藏、标签、备注和批量操作。点中任意一项，右侧展开可调宽度的检视面板，直接看渲染好的 `SKILL.md` 正文、文件清单、真实磁盘路径和跨 Agent 部署状态。

### 4. 一键切换工作场景（Switch）
写代码时开代码审查与 GitHub MCP，写文档调研时换成 PDF 与调研 Skills——在**配置套装**里把常用的 Skills 和 MCP 组合存成工作场景，还能设置「常驻保护」防止关键技能被误关。每次切换前，Kura 会把**将启用哪些、将停用哪些、Token 增减多少、影响哪些 Agent、哪些需要重启生效**逐项摊开给你确认，也支持从系统托盘一键切换。

![配置套装变更预览](docs/profiles.png)

---

## 为什么你可以放心把目录交给它

管理本地配置文件最怕的就是“黑盒乱动”和“一删删错”。Kura 在安全上从第一天起就立了死规矩：

- **绝不穿透删除仓库本体**：Rust 后端全仓禁用 `std::fs::remove_dir_all`，删除链接前必须校验链接类型与真实指向，外部真实目录永不自动删除。
- **接管前验指纹、留备份**：接管本机已有 Skill 时，先复制到仓库并校验 SHA-256 哈希，再把原目录改名备份后回链；多处同名但内容不同会主动中止，绝不静默覆盖。
- **对特殊 Agent 说实话**：Kiro 与 Antigravity 不跟随 NTFS Junction，Kura 为它们部署**可追踪拷贝**，停用前校验内容未被外部修改；旧版残留目录只读提示，避免“以为关了其实还在加载”。
- **MCP 只改开关字段**：Codex 使用 `toml_edit` 保留注释与格式，JSON 配置写入前校验 SHA-256 并发修改与键数异常，**API Key、环境变量与密钥永不进入界面和日志**。没有官方开关字段的 Agent（Cursor、Copilot、Trae）只读展示，绝不伪造假开关。
- **先记账，再动手，随时可撤销**：所有变更先落盘 WAL（`wal.jsonl`）并 `fsync`，异常中断重启后自动对账恢复，已完成的变更随时可在「操作记录」里一键撤销。

---

## 支持的 12 款 AI Agent

逐家核对官方文档与真实目录行为：

| Agent | Skill 目录 | 共享 `.agents` | MCP 配置 | MCP 开关支持 | 生效方式 |
|---|---|---|---|---|---|
| **Claude Code** | `~/.claude/skills` | 否 | `~/.claude.json` | 按项目禁用列表 | Skill 热更新；MCP 新会话 |
| **Codex** | `~/.agents/skills` | 本身即共享目录 | `~/.codex/config.toml` | `enabled`（`toml_edit` 保注释） | 自动检测或重启 |
| **Cursor** | `~/.cursor/skills` | 是（另兼容 Claude/Codex） | `~/.cursor/mcp.json` | 只读展示（无官方字段） | 重启 |
| **Gemini CLI** | `~/.gemini/skills` | 是 | `~/.gemini/settings.json` | `excluded` + enablement 同步 | `/skills reload` |
| **Antigravity** | `~/.gemini/config/skills` | 工作区内 | `~/.gemini/config/mcp_config.json` | `disabled`（Skill 走追踪拷贝） | 新会话 |
| **Copilot** | `~/.copilot/skills` | 是 | `~/.copilot/mcp-config.json` | 只读展示（无官方字段） | `/skills reload` |
| **OpenCode** | `~/.config/opencode/skills` | 是 | `opencode.json` | `disabled` / `enabled` | 新会话 |
| **Windsurf / Devin** | `%APPDATA%\devin\skills` | 是 | 新旧两份 `mcp_config.json` 同步 | `disabled` | 新会话 |
| **Cline** | `~/.cline/skills` | 是 | CLI 与 IDE 双文件同步 | `disabled` | 重载窗口 |
| **Roo Code** | `~/.roo/skills` | 是 | IDE globalStorage | `disabled` | 热更新 |
| **Kiro** | `~/.kiro/skills` | CLI 是 | `~/.kiro/settings/mcp.json` | `disabled`（Skill 走追踪拷贝） | 保存即重连 |
| **Trae / Trae CN** | `~/.trae/skills`、`~/.trae-cn/skills` | 否（全局） | `%APPDATA%\Trae\User\mcp.json` | 只读展示（无官方字段） | 新对话 |

---

## 深色模式与桌面体验

深色模式采用低疲劳的石墨灰色阶（不是刺眼的纯黑），支持浅色 / 深色 / 跟随系统；内置 `Ctrl+K` 全局命令面板、`Ctrl+F` 页内搜索、右键菜单、可拖动侧边栏与检视面板，并优先复用 Windows 原生窗口标题栏与 Snap Layout 体验。

![Kura 深色模式](docs/dark.png)

---

## 安装与从 1.x 升级

- **Windows 安装版**：在 [Releases](https://github.com/lirumao/kura/releases) 下载 `Kura-Setup-2.0.0-x64.exe` 运行（复用系统自带 WebView2 Evergreen，不捆绑 Chromium）。
- **Windows 便携版**：下载 `Kura-Portable-2.0.0-x64.zip` 解压后直接运行 `Kura.exe`。
- **关于 SmartScreen**：开源版暂未配备商业代码签名证书，首次运行若弹出 Windows SmartScreen 提示，点「更多信息 → 仍要运行」即可。
- **从 Kura 1.x / SkillVault 升级**：首次启动 Kura 2.0 会自动无损迁移旧版 `state.json`、仓库位置、套装与日志，并保留原文件备份，不需要重新导入已有 Skills（详见 [架构与迁移说明](docs/ARCHITECTURE.md)）。

---

## 本地开发

前置要求：Node.js 20+、Rust Stable（Windows 上自带 WebView2；Linux 需 `libwebkit2gtk-4.1-dev` 与 `libayatana-appindicator3-dev`）。

```bash
npm install
npm run typecheck       # 前端 TypeScript 类型检查
npm run test:all        # 前端 Vitest + Rust 全套集成与安全测试
npm run tauri:dev       # 启动 Tauri 2 桌面端开发模式
npm run tauri:build     # 构建正式安装包
```

更多工程规范、安全红线与分层验证流程见 [AGENTS.md](AGENTS.md)，架构与实测数据见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 许可证

MIT
