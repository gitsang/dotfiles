# pi-status

将每个 pi 进程的 `idle` / `gen` / `done` 状态发布到共享运行时存储，并投射到 tmux、pi-statusline 与 tmux 侧边栏面板。

- tmux 汇聚同一 tmux server + window 的所有活跃记录，写入 `@pi_t`。
- statusline 通过 `ctx.ui.setStatus("pi-status", state)` 发布当前进程状态。
- 侧边栏：一个运行 `sidebar-cli.ts watch` 的 tmux 左侧面板为每个 agent 画一张卡片，卡片内容就是该 agent 自己的 pi-statusline footer，并带一个可折叠的子代理区。左键点击卡片即跳转到该 agent 的 tmux 窗口与面板，左键点击 `Subagents` 标题行折叠/展开子代理区，而处在侧边栏面板自身 tmux 窗口中的那个 agent 的卡片会带灰色背景。按 tmux server 唯一的 `ensure-all` 守护进程保证该 tmux server 上每个 tmux 窗口都有侧边栏面板（不仅是 pi 所在窗口）；`allSessions` 只限定面板列出哪些 agent。

## 使用

- `/pi-status` 或 `/pi-status reload` — 重载配置。
- `/pi-status status` — 查看 store、tmux、状态、焦点、cwd/title/worktree、子代理与侧边栏信息。
- `/pi-status on` / `off` — 启用/禁用。
- `/pi-status state idle|gen|done` — 强制设置当前进程状态。
- `/pi-status:sidebar [enable|disable|reload|toggle]` — 控制 tmux 侧边栏（见下文「控制：/pi-status:sidebar」）；不带参数时打印当前状态与用法。
- `/pi-status` 只接受 `reload|on|off|state <s>|status`；旧的 `/pi-status sidebar ...` 子命令在 v5 中已移除（现在只会打印用法提示，没有任何侧边栏副作用）。

在 tmux 中如依赖 pi-focus 状态，请设置 `set -g focus-events on`。

只有交互式 TUI 会话会激活：进程内子代理会话（`hasUI=false`、`mode="print"`）不会发布、不会删除父进程的 store 记录，也不会改动共享状态。

`/pi-status reload`、`/pi-status on` 与 `/pi-status state <s>` 在重新激活后会重新采集会话上下文（`cwd`、`title`、`worktree`）并重新计算 `usage`/`context`，因此发布记录在下一次 `session_start` 之前始终保留这些字段。

## 侧边栏

`tmux.sidebar.enabled` 为 true（默认）时，`session_start` 在 tmux 内会启动按 tmux server 唯一的 `ensure-all` 守护进程（`TmuxSidebar.ensureAll()`），在 tmux server 的每个窗口建立侧边栏面板。面板运行 `node sidebar-cli.ts watch ...`。

- 面板带 `@pi_sidebar=1` 标记，窗口内所有 pi 进程共用一个面板。
- 会话关闭、`/pi-status off` 与反激活都不会 kill 该面板。只有 `/pi-status:sidebar disable`（或存在侧边栏面板时的 `toggle`，或 `node sidebar-cli.ts close-all`）会停止 `ensure-all` 守护进程并 kill 这些面板。
- 面板在 `exitWhenEmptySeconds`（默认 600 秒）内没有任何活跃记录时自行退出；`0` 表示永不退出。随时关闭面板都是安全的。

### 控制：/pi-status:sidebar [enable|disable|reload|toggle]

`/pi-status:sidebar [enable|disable|reload|toggle]` 可在任意 pi 会话中控制 tmux 侧边栏。只读取第一个词，大小写不敏感，多余词忽略，`enable`、`disable`、`reload`、`toggle` 会作为参数补全候选给出。不带参数（或参数未知）时打印一行状态加一行用法，例如 `pi-status: sidebar enabled=true panes=no width=34` 后跟 `usage: /pi-status:sidebar [enable|disable|reload|toggle]`。`panes=yes|no` 表示整个 tmux server 上是否存在带 `@pi_sidebar=1` 标记的面板（`tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`），`width=<w>` 取配置中的 `tmux.sidebar.width`。不带参数时提示级别为 `info`；参数无法识别时以 `warning` 级别打印同样两行。

- `enable` — 把运行时 `tmux.sidebar.enabled` 设为 true 并调用 `TmuxSidebar.ensureAll()`，后者以分离方式执行 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`：启动按 tmux server 唯一的 `ensure-all` 守护进程，为该 tmux server 上每个窗口建立侧边栏面板；提示 `pi-status: sidebar enabled`；tmux 不可用时警告 `pi-status: sidebar enabled (tmux unavailable)`，运行时开关仍设为 true。
- `disable` — 把运行时 `tmux.sidebar.enabled` 设为 false 并调用 `TmuxSidebar.closeAll()`，后者以分离方式执行 `tmux run-shell -b '<node> <abs sidebar-cli.ts> close-all --store <dir>'`：停止 `ensure-all` 守护进程（向锁文件中的 pid 发送 SIGTERM，每 20 ms 轮询最多约 500 ms，然后删除锁文件），并 kill 该 tmux server 上所有带 `@pi_sidebar=1` 标记的面板；提示 `pi-status: sidebar disabled`；tmux 不可用时警告 `pi-status: sidebar disabled (tmux unavailable)`，运行时开关仍设为 false。重复执行是安全的：锁缺失或 pid 已死、面板列表为空都不算错误。
- `reload` — 调用 `TmuxSidebar.reloadAll()`，后者以分离方式执行 `tmux run-shell -b '<node> <abs sidebar-cli.ts> reload-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`：先关闭所有侧边栏面板与守护进程，再重启守护进程，让每个窗口拿到用当前配置新建的面板；它从不改变 `tmux.sidebar.enabled`，即使 `enabled` 为 false 也照样重启守护进程，且始终带 `--all-windows`；提示 `pi-status: sidebar reloaded`；tmux 不可用时警告 `pi-status: sidebar reloaded (tmux unavailable)`。
- `toggle` — 使用 `TmuxSidebar.hasAnyPane()`：该 tmux server 上存在带 `@pi_sidebar=1` 标记的面板时（`tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`）等同 `disable` 并提示 `pi-status: sidebar off`（警告 `pi-status: sidebar off (tmux unavailable)`）；否则等同 `enable` 并提示 `pi-status: sidebar on`（警告 `pi-status: sidebar on (tmux unavailable)`）。tmux 不可用时 `hasAnyPane()` 为 false，因此走 enable 分支。
- `enable`、`disable`、`reload` 都通过 `tmux run-shell -b` 调用外部命令，因此 `close-all`/`reload-all` 是分离执行的：面板会消失，守护进程稍后（下一个 tick，默认约 1 秒）才重启，而不是在命令处理器内同步完成。进行中时重复执行命令是安全的（锁文件 + 标记检查）。
- `enable`/`disable` 只作用于运行时，不会写回配置文件，因此之后的 `/pi-status reload` 或新的 pi 进程会重新从配置读取 `tmux.sidebar.enabled`。
- 不在 TUI 中时，命令警告 `pi-status: sidebar unavailable outside the TUI` 且什么也不做。不在 tmux 内（`TmuxSidebar.create` 返回 null）时给出警告，但 `enable`/`disable` 仍会切换运行时的 `tmux.sidebar.enabled`。
- `close-all` 只 kill `@pi_sidebar` 标记为 `1` 的面板，且是全 server 范围的：其它 tmux 会话中的侧边栏面板也会被关掉，未标记的面板绝不受影响。

### 卡片布局

```
Pi agents · 2 · 1 running

▌ pi-status
|------------------------------------------------------|
|  title  auto high                                    |
|  ~/container/aigw  main                              |
|  42M 135k 0 0 0% $0.000 25% 254k/1.0M                |
|  0s(2m11s/2s) 5.7s 178.7tok/s                        |
|------------------------------------------------------|
| Subagents · 2 · 1 running                          ▾ |
|   - ✓ explore scan tests · 3.1k tok · 45s            |
| - ● worker login endpoint · 12.4k tok · 50s          |
|------------------------------------------------------|

|------------------------------------------------------|
| - ○ main sess-222                                    |
|   8s                                                 |
|------------------------------------------------------|
```

- 标题行：`Pi agents · <N>`，当任意可见记录处于 `gen` 状态时追加 ` · <G> running`，随后是一个空行。没有任何记录时整个渲染只有 `Pi agents · 0`、空行、`no active agents`。
- 项目块：记录按项目名 `parseProjectName(worktree.root ?? cwd ?? "")` 分组（为空时显示 `?`）；块按项目名升序排列，标题为 `▌ <project>`。块内 agent 先按标签升序，再按状态优先级 `gen` < `done` < `idle`，再按 `updatedAt` 降序，最后按 `pid` 升序。
- 卡片：每个 agent 是一张宽度为渲染宽度 `W` 的卡片（`--cols N`，否则取 tmux `#{pane_width}`，否则 80 列；最小 12）——一条边框行 `|` + `W-2` 个 `-` + `|`，每条卡片内容渲染为 `| ` + 适应到 `W-4` 可见列的内容 + ` |`，最后一条下边框。卡片内容取 `record.statusline.lines`；每行按 ANSI 感知方式裁剪到 `W-4` 列并以 `…` 结尾，不足部分用空格补齐，使边框对齐（来源见「卡片：复用 pi-statusline」；没有 statusline 数据时改用「回退卡片内容」）。
- 卡片之间与项目块之间用一个空行分隔，最后一张卡片之后没有空行。
- 子代理区只在 `record.subagents` 非空时渲染：一条分隔边框、一条开关标题行 `Subagents · <N>`（当有 `R` 个子代理处于 `queued`/`running` 时追加 ` · <R> running`）并右对齐一个 `▾`（展开）或 `▸`（折叠）标记、随后是子代理行，最后是卡片的下边框。子代理行按 `startedAt` 升序再按 `id` 升序排列，内容为 `"  ".repeat(min(depth, 3) - 1) + "- <glyph> <type> <description>[ · <tokens> tok] · <duration>"`；glyph 为 running `●`、queued `○`、completed `✓`、steered `»`、aborted/stopped `■`、error/failed `✗`、其它 `·`；描述会把空白折叠为单个空格（为空时退回 `type`）；`running`/`queued` 行显示 `now - startedAt`，已结束的行显示 `durationMs`。每个 agent 最多显示 8 行（`maxSubagents`），超出时追加一行 `  … +<k> more`。
- 当前窗口的 `*` 标记已取消：`currentWindowId` 不再绘制（`renderSidebarLines` 仍接受它，并在 `allSessions: false` 时继续用它过滤记录）。
- 每条返回行的可见宽度都不超过 `W`；裁剪是 ANSI 感知的，会保留 SGR 序列，并在含 SGR 的被裁行结尾补 `\x1b[0m`。行永不换行。
- 颜色在 `watch` 且 stdout 为 TTY 时开启（或传入 `--color`），`--once` 除非传入 `--color` 否则关闭；`--no-color` 强制关闭。关闭颜色时输出中不包含任何转义字节；开启颜色时外框使用调色板（项目标题加粗蓝色、边框灰蓝色、开关标记黄色），回退卡片按状态着色（gen 青、done 绿、idle 暗、token 绿、百分比 80 及以上为红）。

### 回退卡片内容

记录没有 `statusline`（或 `statusline.lines` 为空）时，卡片改为显示两条内容行：

- `- <glyph> <label> <title>`：glyph 为 `●` gen、`○` idle、`✓` done；`<label>` 依次取 `worktree.branch`、`worktree.name`、`cwd` 的项目名，否则 `-`；`<title>` 为会话名，否则 `sessionId` 前 8 位，否则 `-`。
- `  <tokens> token (<pct>%) · <duration>`：token 来自 `usage.total`，百分比来自 `context.percent`（四舍五入），时长为 `now - updatedAt`（负数钳制为 `0s`）。缺少 `usage`（或 total 非有限）时省略 token 段，缺少 `context` 时省略 `(<pct>%)`，两者都缺失时只剩时长。时长形如 `45s` / `2m` / `1h30m`，token 形如 `950` / `12.3k` / `1.2M`（末尾的 `.0` 会被去掉，因此 `1000000` 显示为 `1M`）；百分比低于 80 为黄色、80 及以上为红色（彩色模式下）。

回退在以下情况生效：未安装 pi-statusline、没有活跃的 footer 上下文（headless/print 会话）、回复 `{ error }`、超时，或回复中没有可用行。子代理仍来自 `pi.events` 总线上的 `pi-subagents` 事件，与卡片内容无关。

### 聚焦卡片

`tmux.windowId` 等于侧边栏面板自身 tmux 窗口的那个 agent，其卡片的所有行（边框、内容行、分隔边框、子代理行）都带灰色背景 `\x1b[48;2;54;58;79m`。`watch` 在启动时用 `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` 解析一次自身窗口，并作为 `hostWindowId` 传给渲染器。

- 背景只在彩色模式下输出（`--color`，或 `watch` 中 stdout 为 TTY）；关闭颜色时渲染器不输出任何转义字节，statusline 的 ANSI 也会被去掉。
- 背景会紧跟每个内部 `\x1b[0m` 重新施加，并在行尾重置；每条卡片行恰好占 `W` 个可见列，因此高亮会覆盖整张卡片及其边框。
- 没有 `tmux` 的记录和处于其它窗口的记录永远不会聚焦；同一 tmux 窗口内的多个 agent 会全部聚焦。
- 侧边栏不使用 pi-focus 的变暗效果：卡片始终以 `focused` 模式渲染（pi-statusline 渲染 `variant: "sidebar"` 时焦点被强制为 `focused`），焦点指示由灰色背景承担。

### 点击：跳转与折叠开关

- `watch` 在 stdout 为 TTY 时的鼠标上报保持不变：启动时写入 `\x1b[?1000h\x1b[?1006h`，运行期间隐藏光标，退出时恢复光标并写入 `\x1b[?1000l\x1b[?1006l`。需要在 tmux 中执行 `set -g mouse on` 才能把点击传给面板；`--no-mouse` 关闭鼠标处理；`--once` 只打印一帧纯文本，从不处理点击。
- 左键点击任意卡片行——边框、内容行、分隔边框、子代理行——或项目标题行（跳转到该块的第一个 agent）会依次执行 `tmux select-window -t <window>`（若该 agent 有窗口）与 `tmux select-pane -t <pane>`。
- 左键点击 `Subagents … ▾/▸` 开关标题行会切换该 agent 子代理区的折叠/展开状态并立即重绘；绝不执行 `select-window` 或 `select-pane`。
- `  … +<k> more` 溢出行为不可点击。
- 命中属于其它 tmux server、记录没有 tmux 位置、或命中没有 `paneId` 时，点击无效。
- 折叠状态只保存在 `watch` 进程内存中，以 agent id（`sessionId`，否则 `String(pid)`）为键：重启面板或 `--once` 会把所有子代理区重置为展开。

### 卡片：复用 pi-statusline

卡片显示的就是该 agent 自己的 pi-statusline footer：`pi-status` 询问该 agent 进程内的 pi-statusline 扩展在侧边栏场景下会如何渲染 footer，然后把这些行装进卡片。

- 侧边栏变体的配置解析顺序：1. `~/.pi/agent/pi-statusline.json`，2. `pi-statusline/config.json`，3. `<cwd>/.pi/pi-statusline.json`（仅受信任项目），4. `~/.pi/agent/pi-statusline-sidebar.json`（仅侧边栏卡片），5. `<cwd>/.pi/pi-statusline-sidebar.json`（仅受信任项目、仅侧边栏卡片）。各配置层深度合并到 pi-statusline 的内置默认值之上，因此两个 `-sidebar.json` 文件都不存在时，卡片显示的与终端 footer 完全一致。
- `pi-statusline-sidebar.json` 是可选用户文件（pi-statusline 的 `config.example.json` 中不会新增条目）。它们在每次侧边栏渲染时重新读取，所以修改会在下一次刷新（约 1 秒内）生效，无需 `/statusline reload`——但终端自身的 footer 仍需 `/statusline reload`。
- 刷新流程：激活时、每次状态发布后，以及激活期间每 1000 ms，`pi-status` 发出 `pi-statusline:render`，负载为 `{ requestId, width: Math.max(8, trunc(tmux.sidebar.width) - 4), variant: "sidebar" }`，并在 `pi-statusline:render:reply:<requestId>` 上单次监听，超时 500 ms。收到 `{ lines }`（非空的单行字符串数组）时，只有当宽度或行与上次发布的快照不同才调用 `store.publishStatusline`；完全相同的行不会重写文件。
- `{ error }`、超时、或回复中没有可用行时静默丢弃。每次状态发布都会先清除 `statusline`，所以紧接着的失败会让记录保持没有 `statusline`（走回退布局）；而周期刷新失败时会保留上一次成功的快照，直到下一次发布。反激活会停掉定时器、结束挂起的回复监听，并清空去重缓存。
- 行按原样存储，包括 truecolor ANSI；卡片在关闭颜色模式时会去掉 ANSI。`publish()` 会在重写记录时丢弃 `statusline`，因此每次状态发布都会立即请求一次新的渲染。
- 只有交互式 TUI 会话（`hasUI && mode === "tui"`）会请求渲染；非 TUI 会话永远不会写入 `statusline`。

### 手动控制：sidebar-cli.ts

`node sidebar-cli.ts <command>`（`--help` 打印完整用法）。

- `watch|ensure|toggle`（面板创建/渲染）：`[--store DIR] [--interval-ms MS] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS] [--once]`（`--width N` 为 `ensure`/`toggle` 设置面板宽度；`--cols N` 为 `watch` 设置渲染宽度）。`--all-sessions|--session` 只选择展示范围；下文的窗口范围标志属于另一组，每组内后出现者生效。
- `ensure-all`（按 tmux server 唯一的守护进程，前台运行直到被中断）：`node sidebar-cli.ts ensure-all [--store DIR] [--width N] [--all-windows|--current-session] [--all-sessions|--session] [--interval-ms MS] [--exit-when-empty SECONDS]`。`--all-windows`（默认）覆盖该 tmux server 上所有窗口（`tmux list-windows -a`）；`--current-session` 只覆盖 `$TMUX_PANE` 所在会话（`tmux list-windows -t "$TMUX_PANE"`），未设置 `TMUX_PANE` 时打印 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 并以 0 退出且不获取锁。`--all-windows|--current-session` 与 `--all-sessions|--session` 是两组互相独立的标志：展示范围只传给其创建的面板，不再影响窗口范围；每组内后出现者生效。默认值：`--interval-ms 1000`（最小 50）、`--width 34`（钳制到 4–500）、`--exit-when-empty 0`（永不退出）。
- `close-all`：`node sidebar-cli.ts close-all [--store DIR]` — 停止该 tmux server 的 `ensure-all` 守护进程（锁文件 `<store>/sidebar-ensure-all-<hash>.lock`，路径公式与 `ensure-all` 相同；若锁中的 pid 仍存活，则发送 SIGTERM 并以 20 ms 间隔轮询最多约 500 ms，然后删除仍存在的锁文件），接着执行 `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`，对每一行标记为 `@pi_sidebar=1` 的面板执行 `tmux kill-pane -t <pane_id>`。未标记的面板绝不受影响，但它作用于整个 tmux server：其它 tmux 会话中的侧边栏面板也会被 kill。`list-panes` 或 `kill-pane` 失败会被跳过，不是致命错误；退出码 0。
- `reload-all`：`node sidebar-cli.ts reload-all [--store DIR] [--width N] [--all-windows|--current-session] [--all-sessions|--session] [--exit-when-empty SECONDS]` — 先同步执行与 close-all 相同的步骤，然后在后台用 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'` 启动一个新的 `ensure-all` 守护进程。守护进程在第一个 tick 就会在每个窗口重建侧边栏面板。退出码 0。

### 会话范围：allSessions

- `tmux.sidebar.allSessions: true`（默认）传入 `--all-sessions`：面板列出该 tmux server 上所有活跃的 pi agent。
- `tmux.sidebar.allSessions: false` 传入 `--session`：只列出 `tmux.paneId` 属于侧边栏面板所在 tmux 会话（`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`）的记录；没有 tmux 位置的记录会被丢弃。
- tmux 无法回答面板查询时，`--session` 退回不过滤并继续运行。
- `--all-sessions` 与 `--session` 互斥，后出现者生效。
- `allSessions` 只选择面板列出哪些记录（`--all-sessions` / `--session`，由守护进程传给其创建的面板），不再限定 `ensure-all` 守护进程的目标窗口 —— 目标始终是该 tmux server 上的每个窗口（见下文）。

### 所有窗口（始终开启）

侧边栏始终覆盖该 tmux server 上的 **每个** tmux 窗口——包括没有 pi 会话的窗口（nvim、shell、ssh），既覆盖已有窗口，也覆盖之后新建的窗口。v5 起已不再有只覆盖当前窗口的选项：`ensure-all` 守护进程始终以 `--all-windows` 启动。

- 在 `session_start` 时，以及在扩展每次激活时（通过 `/pi-status reload`、`/pi-status on` 重新激活，或在未激活时通过 `/pi-status state <s>` 激活），只要 `tmux.sidebar.enabled` 为 true，`activate()` 就会调用 `TmuxSidebar.ensureAll()`，执行 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows --all-sessions|--session --exit-when-empty <n>'`。窗口范围始终是 `--all-windows`，`--all-sessions`/`--session` 只传递守护进程转发给它创建的面板的展示范围。该守护进程由 tmux server 以分离方式启动，因此 pi 进程退出后仍继续运行，不受 `/pi-status off`、反激活或 kill 面板影响。`<node>` 是绝对的 `process.execPath`（不保证 tmux server 的 `PATH` 可用）。`--exit-when-empty` 取 `tmux.sidebar.exitWhenEmptySeconds`（截断为整数；`0` 表示永不退出）。
- 按 tmux server 单例：守护进程持有锁文件 `<storeDir>/sidebar-ensure-all-<hash>.lock`（`$TMUX` 中 tmux server id 的 sha256 的前 12 位十六进制；`TMUX` 未设置时为 `default`），内容为其 pid，权限 0600。第二个守护进程若发现锁中的 pid 仍存活，会静默以 0 退出；损坏或 pid 已死的锁通过临时文件 + rename 原子替换；正常退出、SIGINT 与 SIGTERM 时删除锁。因此重复的 `ensureAll()` 调用（多个 pi 会话、`/pi-status:sidebar enable`/`reload`、重新激活）绝不会叠加守护进程。
- 每个 tick（间隔 `--interval-ms`，默认 1000 ms）守护进程列出该 server 上的每个窗口（`tmux list-windows -a -F '#{window_id}'`），读取每个窗口的面板（`tmux list-panes -t <window> -F '#{pane_id}\t#{@pi_sidebar}'`），跳过已有 `@pi_sidebar=1` 面板的窗口，否则切出一个左侧面板（`-hbf -l <width> -d -t <window>`）运行同样的 `watch` 命令（带 `--color`），工作目录为守护进程自身的 cwd，然后将其标记为 `@pi_sidebar=1`。无法读取面板列表的窗口会被跳过——读取失败绝不会造成重复切分。
- 当 tmux 无法再列出窗口（server 已不存在），或在 `--exit-when-empty N`（`N > 0`）下 store 中连续 `N` 秒没有任何活跃记录时，守护进程以 0 退出。与 `watch` 一样，计时从第一次扫描到零记录时开始，一旦看到任何记录就重置。
- pi 关闭、`/pi-status off` 或反激活都不会杀掉该守护进程；它随 tmux server 结束或通过 `--exit-when-empty` 退出。关闭它的某个面板仍是安全的：只要守护进程还活着，下一个 tick 就会重建它。要停止它，请使用 `/pi-status:sidebar disable`（或存在侧边栏面板时的 `toggle`）、`node sidebar-cli.ts close-all`，或者杀掉锁文件中记录的 pid（`pkill -f 'sidebar-cli.ts ensure-all'`）。
- 面板由守护进程创建而非 pi 进程创建，因此 `/pi-status status` 显示 `pane=-`（以及 pi 自己窗口的 `window=<window>`）。

## Store 记录

每个进程发布 `<pid>.json`，必需字段为 `version`（1）、`pid`、`sessionId`、`state`、`updatedAt`，可选字段为 `tmux` 位置。新增可选字段在未知时省略，因此旧读取方与旧记录依然有效：

- `cwd` — 会话工作目录（`ctx.cwd`）。
- `title` — 会话名（`ctx.sessionManager.getSessionName()`），为空时省略。
- `worktree` — `{ root, name, branch?, linked }`，来自 `detectWorktree(cwd)`；不在 git 仓库时省略。
- `subagents` — `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` 数组，来自 `SubagentTracker.snapshot()`。
- `usage` — 从会话分支中 assistant 消息累计的 token 用量 `{ input, output, cacheRead, cacheWrite, cost, total }`（`total = input + output + cacheRead + cacheWrite`）；`total === 0` 且 `cost === 0` 时省略。
- `context` — 来自 `ctx.getContextUsage()` 的 `{ tokens, window, percent }`；`percent` 为已用上下文百分比（回退卡片中低于 80 为黄色，80 及以上为红色）；宿主不上报时省略。
- `statusline` — 该 agent 自身 `variant: "sidebar"` pi-statusline 渲染结果的快照 `{ width, lines }`，侧边栏卡片就是绘制这些行（v4 新增）；在收到回复之前省略。`width` 是渲染这些行时使用的卡片内容宽度，`lines` 按原样存储（保留 truecolor ANSI）。该字段由 `StatusStore.publishStatusline(snapshot | undefined)` 写入，它只修补 `<pid>.json` 的 `statusline` 键（`state`、`updatedAt`、`sessionId` 等字段保持不变；传 `undefined` 删除该键；记录不存在、不可读或非法时严格 no-op；原子写入：临时文件 + rename）。`publish()` 不接受 `statusline`，重写记录时不会带它——紧接着会请求一次新的渲染。

v2 新增的可选字段在读取时校验：`usage` 各字段与 `context.tokens`/`percent` 必须是有限且 ≥ 0 的数值，`context.window` 必须是有限且 > 0 的数值；包含非法值的记录会被跳过，与其他可选字段一致。v4 的 `statusline` 字段同样校验：必须是对象、`width` 为有限且 > 0 的数值、`lines` 为字符串数组，否则该记录被跳过。记录版本仍为 `version: 1`，旧读取方会忽略不认识的字段。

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

`width` 会被钳制到 4–500 之间；非数值回退到默认值。布尔值（`enabled`、`allSessions`）只接受 `true`/`false`，其它值回退到默认值。现有配置里的未知键（包括 v5 移除的键）会被忽略且不报错；只设置 `tmux.sidebar.width` 的配置层会保留上面其它侧边栏默认值。侧边栏始终覆盖每个 tmux 窗口，因此没有窗口范围选项。

示例见 `config.example.json`。
