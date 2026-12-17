# pi-status

将每个 pi 进程的 `idle` / `gen` / `done` 状态发布到共享运行时存储，并投射到 tmux、pi-statusline 与 tmux 侧边栏面板。

- tmux 汇聚同一 tmux server + window 的所有活跃记录，写入 `@pi_t`。
- statusline 通过 `ctx.ui.setStatus("pi-status", state)` 发布当前进程状态。
- 侧边栏：一个运行 `sidebar-cli.ts watch` 的 tmux 左侧面板，列出所有活跃 pi agent、其 worktree 以及子代理树。

## 使用

- `/pi-status` 或 `/pi-status reload` — 重载配置。
- `/pi-status status` — 查看 store、tmux、状态、焦点、cwd/title/worktree、子代理与侧边栏信息。
- `/pi-status on` / `off` — 启用/禁用。
- `/pi-status state idle|gen|done` — 强制设置当前进程状态。
- `/pi-status sidebar [on|off|ensure|toggle]` — 控制 tmux 侧边栏面板。`ensure`（默认）复用或创建面板，`on`/`off` 在运行时切换 `tmux.sidebar.enabled`（`off` 只在本进程忘记面板，绝不 kill 面板），`toggle` 委托给 `sidebar-cli.ts toggle`。

在 tmux 中如依赖 pi-focus 状态，请设置 `set -g focus-events on`。

只有交互式 TUI 会话会激活：进程内子代理会话（`hasUI=false`、`mode="print"`）不会发布、不会删除父进程的 store 记录，也不会改动共享状态。

`/pi-status reload`、`/pi-status on` 与 `/pi-status state <s>` 在重新激活后会重新采集会话上下文（`cwd`、`title`、`worktree`），因此发布记录在下一次 `session_start` 之前始终保留这些字段。

## 侧边栏

`tmux.sidebar.enabled` 为 true（默认）时，`session_start` 在 tmux 内会调用 `TmuxSidebar.ensure()`：复用当前窗口里带 `@pi_sidebar=1` 标记的面板，否则在不抢焦点的前提下切出一个 `tmux.sidebar.width` 列的左侧整高面板。面板运行 `node sidebar-cli.ts watch ...`。

- 面板带 `@pi_sidebar=1` 标记，窗口内所有 pi 进程共用一个面板。
- 会话关闭、`/pi-status off` 与反激活都不会 kill 该面板。
- 面板在 `exitWhenEmptySeconds`（默认 600 秒）内没有任何活跃记录时自行退出；`0` 表示永不退出。随时关闭面板都是安全的。
- 行按 worktree 分组（标题显示 `name` 与 `branch`），每个 agent 显示标题（会话名，否则为 `sessionId` 前 8 位）、状态、距上次更新的时长以及所在 tmux 面板（`*` 表示当前窗口）。
- 子代理行（`↳ type description duration tokens`）来自 `pi.events` 总线上的 `pi-subagents` 事件；未安装 `pi-subagents` 时 agent 行仍可正常显示。
- 手动控制：`node sidebar-cli.ts watch|ensure|toggle [--store DIR] [--width N] [--all-sessions] [--exit-when-empty SECONDS]`。

限制：`tmux.sidebar.allSessions: false`（只看当前窗口）目前无法通过 CLI/面板表达。`sidebar-cli.ts` 只接受 `--all-sessions` 且默认 true，因此该标志总是会被传入，面板始终显示该 tmux server 上的所有 agent。

## Store 记录

每个进程发布 `<pid>.json`，必需字段为 `version`（1）、`pid`、`sessionId`、`state`、`updatedAt`，可选字段为 `tmux` 位置。新增可选字段在未知时省略，因此旧读取方与旧记录依然有效：

- `cwd` — 会话工作目录（`ctx.cwd`）。
- `title` — 会话名（`ctx.sessionManager.getSessionName()`），为空时省略。
- `worktree` — `{ root, name, branch?, linked }`，来自 `detectWorktree(cwd)`；不在 git 仓库时省略。
- `subagents` — `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` 数组，来自 `SubagentTracker.snapshot()`。

## 配置

优先级（后者覆盖前者）：
1. `~/.pi/agent/pi-status.json`（也兼容旧版 `~/.pi/agent/pi-tmux-status.json`）
2. 本扩展目录下的 `config.json`
3. `<cwd>/.pi/pi-status.json`（仅受信任项目；兼容旧版 `pi-tmux-status.json`）

```json
{
  "tmux": {
    "enabled": true,
    "sidebar": {
      "enabled": true,
      "width": 34,
      "allSessions": true,
      "exitWhenEmptySeconds": 600
    }
  }
}
```

`width` 会被限制在 4–500 之间；非数值回退到默认值。只设置 `tmux.sidebar.width` 的配置层会保留上面其它侧边栏默认值。

示例见 `config.example.json`。
