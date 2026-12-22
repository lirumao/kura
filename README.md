<p align="center">
  <img src="build/icon.svg" width="112" alt="Kura">
</p>

<h1 align="center">Kura</h1>

<p align="center">不用的 skill 收进仓库，用时再取出来。</p>

<br>

![上下文仪表盘](docs/dashboard.png)

## 为什么

每个 skill 的名字和描述都常驻在 Agent 的上下文里，中位数约 135 tokens。Claude Code 给 skill 列表的预算是窗口的 1%——200k 窗口即 2,000 tokens，大约 14 个平均大小的 skill，超出后描述被截断，skill 不再自动触发。

装 50 个 skill，约 7,000 tokens 还没开始对话就被占掉。MCP server 更贵，一个通常 1,000–5,000 tokens。

Kura 把 skill 本体存放在所有 Agent 都扫描不到的仓库里。启用时在 Agent 目录建 junction（或追踪拷贝），停用时只删链接。仓库里的文件始终只有一份。

## 功能

- **启停** — 每个 skill 对每个目标目录一键启停，状态以磁盘为准
- **上下文仪表盘** — 按 Agent 统计 skill、MCP、记忆文件、系统基线的常驻占用，可模拟开关看变化
- **MCP 开关** — 读写各 Agent 自己的配置格式，只改开关字段
- **预设套装** — 一组 skill 一次切换，应用前显示打开/关掉的数量
- **扫描导入** — 发现各目录里已有的 skill，接管进仓库并回链
- **日志与撤销** — 每次变更可撤销；冲突时拒绝执行并说明原因

![全部 Skill](docs/skills.png)

## Agent 适配

逐家核对官方文档。没有官方开关字段的，只展示不伪造。

| Agent | 全局 skill 目录 | 读共享目录 | MCP 配置 | MCP 开关 | 生效 |
|---|---|---|---|---|---|
| Claude Code | `~/.claude/skills` | 否 | `~/.claude.json` | 按项目禁用列表 | skill 热更新，MCP 新会话 |
| Codex | `~/.agents/skills` | 本身即共享目录 | `~/.codex/config.toml` | `enabled` | 自动检测或重启 |
| Cursor | `~/.cursor/skills` | 是，另兼容 Claude/Codex 目录 | `~/.cursor/mcp.json` | 无官方字段，只展示 | 重启 |
| Gemini CLI | `~/.gemini/skills` | 是（别名） | `~/.gemini/settings.json` | excluded + enablement 文件 | `/skills reload` |
| Antigravity | `~/.gemini/config/skills` | 工作区内 | `~/.gemini/config/mcp_config.json` | `disabled` | 新会话 |
| Copilot | `~/.copilot/skills` | 是 | `~/.copilot/mcp-config.json` | 无官方字段，只展示 | `/skills reload` |
| OpenCode | `~/.config/opencode/skills` | 是 | `opencode.json` | `disabled` / `enabled` | 新会话 |
| Windsurf / Devin | `%APPDATA%\devin\skills` | 是 | `mcp_config.json`（新旧两份同步） | `disabled` | 新会话 |
| Cline | `~/.cline/skills` | 是 | CLI 与 IDE 两份同步 | `disabled` | 重载窗口 |
| Roo Code | `~/.roo/skills` | 是 | IDE globalStorage | `disabled` | 热更新 |
| Kiro | `~/.kiro/skills` | CLI 是 | `~/.kiro/settings/mcp.json` | `disabled` | 保存即重连 |
| Trae / Trae CN | `~/.trae/skills`、`~/.trae-cn/skills` | 否（全局） | `%APPDATA%\Trae\User\mcp.json` | 无官方字段，只展示 | 新会话 |

Kiro 与 Antigravity 不跟随 junction，Kura 对它们部署追踪拷贝，停用前校验内容未被外部修改。旧目录（如 `~/.gemini/antigravity/skills`、`~/.codex/skills`）作为残留检测，只读展示，避免假停用。

![MCP](docs/mcp.png)

## 安全

- 删链接前校验它确实指向仓库本体；外部真实目录永不自动删除
- 不使用递归删除处理链接，链接与本体分别验证
- 每次变更先写日志再执行，失败回滚；状态文件损坏时从备份恢复
- MCP 配置只改开关字段，写入前校验外部修改，密钥不进入界面
- 接管时多处同名内容不一致会中止，不静默覆盖

## 安装

Windows：下载 `Kura-Setup-1.0.0.exe` 运行，或解压便携版直接运行 `Kura.exe`。安装包未做代码签名，SmartScreen 提示时选择「仍要运行」。

## 开发

```bash
npm install
npm run dev        # 开发运行
npm run typecheck  # 类型检查
npm test           # 112 个测试
npm run build      # 构建
```

CI 在 Windows 与 Ubuntu 上跑类型检查和全部测试，Windows 上执行真实 junction 流程。

## 架构

Electron + React + TypeScript。核心逻辑在 `src/core`（对账引擎、文件操作、Agent 注册表），主进程服务在 `src/main`，界面在 `src/renderer`。界面组件来自 shadcn/ui 与 Appica UI，动效为 Motion。

状态以磁盘为真相：每次打开重新扫描各 Agent 目录，与期望状态对账，而不是相信数据库。

![深色模式](docs/dark.png)

## 许可证

MIT
