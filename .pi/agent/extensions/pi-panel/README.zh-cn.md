# pi-panel

Pi 的面板界面：tmux 侧边栏（面板生命周期、按 tmux server 唯一的 `ensure-all` 守护进程、卡片渲染、点击跳转/折叠）以及给侧边栏供料的卡片发布者。`pi-panel` 从 `../pi-status` 导入（`render.ts`、`store.ts`、`aggregate.ts`、`worktree.ts`）；`pi-status` 从不导入 `pi-panel`。

## 架构

```
              ~/.pi/agent/pi-status.json   render.{lines,modules,focus}
                             │
                ┌───────────────────────────────────────┐
                │ pi-status    library + data           │
                │ render.ts    renderLines() + timing   │
                │ config-render.ts · store.ts · tmux.ts │
                └────────────┬───────────┬──────────────┘
                             │           │
                     ┌───────┘           └───────────────────────┐
                     ▼ import only                               ▼ import only
   ┌──────────────────────────────────┐                 ┌────────────────────┐
   │ pi-statusline  thin footer shell │                 │ pi-panel           │
   │ ctx.ui.setFooter()               │                 │ sidebar + cards    │
   │ /statusline                      │                 │ /pi-panel:sidebar │
   └──────────────────────────────────┘                 └────────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

文件：`index.ts`（扩展本体：配置、卡片发布者、面板表 + `/pi-panel:sidebar`）、`pane.ts`（`TmuxSidebar`：分离执行的 tmux 命令）、`sidebar.ts`（`renderSidebarLines`：卡片布局 + 点击命中区）、`sidebar-cli.ts`（在侧边栏面板内运行、并作为 `ensure-all` 守护进程的独立 CLI）。

## 卡片发布者

agent 这一侧把自己的 footer 行渲染成 pi-status 记录里的 `card: { width, lines }`，这正是侧边栏绘制的内容。

- 激活：TUI 会话（`hasUI && mode === "tui"`）的 `session_start` 且 `cfg.enabled` 为真时，打开 `new StatusStore(cfg.store.directory)`，立即渲染一次，并启动 `CARD_RENDER_INTERVAL_MS = 1000` 毫秒的定时器（已 unref）。`enabled` 为 false 时的 `session_start` 完全跳过激活。
- 每次 tick（以及每次因事件触发的重算）都先算出 `width = computeCardWidth(cfg.sidebar.width)` —— 为 `│ ` 与 ` │` 留出边框后取 `Math.max(8, Math.trunc(width) - 4)`，配置宽度不是有限数字时取 `30` —— 再调用 `renderLines(ctx, undefined, width, {})`，因此卡片内容完全跟随 pi-status 的 `render` 配置（`lines`、`modules`、`focus`），不带 footer data。
- 每当收到 `pi-status:update` 且其 `directory` 等于本进程的存储目录、`pid` 为空或等于本进程 pid 时重新渲染；每次收到 pi-status 的 `subscribeRenderInvalidation` 通知（state/focus/timing 变化、1 秒 elapsed ticker、100 毫秒动画帧 ticker）也会重新渲染。数组形式的 `valueMap` 项（例如会动的 `piState` spinner）就是靠它绕过 1 秒卡片定时器立即重绘的；`sameCard` 保证相同的快照不会被写入。
- 只有当本 pid 的记录存在、且新快照与磁盘上的 `card` 不同（`sameCard` 比较宽度和每一行）时，才用 `store.publishCard({ width, lines })` 写入。渲染抛错、记录不存在、补丁失败都是静默空操作，会在下一个 tick 或下一次 update 时重试。
- `session_shutdown` 清除定时器并关闭 store 句柄；记录、记录的 `card` 键以及任何侧边栏面板都不受影响。

## 侧边栏生命周期

- `session_start`（TUI，且 `cfg.enabled` 与 `cfg.sidebar.enabled` 都为真）调用 `TmuxSidebar.ensureAll()`，它发出分离命令 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`。`<node>` 是绝对路径 `process.execPath`（tmux server 的 `PATH` 没有保证）。
- `TmuxSidebar.create()` 在 `config.enabled` 为 false、缺少 `$TMUX` 或 `$TMUX_PANE`、或 `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` 返回空时返回 `null`（侧边栏保持关闭）。由于 `sidebar.enabled: false` 正是通过这个检查关闭自动打开的，`/pi-panel:sidebar` 命令会以 `{ ...cfg.sidebar, enabled: true }` 调用 `TmuxSidebar.create()`，因此自动打开关闭时 `enable`、`disable`、`reload`、`toggle` 仍然可用。
- 守护进程按 tmux server 唯一：它持有 `<store>/sidebar-ensure-all-<hash>.lock`（`$TMUX` 中 tmux server id 的 sha256 前 12 个十六进制字符；`TMUX` 未设置时用 `default`，内容是 pid，权限 0600）。第二个守护进程发现锁里是存活 pid 就静默退出 0；锁内容格式错误或 pid 已死则用原子替换更新；正常退出、SIGINT 与 SIGTERM 时都会删除锁。
- tmux server 上每个窗口都会有侧边栏面板：守护进程总是以 `--all-windows` 运行，并在每个还没有 `@pi_sidebar=1` 面板的窗口创建一个左侧面板（`split-window -hbf -l <width> -d`）。面板被标记为 `@pi_sidebar=1`，运行 `node <abs sidebar-cli.ts> watch ...`。
- `sidebar.allSessions` 只决定转发给面板的显示范围（`--all-sessions` 列出该 tmux server 上的所有 agent，`--session` 只列出面板所在 tmux session 内的 agent），从不影响守护进程针对哪些窗口。
- `sidebar.exitWhenEmptySeconds`（默认 600，`0` 表示永不）作为 `--exit-when-empty` 转发：面板/守护进程在存储里连续这么多秒没有活跃记录后退出。
- `session_shutdown`、`enabled: false` 或反激活都不会杀面板。只有 `/pi-panel:sidebar disable`（或存在面板时的 `toggle`）或 `sidebar-cli.ts close-all` 会停止守护进程并杀掉 `@pi_sidebar=1` 面板。关掉某个面板是安全的：只要守护进程还活着，下一个 tick 就会重建它。

## 命令 `/pi-panel:sidebar`

面板命令都位于 `pi-panel:` 命名空间下：扩展的面板表里每个面板条目都会注册 `/pi-panel:<panel>`，因此以后新增的面板也是 `/pi-panel:<panel>`（例如 `/pi-panel:kanban`）。无论命令命名空间如何，扩展目录与配置文件仍沿用 `pi-panel` / `pi-panel.json` 的名字。

`/pi-panel:sidebar [enable|disable|reload|toggle]` 注册时带参数补全（`panelCompletions` 提供 `enable`、`disable`、`reload`、`toggle`）。只读取第一个词，会转小写（大小写不敏感），多余词忽略，每个动作都可重复执行。非 TUI 下警告 `pi-panel:sidebar: unavailable outside the TUI` 且什么都不做（宿主完全没有 UI 时这条提示也不会发出）。

- `enable` —— 运行时把 `sidebar.enabled` 设为 true 并确保侧边栏启动（提示 `pi-panel:sidebar: enabled`；tmux 不可用时警告 `pi-panel:sidebar: enabled (tmux unavailable)`，运行时开关仍会设置）。
- `disable` —— 运行时把 `sidebar.enabled` 设为 false 并执行 `close-all`（向守护进程发 SIGTERM，并杀掉该 tmux server 上所有 `@pi_sidebar=1` 面板）；提示 `pi-panel:sidebar: disabled`（tmux 不可用时带后缀 ` (tmux unavailable)`）。不会删除 store 记录。
- `reload` —— 调用 `resetRenderConfigCache()` 并触发 `reload-all`，然后提示 `pi-panel:sidebar: reloaded`（tmux 不可用时带后缀 ` (tmux unavailable)`）。从不改变 `sidebar.enabled`。
- `toggle` —— 若 `hasAnyPane()` 为真（该 tmux server 上存在带 `@pi_sidebar=1` 标记的面板）则等同 `disable` 并提示 `pi-panel:sidebar: off`，否则等同 `enable` 并提示 `pi-panel:sidebar: on`；tmux 不可用时 `hasAnyPane()` 为 false，因此会走 enable 分支。
- 不带参数 —— 以 info 级别发两行：`pi-panel:sidebar: enabled=<bool> panes=<yes|no> width=<w>` 与 `usage: /pi-panel:sidebar [enable|disable|reload|toggle]`；参数无法识别时以 warning 级别发同样的两行。

`enable`/`disable` 只改运行时开关，从不写回配置文件。这些命令都经过 `tmux run-shell -b`，所以面板与守护进程会在下一个守护进程 tick（约 1 秒）才变化，而不是在命令处理器内同步完成。

## 卡片布局

```
Pi agents · 2 · 1 running

▌ pi-status
╭──────────────────────────────────────╮
│   ~/src/app   main                   │
│   claude-opus  high  priority        │
├──────────────────────────────────────┤
│ Subagents · 2 · 1 running          ▾ │
│ ⠧ worker login · 12.4k tok · 50s     │
│   ✓ explore scan · 3.1k tok · 45s    │
╰──────────────────────────────────────╯
▌ pi-panel
╭──────────────────────────────────────╮
│ statusline pending…                  │
╰──────────────────────────────────────╯
```

- 存储为空时整个渲染就是 `Pi agents · 0`、一个空行、`no active agents`。
- 表头：`Pi agents · <N>`，只要有可见记录处于 `gen` 状态就加上 ` · <G> running`，随后一个空行。
- 项目块：记录按项目名 `parseProjectName(worktree.root ?? cwd ?? "")`（为空时是 `?`）分组，块按项目名升序排列，标题为 `▌ <project>`。块内的 agent 先按标签升序（worktree 分支，否则 worktree 名称，否则 `cwd` 的项目名，否则 `-`），再按状态优先级 `gen` < `done` < `idle`，再按 `updatedAt` 降序，最后按 `pid` 升序。
- 卡片边框：每个 agent 是一张宽度为 `W` 的卡片 —— 渲染宽度取 `--cols N`，否则取 tmux `#{pane_width}`，否则 80，最小 12 列（`--cols` 最大 500）。边框行是宽度 `W` 的 `╭─╮`（顶）、`├─┤`（分隔）、`╰─╯`（底）；内容行是 `│ ` + 适配到 `W-4` 可见列的内容 + ` │`。适配是 ANSI 感知的，保留 SGR 序列，溢出时以 `…` 截断并用空格补齐，使边框对齐。
- 卡片内容是 `record.card.lines`（由本扩展发布的卡片行）；颜色模式下保留 ANSI，关闭颜色时去掉。`card` 缺失或为空时卡片只显示一行暗淡的占位文本 `statusline pending…` —— 不会合成任何其他内容。
- 子代理区（仅当 `record.subagents` 非空）：一行分隔边框、一行可折叠标题内容 `Subagents · <N>`（有 `R` 个子代理处于 `queued`/`running` 时加 ` · <R> running`）并在右侧对齐一个 `▾`（展开）或 `▸`（折叠）标记，然后是各行，最后是卡片底边框。各行先按 `startedAt` 升序再按 `id` 升序排序，行首直接是状态字符（不再有 `- ` 前缀），渲染为 `"  ".repeat(min(depth, 3) - 1) + "<glyph> <type> <description>[ · <tokens> tok] · <duration>"`，所以剩下的缩进只有嵌套缩进；状态字符为 running `●`（会动，见下）、queued `○`、completed `✓`、steered `»`、aborted/stopped `■`、error/failed `✗`，其他为 `·`；description 会压缩空白（为空时退回 `type`）；`running`/`queued` 行显示 `now - startedAt`，已结束行显示 `durationMs`（`45s` / `2m` / `1h30m`）；token 显示为 `950` / `12.3k` / `1.2M`。最多 8 行（`maxSubagents`），被隐藏时再追加一行 `  … +<k> more`。
- `running` 子代理的状态字符是动画的：它取自 pi-status `piState` 模块的 `valueMap` 数组项（随扩展发布的 `piState.valueMap.gen` 即一组盲文字符帧，每帧 100 毫秒），按 `frames[Math.floor(now / 100) % frames.length]` 从渲染器自己的时钟 `now`（即 `options.now`）取帧，存储记录本身保持静止。帧由侧边栏直接读取 pi-status 的配置层（先 `~/.pi/agent/pi-status.json`，再 `pi-status/config.json`；侧边栏不知道 agent 的 cwd，所以不读项目层）；没有配置数组项（或只有一帧）时该行仍使用静态 `●`。只有 `running` 行会动 —— `queued`、`completed`、`steered`、`aborted`、`stopped`、`error`、`failed` 以及未知状态 `·` 都保持不变，颜色也不会变；`Subagents · N · R running` 与 `Pi agents · N · R running` 两个表头同样不做动画。
- 卡片之间直接紧贴排列，不加空行（项目块之间也不加）；最后一张卡片之后没有多余空行。
- 视口（viewport）：给出 `rows` 时（`--rows N`，或 `watch` 循环里面板的 `#{pane_height}`；`0`/省略 = 不限），渲染被裁剪为 `scrollOffset .. scrollOffset + rows - 1` 这段行，命中区的行号也换算为视口内的行号；`scrollOffset` 被夹在 `0 .. max(0, totalRows - rows)` 内。`renderSidebarLines` 会返回 `totalRows`、`scrollOffset`、`maxScrollOffset` 和 `animating`（当**可见**行里有由帧时钟驱动的行时为真，即已绘制的 `running` 子代理行且 `piState` 数组至少 2 帧 —— 被折叠的区域、被 `maxSubagents` 隐藏的行、被视口裁掉的行都不算）。滚动偏移为 0 时列表顶部始终可见，内容溢出不再把上面的行挤出屏幕。
- 高亮卡片：只有 `tmux.paneId` 等于侧边栏面板自身所在 tmux 窗口的**活动面板**（`hostPaneId`，在数据刷新 —— interval tick、存储变化、resize —— 时用 `tmux display-message -p -t <window> '#{pane_id}'` 重新探测，最快每 `HOST_PANE_PROBE_MS`（500 毫秒）一次，且当侧边栏所在窗口没有任何 agent 记录或颜色关闭时完全跳过探测；滚动或折叠的重绘不会重新探测。其中 window 来自启动时解析一次的 `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'`）的那个 agent 会高亮，其卡片每一行都带灰色背景 `\x1b[48;2;54;58;79m`，并在每个内层 `\x1b[0m` 之后重新施加、行尾复位；其边框行使用蓝色而非 comment 灰。这只在颜色模式下发生 —— `color: false` 时 `renderSidebarLines` 返回纯文本、不含任何 SGR 字节（卡片里的 ANSI 也一并去掉），且 `watch` 会跳过活动面板查询。没有 `tmux` 位置或位于其他面板的记录永远不会高亮 —— 包括同一窗口里的多个 agent；下一次重绘（默认每 `--interval-ms` 1 秒）时高亮会跟随面板焦点切换。
- 返回的每一行可见宽度都不超过 `W`，且永不换行。
- 颜色：`watch` 中 stdout 为 TTY 或带 `--color` 时开启，`--once` 除非显式 `--color` 否则关闭；`--no-color` 强制关闭，此时 `renderSidebarLines` 不产生 SGR 字节，卡片里的 ANSI 也会被去掉。`--no-color`/`--color` 以命令行上最后一个为准。这个「无转义字节」的保证只覆盖卡片内容：`watch` 不论颜色如何都会写光标与重绘序列 —— 启动时 `\x1b[?25l`、每帧用 `paintFrame`、退出时 `\x1b[?25h`（鼠标开启时另有 `\x1b[?1000h\x1b[?1006h` / `\x1b[?1000l\x1b[?1006l`）。只有 `--once` 只写出帧文本，且没给 `--color` 时输出完全不含转义字节。

## 点击

- stdout 为 TTY 且未给 `--no-mouse` 时，`watch` 用 `\x1b[?1000h\x1b[?1006h` 开启鼠标上报，并会无条件隐藏光标（`\x1b[?25l`）、退出时恢复（`\x1b[?25h`），鼠标开启时退出还会关闭上报（`\x1b[?1000l\x1b[?1006l`）。tmux 需要 `set -g mouse on` 才能把点击送进面板。`--no-mouse` 关闭鼠标处理；`--once` 只打印一帧，永不处理点击。
- 左键（SGR 鼠标 button 0，结尾 `M`）点击任何卡片行 —— 边框、内容行、分隔线、子代理行 —— 或点击项目标题（跳转到该块第一个 agent）都会跳到该 agent 的面板：agent 在侧边栏自己的 tmux session 内时，先执行 `tmux select-window -t <window>`（该 agent 有窗口时），再执行 `tmux select-pane -t <pane>`；agent 在另一个 session 时（`--all-sessions` 下会出现），先用 `display-message` 解析侧边栏所在 session 与目标面板所在 session，再对侧边栏 session 的每个已连接 client 执行 `tmux switch-client -c <client> -t <pane>`（这一条命令同时切换 session、当前窗口和活动面板）。
- 鼠标滚轮上/下（SGR 鼠标 button 64/65，结尾 `M`）每次滚 3 行（`SCROLL_STEP`），偏移夹在 `0 .. maxScrollOffset` 内，立即用缓存记录重绘，不读存储也不调用 tmux。点击命中按可见（视口相对）行号匹配。
- 左键点击 `Subagents … ▾/▸` 标题行会在折叠/展开之间切换该 agent 的子代理区并立即从缓存记录重绘（绕过 100 毫秒的绘制节流）；绝不执行 `select-window` 或 `select-pane`。
- `  … +<k> more` 溢出处理行没有命中区，不可点击。
- 命中区属于另一个 tmux server、没有 `paneId`，或记录没有 tmux 位置时，点击被忽略（没有 `tmux` 的记录根本不会产生命中区）。
- 折叠状态只存在于 `watch` 进程内存中，按 agent id（`sessionId`，否则 `String(pid)`）索引；重启面板或 `--once` 会把所有区块恢复为展开。
- 原始模式下 Ctrl-C 会以字节 `\x03` 到达并停止面板。

## 手动 CLI（`sidebar-cli.ts`）

`node sidebar-cli.ts <command>` —— `-h` / `--help` 把用法打印到 stderr 并退出 0；解析错误打印 `sidebar: <error>` 加用法并退出 2。用法文本为：

```
Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions|--session] [--cols N] [--rows N] [--no-mouse]
                       [--color|--no-color] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts ensure-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session]
                            [--interval-ms MS] [--exit-when-empty SECONDS]
  sidebar-cli.ts close-all [--store DIR]
  sidebar-cli.ts reload-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session] [--exit-when-empty SECONDS]
```

默认值：`--interval-ms 1000`（最小 50）、`--width 34`（限制在 4–500）、`--cols 0`（0 表示从面板解析）、`--rows 0`（0 表示在 `watch` 循环里解析面板的 `#{pane_height}`；`--once` 只有显式给出 `--rows` 才裁剪，从不查询面板高度）、`--exit-when-empty 0`（永不退出）、`--all-sessions`（否则 `--session`）、`--all-windows`（否则 `--current-session`）、鼠标开启。`--all-windows|--current-session` 与 `--all-sessions|--session` 是两个独立的组，每组中命令行上最后一个标志生效。`--interval-ms`、`--width`、`--cols`、`--rows` 会被截断为整数并夹到范围内（分别为 ≥ 50、4–500、0–500、0–500）。`--exit-when-empty` 只夹到 0 … `Number.MAX_SAFE_INTEGER`，**不**截断，因此 `parseArgs` 接受小数秒，`watch` 直接按 `秒 * 1000` 使用；而为 `ensure-all` / `reload-all` 构造的守护进程命令在转发前会用 `Math.trunc` 截断它。任何数值参数给了非数值都属于解析错误。

- `watch` 用 `paintDiff(prev, lines)` 原地**按行做差**重绘：只有文本变化的行才写出，每行是 `\x1b[<n>;1H` + 行内容 + `\x1b[0m\x1b[K`；每个绘制块以 `\x1b[H`（回到左上角，绝不发 `\x1b[2J`）开头。它绝不发送 ED 2（`\x1b[2J`）—— tmux 会把 ED 2 当作整屏上滚，于是每个 tick/帧的清屏重绘都会把一整帧推进该面板的回滚历史（17 个侧边栏 × 1M 行 history-limit 会让 tmux server 的内存与重绘开销在数小时内爆掉）—— 帧里也没有换行符，所以不会滚动面板。每帧重画所有行还会让 tmux 把整个面板重新发给客户端、让终端光标在面板间跳来跳去（看起来就是闪烁）；做差之后，10 Hz 的 spinner 只重写一行。没有任何变化的帧对应空块（空闲 tick 不写任何字节）；首次绘制时用一次 `\x1b[J` 清掉帧以下区域。
- `watch` —— 面板渲染器。开始时解析一次渲染宽度（`--cols` 大于 0 时用它，否则用 `$TMUX_PANE` 的 tmux `#{pane_width}`，否则 80，上限 500）、解析一次侧边栏所在 tmux 窗口、解析视口高度（`--rows` 大于 0 时用它，否则用 `$TMUX_PANE` 的 tmux `#{pane_height}`，否则不限）并会在 `SIGWINCH` 时重新解析，以及（带 `--session` 时）所在 tmux session 的面板集合。存储变化、每个 `--interval-ms` tick、`SIGWINCH` 都会重绘，最快每 100 毫秒一次（`MIN_DRAW_GAP_MS`）—— 卡片内容里会动的东西（例如 pi-status 中数组形式的 `valueMap`）靠卡片发布者重写存储记录来驱动重绘。此外，只要上一帧返回了 `animating`，循环就会自己按 100 毫秒一帧的节奏（即 pi-status valueMap 的帧长，仍受 `MIN_DRAW_GAP_MS` 限制）请求重绘，用的是缓存记录：既不提高 1 秒的数据 tick 频率，也不重新读存储或探测 tmux，而 `paintDiff` 只写出状态字符变化的那一行，所以父 agent 空闲而子代理在跑时每帧只有一行输出。当可见行里不再有 running 子代理（例如记录报出子代理已完成、该区域被折叠、或该行滚出视口）时动画会自行停止。数据刷新（tick、存储变化、resize）会重新读取存储，并在颜色模式下重新解析侧边栏所在窗口的活动面板，使高亮卡片跟随面板焦点；滚动与折叠重绘复用缓存记录与缓存的活动面板，不读存储也不调用 tmux。`--once` 打印一帧（只有显式给 `--rows` 才裁剪）后退出 0，不处理鼠标。带 `--exit-when-empty N`（`N > 0`）时，在存储列出零条记录持续 N 秒后退出 0。
- `ensure` / `toggle` —— 需要 `$TMUX` 与 `$TMUX_PANE`；否则把 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 打印到 stderr 并退出 0。两者都用 `display-message #{window_id}` 解析当前窗口并读取其面板；`ensure` 复用已有的 `@pi_sidebar=1` 面板，否则切出一个左侧面板 `-hbf -l <width> -d -P -F '#{pane_id}' -c <cwd> <watch command>` 并标记为 `@pi_sidebar=1`；`toggle` 则杀掉已有的标记面板，没有时创建一个。
- `ensure-all` —— 按 tmux server 唯一的守护进程（前台运行直到被中断）。带 `--current-session` 且没有 `$TMUX_PANE` 时打印 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 并退出 0，且不获取锁。否则取得锁后循环：列出目标窗口（`--all-windows` = `tmux list-windows -a`，`--current-session` = `tmux list-windows -t "$TMUX_PANE"`），跳过已有 `@pi_sidebar=1` 面板的窗口，对剩下的每个窗口用同一条 `watch` 命令切出一个左侧面板（守护进程创建的面板总是带 `--color`），然后睡完本 tick 剩余的时间。面板列表为空的窗口会被跳过 —— 读取失败绝不导致重复切分。当 tmux 无法再列出目标窗口时退出 0，或者带 `--exit-when-empty N`（N > 0）且在存储里连续 N 秒没有活跃记录后退出；计时从第一次看到零条记录开始，一旦看到任何记录就重置。正常退出、SIGINT 与 SIGTERM 都会释放锁。
- `close-all --store DIR` —— 停止本 tmux server 的守护进程（向锁文件中的 pid 发 SIGTERM，每 20 毫秒轮询最多 500 毫秒，再删除锁文件），然后执行 `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`，对每一行标记为 `@pi_sidebar=1` 的执行 `tmux kill-pane -t <pane_id>`。未标记的面板永不被触碰，但该操作是全 server 范围的：其他 tmux session 中的侧边栏面板也会被杀。`list-panes` 或 `kill-pane` 失败会被跳过；不向 stdout/stderr 写任何内容，退出 0。
- `reload-all` —— 同步执行与 `close-all` 相同的步骤，然后通过 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'` 分离启动一个新的 `ensure-all` 守护进程。守护进程在第一个 tick 重建侧边栏面板。退出 0。

锁路径：`<store>/sidebar-ensure-all-<hash>.lock`，其中 `<hash>` 是 tmux server id（取自 `$TMUX`，`TMUX` 未设置时用字面量 `default`）的 sha256 前 12 个十六进制字符。

会话范围：`allSessions: true`（`--all-sessions`）列出该 tmux server 上所有活跃 pi agent；`allSessions: false`（`--session`）只列出 `tmux.paneId` 属于 `$TMUX_PANE` 所在 tmux session 面板集合的记录（`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`），没有 `tmux` 位置的记录会被丢弃。如果 tmux 无法回答面板查询，`--session` 退回为不过滤，面板继续运行。

## 配置（`~/.pi/agent/pi-panel.json`）

分层（后者覆盖前者）：

1. 内置默认
2. `~/.pi/agent/pi-panel.json`
3. 本扩展旁边的 `pi-panel/config.json`
4. `<cwd>/.pi/pi-panel.json`（仅受信任项目）

`mergeConfig` 顶层键浅合并，`store` / `sidebar` 块再深一层合并，因此只设置 `sidebar.width` 的一层会保留其他侧边栏默认值。

```json
{
  "enabled": true,
  "store": { "directory": "" },
  "sidebar": {
    "enabled": true,
    "width": 34,
    "allSessions": true,
    "exitWhenEmptySeconds": 600
  }
}
```

- `enabled` —— 本扩展的总开关：为 false 时 agent 侧完全不激活（不发布卡片，`session_start` 也不启动 `ensure-all`）。
- `store.directory` —— 必须与 pi-status 的 `store.directory` 一致，卡片补丁与侧边栏的记录监听才能看到同一批 `<pid>.json`。留空（或非字符串）使用默认值（`$XDG_RUNTIME_DIR/pi-status`，否则 `/tmp/pi-status-<uid>`）。
- `sidebar.enabled` —— `session_start` 时自动启动 `ensure-all` 守护进程。
- `sidebar.width` —— 侧边栏面板宽度（列），整数并夹在 4–500（发布的卡片按 `width - 4` 渲染，最小 8）。
- `sidebar.allSessions` —— 布尔值，决定守护进程的显示范围是 `--all-sessions`（true）还是 `--session`（false）。
- `sidebar.exitWhenEmptySeconds` —— 整数并夹到 ≥ 0；面板/守护进程在没有活跃记录这么多秒后退出，`0` 表示永不退出（默认 600）。

布尔字段（`enabled`、`sidebar.enabled`、`sidebar.allSessions`）只接受真正的 `true`/`false`，其他值退回默认值。非数值的 `width` / `exitWhenEmptySeconds` 也退回默认值。带注释的模板见 `config.example.json`。

## 说明

- 这里的一切都由 TUI 驱动：非 TUI 会话（`hasUI=false` 或 `mode !== "tui"`）不发布任何内容、不触碰存储，也不执行任何 tmux 命令。
- 卡片内容跟随 `~/.pi/agent/pi-status.json` 里 pi-status 的 `render` 配置。
- 改完配置或代码后执行 `/pi-panel:sidebar reload`（重置渲染配置缓存并重启面板）或 `/reload`。
- tmux 用户：点击需要 `set -g mouse on`，焦点状态需要 `set -g focus-events on`。
