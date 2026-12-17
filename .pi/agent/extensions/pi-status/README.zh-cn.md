# pi-status

将每个 pi 进程的 `idle` / `gen` / `done` 状态发布到共享运行时存储，并投射到 tmux、pi-statusline 与 tmux 侧边栏面板。

- tmux 汇聚同一 tmux server + window 的所有活跃记录，写入 `@pi_t`。
- statusline 通过 `ctx.ui.setStatus("pi-status", state)` 发布当前进程状态。
- 侧边栏：一个运行 `sidebar-cli.ts watch` 的 tmux 左侧面板，按 项目 → agent → 子代理 层级渲染，每行带 token / 上下文百分比 / 时长明细行，并按面板宽度裁剪；点击某一行即可跳转到该 agent 的 tmux 窗口与面板。开启 `tmux.sidebar.allWindows`（默认）时，由按 tmux server 唯一的 `ensure-all` 守护进程保证该 tmux server 上每个 tmux 窗口都有侧边栏面板（受 `allSessions` 范围约束），而不仅是 pi 所在窗口。

## 使用

- `/pi-status` 或 `/pi-status reload` — 重载配置。
- `/pi-status status` — 查看 store、tmux、状态、焦点、cwd/title/worktree、子代理与侧边栏信息。
- `/pi-status on` / `off` — 启用/禁用。
- `/pi-status state idle|gen|done` — 强制设置当前进程状态。
- `/pi-status sidebar [on|off|ensure|all|toggle]` — 控制 tmux 侧边栏面板。`ensure`（默认）复用或创建面板，`on`/`off` 在运行时切换 `tmux.sidebar.enabled`（`off` 只在本进程忘记面板，绝不 kill 面板），`all` 启动按 tmux server 唯一的 `ensure-all` 守护进程（提示 `pi-status: sidebar ensure-all started`），`toggle` 委托给 `sidebar-cli.ts toggle`。

在 tmux 中如依赖 pi-focus 状态，请设置 `set -g focus-events on`。

只有交互式 TUI 会话会激活：进程内子代理会话（`hasUI=false`、`mode="print"`）不会发布、不会删除父进程的 store 记录，也不会改动共享状态。

`/pi-status reload`、`/pi-status on` 与 `/pi-status state <s>` 在重新激活后会重新采集会话上下文（`cwd`、`title`、`worktree`）并重新计算 `usage`/`context`，因此发布记录在下一次 `session_start` 之前始终保留这些字段。

## 侧边栏

`tmux.sidebar.enabled` 为 true（默认）时，`session_start` 在 tmux 内会在 `tmux.sidebar.allWindows` 为 true（默认——见下文「所有窗口：allWindows」）时启动按 tmux server 唯一的 `ensure-all` 守护进程（`TmuxSidebar.ensureAll()`），在 `allWindows` 为 false 时调用 `TmuxSidebar.ensure()`：复用本窗口内带 `@pi_sidebar=1` 标记的面板，否则在不抢焦点的前提下切出一个 `tmux.sidebar.width` 列的左侧整高面板。面板运行 `node sidebar-cli.ts watch ...`。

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
- 手动控制：`node sidebar-cli.ts <command>`（`--help` 打印完整用法）。
  - `watch|ensure|toggle`（面板创建/渲染）：`[--store DIR] [--interval-ms MS] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS] [--once]`（`--width N` 为 `ensure`/`toggle` 设置面板宽度；`--cols N` 为 `watch` 设置渲染宽度）。
  - `ensure-all`（按 tmux server 唯一的守护进程，前台运行直到被中断）：`node sidebar-cli.ts ensure-all [--store DIR] [--width N] [--all-sessions|--session] [--interval-ms MS] [--exit-when-empty SECONDS] [--all-windows|--current-session]`。`--all-windows`（默认）覆盖该 tmux server 上所有窗口（`tmux list-windows -a`）；`--current-session` 只覆盖 `$TMUX_PANE` 所在会话（`tmux list-windows -t "$TMUX_PANE"`），未设置 `TMUX_PANE` 时打印 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 并以 0 退出且不获取锁。`--all-sessions`/`--session` 会传给其创建的面板；在 `ensure-all` 中，`--all-sessions`/`--all-windows` 同时选择所有窗口，`--session` 同时选择当前会话，后出现者生效。默认值：`--interval-ms 1000`（最小 50）、`--width 34`（钳制到 4–500）、`--exit-when-empty 0`（永不退出）。

### 会话范围：allSessions

- `tmux.sidebar.allSessions: true`（默认）传入 `--all-sessions`：面板列出该 tmux server 上所有活跃的 pi agent。
- `tmux.sidebar.allSessions: false` 传入 `--session`：只列出 `tmux.paneId` 属于侧边栏面板所在 tmux 会话（`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`）的记录；没有 tmux 位置的记录会被丢弃。
- tmux 无法回答面板查询时，`--session` 退回不过滤并继续运行。
- `--all-sessions` 与 `--session` 互斥，后出现者生效。
- `allSessions` 也会限定 `ensure-all` 守护进程的目标窗口（见下文）。

### 所有窗口：allWindows

`tmux.sidebar.allWindows: true`（默认）保证 tmux server 上 **每个** tmux 窗口都有一个侧边栏面板——包括没有 pi 会话的窗口（nvim、shell、ssh），既覆盖已有窗口，也覆盖之后新建的窗口——前提是 `allSessions` 为 true（默认；`allSessions: false` 时守护进程只覆盖 pi 所在的 tmux 会话，见下文）。

- 在 `session_start` 时，以及在扩展每次激活时（通过 `/pi-status reload`、`/pi-status on` 重新激活，或在未激活时通过 `/pi-status state <s>` 激活），只要 `tmux.sidebar.enabled` 与 `allWindows` 均为 true，`activate()` 就会调用 `TmuxSidebar.ensureAll()`，执行 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows|--session --exit-when-empty <n>'`。该守护进程由 tmux server 以分离方式启动，因此 pi 进程退出后仍继续运行，不受 `/pi-status off`、反激活或 kill 面板影响。`<node>` 是绝对的 `process.execPath`（不保证 tmux server 的 `PATH` 可用）。范围标志与 `allSessions` 对应：为 true 时传 `--all-windows`，否则传 `--session` 并在命令前加 `TMUX_PANE=<pi pane>` 前缀，使守护进程覆盖 pi 自己所在的会话。`--exit-when-empty` 取 `tmux.sidebar.exitWhenEmptySeconds`（截断为整数；`0` 表示永不退出）。
- 按 tmux server 单例：守护进程持有锁文件 `<storeDir>/sidebar-ensure-all-<hash>.lock`（`$TMUX` 中 tmux server id 的 sha256 的前 12 位十六进制；`TMUX` 未设置时为 `default`），内容为其 pid，权限 0600。第二个守护进程若发现锁中的 pid 仍存活，会静默以 0 退出；损坏或 pid 已死的锁通过临时文件 + rename 原子替换；正常退出、SIGINT 与 SIGTERM 时删除锁。因此重复的 `ensureAll()` 调用（多个 pi 会话、`/pi-status sidebar all`、重新激活）绝不会叠加守护进程。
- 每个 tick（间隔 `--interval-ms`，默认 1000 ms）守护进程列出目标窗口（`tmux list-windows -a -F '#{window_id}'`，`--current-session` 时用 `tmux list-windows -t "$TMUX_PANE" -F '#{window_id}'`），读取每个窗口的面板（`tmux list-panes -t <window> -F '#{pane_id}\t#{@pi_sidebar}'`），跳过已有 `@pi_sidebar=1` 面板的窗口，否则切出一个左侧面板（`-hbf -l <width> -d -t <window>`）运行同样的 `watch` 命令（带 `--color`），工作目录为守护进程自身的 cwd，然后将其标记为 `@pi_sidebar=1`。无法读取面板列表的窗口会被跳过——读取失败绝不会造成重复切分。
- 当 tmux 无法再列出窗口（server 已不存在），或在 `--exit-when-empty N`（`N > 0`）下 store 中连续 `N` 秒没有任何活跃记录时，守护进程以 0 退出。与 `watch` 一样，计时从第一次扫描到零记录时开始，一旦看到任何记录就重置。
- pi 关闭、`/pi-status off` 或反激活都不会杀掉该守护进程；它随 tmux server 结束或通过 `--exit-when-empty` 退出。关闭它的某个面板仍是安全的：只要守护进程还活着，下一个 tick 就会重建它。要手动停止，杀掉锁文件中记录的 pid 即可（或 `pkill -f 'sidebar-cli.ts ensure-all'`）。
- `tmux.sidebar.allWindows: false` 恢复原有行为：只有 pi 所在的窗口会得到侧边栏面板（`session_start` 时调用 `TmuxSidebar.ensure()`）。`/pi-status sidebar all` 在两种模式下都可用，可按需启动守护进程；即使已有守护进程在运行，它也会提示 `pi-status: sidebar ensure-all started`（重复的守护进程会在锁处退出）。
- 在 `allWindows` 模式下，面板由守护进程创建而非 pi 进程创建，因此 `/pi-status status` 显示 `pane=-`（以及 pi 自己窗口的 `window=<window>`）。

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
      "allWindows": true,
      "exitWhenEmptySeconds": 600
    }
  }
}
```

`width` 会被钳制到 4–500 之间；非数值回退到默认值。布尔值（`enabled`、`allSessions`、`allWindows`）只接受 `true`/`false`，其它值回退到默认值（`allWindows` 默认 `true`）。只设置 `tmux.sidebar.width` 的配置层会保留上面其它侧边栏默认值。

示例见 `config.example.json`。
