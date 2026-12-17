# pi-status

将每个 pi 进程的 `idle` / `gen` / `done` 状态发布到共享运行时存储，并投射到 tmux、pi-statusline 与 tmux 侧边栏面板。

- tmux 汇聚同一 tmux server + window 的所有活跃记录，写入 `@pi_t`。
- statusline 通过 `ctx.ui.setStatus("pi-status", state)` 发布当前进程状态。
- 侧边栏：一个运行 `sidebar-cli.ts watch` 的 tmux 左侧面板，按 项目 → agent → 子代理 层级渲染，每行带 token / 上下文百分比 / 时长明细行，并按面板宽度裁剪；点击某一行即可跳转到该 agent 的 tmux 窗口与面板。

## 使用

- `/pi-status` 或 `/pi-status reload` — 重载配置。
- `/pi-status status` — 查看 store、tmux、状态、焦点、cwd/title/worktree、子代理与侧边栏信息。
- `/pi-status on` / `off` — 启用/禁用。
- `/pi-status state idle|gen|done` — 强制设置当前进程状态。
- `/pi-status sidebar [on|off|ensure|toggle]` — 控制 tmux 侧边栏面板。`ensure`（默认）复用或创建面板，`on`/`off` 在运行时切换 `tmux.sidebar.enabled`（`off` 只在本进程忘记面板，绝不 kill 面板），`toggle` 委托给 `sidebar-cli.ts toggle`。

在 tmux 中如依赖 pi-focus 状态，请设置 `set -g focus-events on`。

只有交互式 TUI 会话会激活：进程内子代理会话（`hasUI=false`、`mode="print"`）不会发布、不会删除父进程的 store 记录，也不会改动共享状态。

`/pi-status reload`、`/pi-status on` 与 `/pi-status state <s>` 在重新激活后会重新采集会话上下文（`cwd`、`title`、`worktree`）并重新计算 `usage`/`context`，因此发布记录在下一次 `session_start` 之前始终保留这些字段。

## 侧边栏

`tmux.sidebar.enabled` 为 true（默认）时，`session_start` 在 tmux 内会调用 `TmuxSidebar.ensure()`：复用本窗口内带 `@pi_sidebar=1` 标记的面板，否则在不抢焦点的前提下切出一个 `tmux.sidebar.width` 列的左侧整高面板。面板运行 `node sidebar-cli.ts watch ...`。

- 面板带 `@pi_sidebar=1` 标记，窗口内所有 pi 进程共用一个面板。
- 会话关闭、`/pi-status off` 与反激活都不会 kill 该面板。
- 面板在 `exitWhenEmptySeconds`（默认 600 秒）内没有任何活跃记录时自行退出；`0` 表示永不退出。随时关闭面板都是安全的。

布局：

```
Pi agents · 2 · 1 running

▌ pi-status
  - ● feature-auth Fix sidebar clipping
    12.3k token (42%) · 2m
    - ● explore scan store tests
      3.1k token · 45s
  - ○ main Idle session
    8s
```

- 行按项目名分组，每个项目名一个块（`parseProjectName(worktree.root ?? cwd ?? "")`，为空时显示 `?`）：主仓库与其 linked worktree 的 agent 共用同一个块，每个 agent 行以自身的 branch/worktree 作为标签；块按项目名排序，并按 项目 → agent → 子代理 层级嵌套。
- Agent 行：`- <glyph> <branch-or-worktree> <title>`，gen 为 `●`、idle 为 `○`、done 为 `✓`；`<label>` 依次取 `worktree.branch`、`worktree.name`、cwd 的项目名，否则 `-`；`<title>` 为会话名，否则为 `sessionId` 前 8 位。
- Agent 明细行：`<tokens> token (<pct>%) · <duration>`。token 段来自 `usage.total`，百分比来自 `context.percent`（四舍五入）；`usage` 缺失时省略 token 段，`context` 缺失时省略 `(<pct>%)`，两者都缺失时只显示时长。
- 子代理行按深度缩进（`- <glyph> <type> <description>`，glyph 分别为 running `●`、queued `○`、completed `✓`、steered `»`、aborted/stopped `■`、error/failed `✗`，其它 `·`），明细行为 `<tokens> token · <duration>`（无百分比）；每个 agent 最多显示 8 个子代理，超出时追加一行 `… +<k> more`。子代理来自 `pi.events` 总线上的 `pi-subagents` 事件；未安装 `pi-subagents` 时 agent 行仍可正常显示。
- 只有超出渲染宽度的行才会截断到渲染宽度并以 `…` 结尾（渲染宽度：`--cols N`，否则取 tmux `#{pane_width}`，否则 80 列）；不会换行。
- `watch` 在 stdout 为 TTY 时开启颜色（或传入 `--color`），`--once` 除非传入 `--color` 否则关闭；`--no-color` 强制关闭。缺少 `usage` 或 `context` 的记录不会报错——缺失部分直接省略。上下文百分比低于 80 为黄色，80 及以上为红色。
- 点击跳转：`watch` 在 stdout 为 TTY 时默认开启鼠标上报（启动时写入 `\x1b[?1000h\x1b[?1006h` 并隐藏光标，退出时写入 `\x1b[?1000l\x1b[?1006l` 并恢复光标）。左键点击 agent 或子代理行（含其明细行与项目标题行）会按该 agent 的 tmux 位置依次执行 `tmux select-window -t <window>`（如有）与 `tmux select-pane -t <pane>`；没有 tmux 位置或属于其它 tmux server 的行点击无效。需要在 tmux 中执行 `set -g mouse on` 才能把点击传给面板；`--no-mouse` 可关闭鼠标处理（也可直接写进面板命令）。
- 手动控制：`node sidebar-cli.ts watch|ensure|toggle [--store DIR] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS]`（`--width N` 为 `ensure`/`toggle` 设置面板宽度；`--cols N` 为 `watch` 设置渲染宽度）。

### 会话范围：allSessions

- `tmux.sidebar.allSessions: true`（默认）传入 `--all-sessions`：面板列出该 tmux server 上所有活跃的 pi agent。
- `tmux.sidebar.allSessions: false` 传入 `--session`：只列出 `tmux.paneId` 属于侧边栏面板所在 tmux 会话（`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`）的记录；没有 tmux 位置的记录会被丢弃。
- tmux 无法回答面板查询时，`--session` 退回不过滤并继续运行。
- `--all-sessions` 与 `--session` 互斥，后出现者生效。

## Store 记录

每个进程发布 `<pid>.json`，必需字段为 `version`（1）、`pid`、`sessionId`、`state`、`updatedAt`，可选字段为 `tmux` 位置。新增可选字段在未知时省略，因此旧读取方与旧记录依然有效：

- `cwd` — 会话工作目录（`ctx.cwd`）。
- `title` — 会话名（`ctx.sessionManager.getSessionName()`），为空时省略。
- `worktree` — `{ root, name, branch?, linked }`，来自 `detectWorktree(cwd)`；不在 git 仓库时省略。
- `subagents` — `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` 数组，来自 `SubagentTracker.snapshot()`。
- `usage` — 从会话分支中 assistant 消息累计的 token 用量 `{ input, output, cacheRead, cacheWrite, cost, total }`（`total = input + output + cacheRead + cacheWrite`）；`total === 0` 且 `cost === 0` 时省略。
- `context` — 来自 `ctx.getContextUsage()` 的 `{ tokens, window, percent }`；`percent` 为已用上下文百分比（侧边栏中低于 80 为黄色，80 及以上为红色）；宿主不上报时省略。

v2 新增的可选字段在读取时校验：`usage` 各字段与 `context.tokens`/`percent` 必须是有限且 ≥ 0 的数值，`context.window` 必须是有限且 > 0 的数值；包含非法值的记录会被跳过，与其他可选字段一致。记录版本仍为 `version: 1`，旧读取方会忽略不认识的字段。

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

`width` 会被钳制到 4–500 之间；非数值回退到默认值。只设置 `tmux.sidebar.width` 的配置层会保留上面其它侧边栏默认值。

示例见 `config.example.json`。
