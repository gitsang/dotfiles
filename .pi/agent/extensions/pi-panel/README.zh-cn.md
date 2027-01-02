# pi-panel

Pi 的面板界面：tmux 侧边栏（面板生命周期、按 tmux server 唯一的 `ensure-all` 守护进程、按 store 唯一的渲染器守护进程 + 轻量画家面板、卡片渲染、点击跳转/折叠）以及给侧边栏供料的卡片发布者。`pi-panel` 从 `../pi-status` 导入（`render.ts`、`store.ts`、`aggregate.ts`、`worktree.ts`）；`pi-status` 从不导入 `pi-panel`。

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
   │ /pi-statusline                   │                 │ /pi-panel:sidebar │
   └──────────────────────────────────┘                 └────────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

侧边栏渲染路径（默认 `sidebar.renderer: "daemon"`；`"local"` 保留旧的每面板 watch）：

```
tmux server
  ensure-all (node, 每个 tmux server 一个) ── 约每 2s：锁里的 pid 已死 → 启动渲染器守护进程
     ├─ 为每个窗口切出一个侧边栏面板（优先画家，否则 node watch）
     ▼
  renderer daemon (node, 每个 store + tmux server 一个)
     ├─ 唯一的 store fs.watch + list() · 每个 (scope, width, color) 只调用一次 renderSidebarLogicalFrame
     ├─ 唯一的 `list-panes -a` 活动面板查询 · <store>/sidebar-ui.json（共享折叠状态）
     ▼  UDS $XDG_RUNTIME_DIR/pi-panel/d-<hash12>.sock  (NDJSON, proto 1)
  sidebar 面板查看器（每窗口一个；滚动 + 焦点 + 视口裁剪都在本地）
     ├─ sidebar-painter  (Go，由 sidebar-painter.go 按需编译)
     └─ node watch --renderer daemon  (无法编译画家时使用)
```

文件：`index.ts`（扩展本体：配置、卡片发布者、面板表 + `/pi-panel:sidebar`）、`pane.ts`（`TmuxSidebar`：分离执行的 tmux 命令）、`sidebar.ts`（`renderSidebarLines` + `renderSidebarLogicalFrame`：卡片布局 + 点击命中区）、`lead.ts`（两个侧边栏共享的通用 `lead` 卡片标记判定）、`sidebar-cli.ts`（独立 CLI：`watch` 查看器、`ensure`/`ensure-all`/`close-all`/`reload-all`、`daemon` 与 `status`）、`sidebar-daemon.ts`（渲染器守护进程）、`sidebar-viewer.ts`（node 守护进程客户端，即 `watch --renderer daemon`）、`sidebar-protocol.ts`（线协议、socket/锁路径、守护进程锁）、`sidebar-state.ts`（`sidebar-ui.json` 共享折叠状态）、`sidebar-paint.ts`（`paintDiff`）、`sidebar-input.ts`（鼠标解析 + 点击跳转）、`sidebar-painter.go`（Go 轻量查看器）。测试：`sidebar.test.ts`、`lead.test.ts`、`sidebar-cli.test.ts`、`sidebar-cli-daemon.test.ts`、`sidebar-daemon.test.ts`、`sidebar-viewer.test.ts`、`sidebar-state.test.ts`、`index.test.ts`、`pane.test.ts`。

## 卡片发布者

agent 这一侧把自己的 footer 行渲染成 pi-status 记录里的 `card: { width, lines }`，这正是侧边栏绘制的内容。

- 激活：TUI 会话（`hasUI && mode === "tui"`）的 `session_start` 且 `cfg.enabled` 为真时，打开 `new StatusStore(cfg.store.directory)`，立即渲染一次，并启动 `CARD_RENDER_INTERVAL_MS = 1000` 毫秒的定时器（已 unref）。`enabled` 为 false 时的 `session_start` 完全跳过激活。
- 每次 tick（以及每次因事件触发的重算）都先算出 `width = computeCardWidth(cfg.sidebar.width)` —— 为 `│ ` 与 ` │` 留出边框后取 `Math.max(8, Math.trunc(width) - 4)`，配置宽度不是有限数字时取 `30` —— 再调用 `renderLines(ctx, width, {})`，因此卡片内容完全跟随 pi-status 的 `render` 配置（`lines`、`modules`、`focus`）。branch 与 `ext-status` 模块（service-tier、orchestrate、pi-title、metrics-today-*）由 pi-status 渲染内核提供（`readGitBranch`、`setExternalStatus`），所以卡片不需要自己的 FooterDataProvider 也能显示与 footer 相同的值。
- 每当收到 `pi-status:update` 且其 `directory` 等于本进程的存储目录、`pid` 为空或等于本进程 pid 时重新渲染；每次收到 pi-status 的 `subscribeRenderInvalidation` 通知（state/focus/timing 变化、1 秒 elapsed ticker、100 毫秒动画帧 ticker）也会重新渲染。数组形式的 `valueMap` 项（例如会动的 `piState` spinner）就是靠它绕过 1 秒卡片定时器立即重绘的；`sameCard` 保证相同的快照不会被写入。
- 只有当本 pid 的记录存在、且新快照与磁盘上的 `card` 不同（`sameCard` 比较宽度和每一行）时，才用 `store.publishCard({ width, lines })` 写入。渲染抛错、记录不存在、补丁失败都是静默空操作，会在下一个 tick 或下一次 update 时重试。
- `session_shutdown` 清除定时器并关闭 store 句柄；记录、记录的 `card` 键以及任何侧边栏面板都不受影响。

## 侧边栏生命周期

- `session_start`（TUI，且 `cfg.enabled` 与 `cfg.sidebar.enabled` 都为真）调用 `TmuxSidebar.ensureAll()`，它发出分离命令 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n> [--renderer daemon]'`（`--renderer daemon` 只在守护进程模式下追加（默认即此模式）；CLI 自身的默认值是 `local`）。`<node>` 是绝对路径 `process.execPath`（tmux server 的 `PATH` 没有保证）。
- `TmuxSidebar.create()` 在 `config.enabled` 为 false、缺少 `$TMUX` 或 `$TMUX_PANE`、或 `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` 返回空时返回 `null`（侧边栏保持关闭）。由于 `sidebar.enabled: false` 正是通过这个检查关闭自动打开的，`/pi-panel:sidebar` 命令会以 `{ ...cfg.sidebar, enabled: true }` 调用 `TmuxSidebar.create()`，因此自动打开关闭时 `enable`、`disable`、`reload`、`toggle` 仍然可用。
- `ensure-all` 守护进程按 tmux server 唯一：它持有 `<store>/sidebar-ensure-all-<hash>.lock`（`$TMUX` 中 tmux server id 的 sha256 前 12 个十六进制字符；`TMUX` 未设置时用 `default`，内容是 pid，权限 0600）。第二个守护进程发现锁里是存活 pid 就静默退出 0；锁内容格式错误或 pid 已死则用原子替换更新；正常退出、SIGINT 与 SIGTERM 时都会删除锁。
- tmux server 上每个窗口都会有侧边栏面板：守护进程总是以 `--all-windows` 运行，并在每个还没有 `@pi_sidebar=1` 面板的窗口创建一个左侧面板（`split-window -hbf -l <width> -d`）。面板被标记为 `@pi_sidebar=1`，守护进程模式下运行编译好的 Go 画家（`sidebar-painter --socket <path> --window <window id> --all-sessions|--session --color --exit-when-empty <n>`），画家不可用时运行 `node <abs sidebar-cli.ts> watch ... --renderer daemon`；本地模式则运行 `node <abs sidebar-cli.ts> watch ...`（见渲染器守护进程）。创建面板时还会给它加保护：面板级选项 `synchronize-panes off` 让侧边栏不参与窗口的 `synchronize-panes`；每窗口的 `window-resized[9999]` / `window-layout-changed[9999]` 钩子在终端尺寸变化和布局命令（`select-layout`、`resize-pane`、拆分等）之后把侧边栏恢复为 `sidebar.width` 列（窗口比侧边栏还窄时 tmux 会夹紧到至少给主面板留 1 列）。如果某个布局把侧边栏堆叠成整行（`tiled`、`even-vertical`、`main-horizontal` 等），布局钩子会检测到（`window_id == <本窗口>`，且 `pane_height != window_height` 或 `pane_left != 0`）并把侧边栏重新打开为整高的左列（`break-pane -d` + `join-pane -hbfd -l <width>`），且保持原先的活动面板不变；两个钩子都包在 `if-shell -F '#{==:#{window_zoomed_flag},0}'` 里，缩放（zoom）期间跳过（否则 resize 会取消 zoom），取消缩放后再执行。布局钩子在这个包装之外还有一段自动退出检查：当侧边栏是窗口里最后一个面板时（`window_panes == 1`，此时唯一的面板就是活动面板，所以 `@pi_sidebar == 1` 成立，且 `@pi_sidebar_moving != 1`），它对自身执行 `kill-pane`，这样关掉最后一个 agent 面板后窗口会随之销毁，而不是留下一个只有侧边栏的窗口。重建由窗口选项 `@pi_sidebar_rebuild` 闩锁（break 前设置，列恢复后清除）：重建没能恢复列时也不会循环；列恢复正常后下一次布局变化或 `ensure-all` 会清除该闩锁。面板迁移期间钩子设置窗口选项 `@pi_sidebar_moving`，`ensure-all` 看到该标记就跳过该窗口的创建（并清除两个瞬态标记），因此不会把 `break-pane` 的短暂空档误判为缺少侧边栏而再切一个。`ensure-all` 强制**每个窗口只有一个侧边栏**：若某窗口出现多个 `@pi_sidebar=1` 面板，保留规范的那个（整高左列，否则当前 guard 的那个，否则第一个），重新给它装上 guard 钩子并 kill 其余；`toggle` 会 kill 所有带标记的面板。面板级选项 `@pi_sidebar_guard` 记录 `<版本>:<宽度>`（当前为 `5:<宽度>`）；当该标记缺失或过期（重新应用 sync opt-out、两个钩子、宽度和标记），或面板生效的 `synchronize-panes` 为 on 时，`ensure-all` 会对已有侧边栏面板做一次修复。
- 守护进程模式下 `ensure-all` 还监管渲染器守护进程：最多每 2 秒检查一次守护进程锁里的 pid，没有存活的守护进程时分离启动 `node sidebar-cli.ts daemon --store <dir> --renderer daemon`。它同时负责重启跑着旧代码的守护进程：锁里记录了守护进程的代码指纹（见「渲染器守护进程」），存活的守护进程指纹与磁盘上现在的代码不符 —— 或者锁里根本没有指纹（比指纹机制更早的守护进程）—— 就先 SIGTERM 停掉旧的、再启动新的。每个过期指纹只处理一次（不会每个 tick 反复杀/起），2 秒的监管节流照旧，因此跑着的 pi 会话不用手动 `/pi-panel:sidebar reload` 也能拿到侧边栏的新代码。渲染器守护进程是独立进程，不是 `ensure-all` 的一部分。
- `sidebar.allSessions` 只决定转发给面板的显示范围（`--all-sessions` 列出该 tmux server 上的所有 agent，`--session` 只列出面板所在 tmux session 内的 agent），从不影响守护进程针对哪些窗口。
- `sidebar.exitWhenEmptySeconds`（默认 600，`0` 表示永不）作为 `--exit-when-empty` 转发：面板（本地模式下即 `watch` 循环）在存储里连续这么多秒没有活跃记录后退出，`ensure-all` 守护进程在存储为空这么多秒后也退出。守护进程模式下查看器的退出由每帧的 `storeRecordCount` 驱动。
- `session_shutdown`、`enabled: false` 或反激活都不会杀面板。只有 `/pi-panel:sidebar disable`（或存在面板时的 `toggle`）或 `sidebar-cli.ts close-all` 会停止 `ensure-all` 守护进程与渲染器守护进程（两者均发 SIGTERM）并杀掉 `@pi_sidebar=1` 面板。关掉某个面板是安全的：只要 `ensure-all` 还活着，下一个 tick 就会重建它。

## 渲染器守护进程（`sidebar.renderer: "daemon"`，默认）

守护进程模式下，侧边栏由一个独立进程渲染：它独占 store 监听、渲染计算与活动面板的 tmux 查询；面板只是轻量查看器，只负责画帧与上报输入。

- **进程与锁。** 每个 `(store, tmux server)` 一个守护进程，持有 `<store>/sidebar-daemon-<hash12>.lock`（tmux server id 的 sha256 前 12 个十六进制字符，权限 0600；内容格式错误或 pid 已死的锁会被原子替换，锁里有存活 pid 时第二个守护进程立刻退出 0）。锁的第 1 行是裸 pid，可选的第 2 行是守护进程的**代码指纹**：把它实际加载的每个模块的 `(文件名, mtimeMs, size)` 排序后 hash 取 sha256 前缀 —— 即它的运行时 import 闭包：`sidebar-cli.ts`、`sidebar-daemon.ts`、`sidebar-viewer.ts`、`sidebar-state.ts`、`sidebar-paint.ts`、`sidebar-input.ts`、`sidebar-protocol.ts`、`sidebar-resize.ts`、`sidebar.ts`、`lead.ts` 以及 pi-status 的 `aggregate.ts`、`store.ts`、`web-card.ts`、`pi-state-frames.ts`（`sidebar-protocol.ts` 的 `sidebarCodeFingerprint()`；`sidebar-fingerprint.test.ts` 会遍历 import 图，加载的模块漏登记就报错）。改动其中任一文件都会改变指纹；改别的文件（文档、kanban 等）不会，所以一次 checkout 不会重启侧边栏。格式兼容是单向的：**新**读取方能解析旧守护进程写的纯 pid 锁（只读第 1 行，缺指纹视为 stale，于是把该守护进程升级一次）；**旧**读取方（整文件 `trim()` + `^[1-9]\d*$`）会把两行锁判成格式错误，也就是“没有存活的守护进程” —— 混合版本窗口（旧 `ensure-all` + 新的带指纹守护进程）里，旧监管每 2 秒尝试起一次 daemon，而新 daemon 发现锁里有存活 pid 就立刻退出 0：只是进程 churn（每 tick 一次 spawn + 立即退出），不会破坏 socket / 锁 / 状态，直到旧 `ensure-all` 退出或被 reload。`ensure-all` 监管它：最多每 2 秒用 `readLiveDaemonLockPid` 检查锁里的 pid —— 缺失或已死 → 分离启动 `node sidebar-cli.ts daemon --store <dir> --renderer daemon`；存活但指纹与当前不符（含来自旧守护进程的无指纹锁）→ 先 SIGTERM 旧守护进程，再启动替代者。过期重启按 `(store, tmux server)` + 过期指纹记录一次，并在守护进程重新与磁盘代码一致后清除，因此杀不死的守护进程或抢锁失败的启动都不会造成风暴。这就是升级之后 tmux 侧边栏不会悄悄画着旧的 `effectiveRecordState`/页头、而 pi-web 已经画新的原因；`sidebar-cli.ts status` 用 `code=ok|stale|-` 反映它。守护进程在没有客户端连接达 60 秒后退出 0（空闲计时器在 listen 时与最后一个客户端断开后武装），也会在 SIGINT/SIGTERM 或 socket server 出错时退出；退出时删除 socket 并释放锁。
- **每次刷新的工作。** 守护进程独占一个 `StatusStore.subscribe` 监听，并在每次刷新（1 秒 tick，以及 store 或共享状态变化的 10 毫秒防抖唤醒）时调用一次 `store.list()`；只保留 `record.tmux.serverId` 等于本 tmux server id（`TMUX` 未设置时为 `default`）的记录。按帧键 `(scopeKey, width, color)` —— `scopeKey` 在 `--all-sessions` 时是 `*`，否则是 `session:<sessionId>`（取 `hello.sessionId`，否则一次 `tmux display-message -p -t <paneId> '#{session_id}'`）—— 只调用一次 `renderSidebarLogicalFrame`。session 范围还会只保留 pane 位于 `tmux list-panes -s -t <sessionId> -F '#{pane_id}'` 结果中的记录（每次刷新都重新查询；查询失败或结果为空时得到空状态行，这一点与本地模式的不过滤回退不同）。单条 `tmux list-panes -a -F '#{window_id}\t#{pane_id}\t#{pane_active}'`（限制为每 500 毫秒一次）为所有客户端填充 `activePaneByWindow`。只要任一缓存帧 `animating`，守护进程就用缓存记录按 100 毫秒帧节重重绘（不读存储、不调 tmux）。内容（除 `seq` 外的所有字段）未变化的帧不会重发。每客户端背压最多保留一个待发帧；格式错误的行被跳过，socket 出错只断开该客户端。
- **Socket 与协议。** `$XDG_RUNTIME_DIR/pi-panel/d-<hash12>.sock`（`<store>\0<serverId>` 的 sha256 前 12 个十六进制字符），权限 0600，所在目录 0700；`XDG_RUNTIME_DIR` 未设置时目录为 `$TMPDIR/pi-panel-<uid>`，socket 路径超过 100 字节时也回退到那里。NDJSON，`proto: 1`。客户端发 `hello {proto, client?, paneId?, windowId?, sessionId?, allSessions, width, color}`、`resize {width}`（夹在 4–500，重新渲染新键）、`toggle {agentId}` 与 `ping`；守护进程发 `hello_ok {proto, pid, seq}`、`frame`、`pong`、`error` 与 `bye`。访问控制只靠 0700 目录 / 0600 socket 权限 —— 没有 peer 凭证检查。
- **帧。** 与视口无关：`seq`、`width`、`totalRows`、`animating`、`collapsed[]`、`rows[]`（`{text, focused?, agentId?, animating?}`；`focused` 即高亮变体，仅当客户端请求颜色时才出现）、`hits[]`（逻辑行号，索引 `rows`）、`agents[]`（`agentId` 及已知的 `paneId`/`windowId`/`serverId`）、`activePaneByWindow`、`storeRecordCount`。裁剪、滚动与焦点由各查看器自行解析。
- **查看器。** `ensure-all` 优先使用编译好的 Go 画家 `$XDG_RUNTIME_DIR/pi-panel/sidebar-painter`：用 `go build` 从 `sidebar-painter.go` 按需编译（超时 30 秒，先写 tmp 再 rename，权限 0755；目标 mtime ≥ 源文件时直接复用；编译失败后 30 秒内不重试）。`go` 或源文件不可用时，面板改用 `node sidebar-cli.ts watch ... --renderer daemon`。画家连接 socket、发送 `hello`（宽度 = 终端列数），使用与 node 查看器完全相同的 `paintDiff` 输出（绝对行定位 + `\x1b[H`，绝不发 ED 2，无变化时块为空）；启动时隐藏光标、除非 `--no-mouse` 否则开启鼠标上报、将 stdin 设为原始模式，退出时全部恢复；首帧到来前显示暗色的 `… connecting` 占位（仅 stdout 为 TTY 时）。视口取自 `TIOCGWINSZ`（测试可用 `--rows`/`--cols` 覆盖），`SIGWINCH` 时本地重读行数、宽度变化时发 `resize`，滚轮本地滚动（±3，夹在 `0 .. max(0, totalRows - rows)`），点击折叠行时向守护进程发 `toggle`，点击跳转命中时自己执行 `select-window`/`select-pane`（险 session 时用 `switch-client`）。`\x03`、SIGINT 与 SIGTERM 退出。
- **Node 查看器。** `sidebar-cli.ts watch --renderer daemon` 用 Node 运行同一查看器（`sidebar-viewer.ts`）。若启动后 2 秒内没有收到 `hello_ok`/帧，它恢复终端并回退到旧的本地 watch 循环（折叠状态仍通过 `sidebar-ui.json` 共享）。`--once` 忽略 `--renderer daemon` 与共享状态文件（总是按全部展开渲染）。
- **共享与每窗口状态。** `collapsed`（哪些子代理区折叠）通过 `<store>/sidebar-ui.json` 在所有窗口间共享。滚动偏移、高亮焦点与视口是每窗口的：查看器把所有 `paneId` 等于 `activePaneByWindow[windowId]` 的 agent 都视为焦点 agent（共享同一活动面板的多个 agent 会同时高亮），在颜色模式下为这些 agent 的行改用 `row.focused`，自行夹紧滚动偏移，并上报自己的宽度（`resize`）。
- **失败处理。** 当与守护进程的连接断开或关闭时，查看器保留最后一帧，并将其最后一个可见行替换为暗色 `… stale` 标记（没有可见行时只显示标记），然后以 500 毫秒翻倍至 5 秒的退避重连；收到 `hello_ok` 后清空已绘行缓存，使下一帧完整重绘。协议不匹配时守护进程回复 `{t:"error", message:"unsupported proto: expected 1"}` 并关闭；查看器把 `error`/`bye` 当作连接断开处理（卡住 + stale 标记 + 重连循环），不另外提示错误。守护进程死掉时 `ensure-all` 在下一个 ≤ 2 秒的监管 tick 重新启动它；`ensure-all` 死掉时，新启动的 `ensure-all` 会再启动它。
- **空存储退出。** 带 `--exit-when-empty N` 时，守护进程模式的查看器在连续 N 秒收到 `storeRecordCount` 为 0 的帧后退出 0（node 查看器在每帧以及每 500 毫秒检查一次）；记录数恢复非零则重置计时。
- **`"local"` 模式。** `sidebar.renderer: "local"` 保留旧的每面板 `watch` 循环：每个面板自己读存储并用 `renderSidebarLines` 渲染。折叠状态仍通过 `sidebar-ui.json` 共享（各面板在文件锁下写入并监听变化）；空存储退出基于面板自己 `list()` 的数量。

## 命令 `/pi-panel:sidebar`

面板命令都位于 `pi-panel:` 命名空间下：扩展的面板表里每个面板条目都会注册 `/pi-panel:<panel>`，因此以后新增的面板也是 `/pi-panel:<panel>`（例如 `/pi-panel:kanban`）。无论命令命名空间如何，扩展目录与配置文件仍沿用 `pi-panel` / `pi-panel.json` 的名字。

`/pi-panel:sidebar [enable|disable|reload|toggle]` 注册时带参数补全（`panelCompletions` 提供 `enable`、`disable`、`reload`、`toggle`）。只读取第一个词，会转小写（大小写不敏感），多余词忽略，每个动作都可重复执行。非 TUI 下警告 `pi-panel:sidebar: unavailable outside the TUI` 且什么都不做（宿主完全没有 UI 时这条提示也不会发出）。

- `enable` —— 运行时把 `sidebar.enabled` 设为 true 并确保侧边栏启动（提示 `pi-panel:sidebar: enabled`；tmux 不可用时警告 `pi-panel:sidebar: enabled (tmux unavailable)`，运行时开关仍会设置）。
- `disable` —— 运行时把 `sidebar.enabled` 设为 false 并执行 `close-all`（向 `ensure-all` 守护进程与渲染器守护进程发 SIGTERM，删除守护进程的锁与 socket，并杀掉该 tmux server 上所有 `@pi_sidebar=1` 面板）；提示 `pi-panel:sidebar: disabled`（tmux 不可用时带后缀 ` (tmux unavailable)`）。不会删除 store 记录。
- `reload` —— 调用 `resetRenderConfigCache()` 并触发 `reload-all`，然后提示 `pi-panel:sidebar: reloaded`（tmux 不可用时带后缀 ` (tmux unavailable)`）。从不改变 `sidebar.enabled`。
- `toggle` —— 若 `hasAnyPane()` 为真（该 tmux server 上存在带 `@pi_sidebar=1` 标记的面板）则等同 `disable` 并提示 `pi-panel:sidebar: off`，否则等同 `enable` 并提示 `pi-panel:sidebar: on`；tmux 不可用时 `hasAnyPane()` 为 false，因此会走 enable 分支。
- 不带参数 —— 以 info 级别发两行：`pi-panel:sidebar: enabled=<bool> panes=<yes|no> width=<w>` 与 `usage: /pi-panel:sidebar [enable|disable|reload|toggle]`；参数无法识别时以 warning 级别发同样的两行。

`enable`/`disable` 只改运行时开关，从不写回配置文件。这些命令都经过 `tmux run-shell -b`，所以面板与守护进程会在下一个守护进程 tick（约 1 秒）才变化，而不是在命令处理器内同步完成。

## 卡片布局

```
Pi agents · 2 · 1 running

╭──────────────────────────────────────╮
│   ~/src/app   main                   │
│   claude-opus  high  priority        │
├──────────────────────────────────────┤
│ Subagents · 2 · 1 running          ▾ │
│ ⠧ worker login · 12.4k tok · 50s     │
│   ✓ explore scan · 3.1k tok · 45s    │
╰──────────────────────────────────────╯
╭──────────────────────────────────────╮
│ statusline pending…                  │
╰──────────────────────────────────────╯
```

- 存储为空时整个渲染就是 `Pi agents · 0`、一个空行、`no active agents`。
- 表头：`Pi agents · <N>`，只要有可见记录的生效状态是 `gen` 就加上 ` · <G> running`，有生效状态是 `waiting` 的再加上 ` · <W> waiting`，随后一个空行。两个后缀在计数为 0 时都不写，所以没有 waiting 会话的窗口表头逐字节与之前一致。两个计数互斥：生成中的记录只算 running。 两个计数都由 `effectiveRecordState(record)`（pi-status `aggregate.ts`）推导 —— 与 pi-web facet 和 `pi-web/tree.ts` 用的是同一个函数 —— 因此同一批记录下，tmux 页头、tmux 卡片顺序与 pi-web 的页头/顺序完全一致；两者的差别只在表现层（这里是终端字形与 pi-status 调色板，pi-web 用浏览器主题自己的形状与色值）。`pi-web/state-parity.test.ts` 把这条契约固定下来。
- lead（bot）分组：若某条记录的结构化卡片模型（`record.card.web`，由本扩展用 `renderWebCard()` 发布）里有被 pi-status 渲染配置标为 `lead` 的条目（通用 lead 槽位 —— pi-bot 就往这里发布 bot 名），则这些记录被单独提到最上面一个分组，分组标题是暗淡的 `Bots` 一行，普通 session 排在它下面。两个分组各自保持原有的排序规则，中间用一行宽度为 `W` 的暗淡分隔线（`─` × `W`，不是点击区）隔开。标记是按通用机制读取的（`lead.ts` —— 不硬编码任何 bot 名、图标或 ext-status key），所以只有终端行、没有 `card.web` 的旧记录永远不会命中；没有任何 lead 记录、或没有普通记录时，既不画标题也不画分隔线（不留空标题、不留多余分隔线）。
- 平铺列表，不按路径分组：没有任何目录或项目标题 —— 每条记录就是列表里的一张卡片，按最近完成回合倒序（`lastDoneAt`，否则 `updatedAt`；没有 `lastDoneAt` 的 `gen` 记录排在最后），平手时按状态优先级 `gen` < `waiting` < `done` < `idle`（按记录的生效状态判定 —— pi-status 的 `effectiveRecordState(record)`，即主状态不是 `gen` 时取 `renderState`），再按 `pid` 升序。同一个 `cwd` 下的 session 不会被归到一起，pi-web 侧栏渲染的就是同样的顺序与同样的 `Bots` 分组（见 `pi-web/README.md`）。
- 卡片边框：每个 agent 是一张宽度为 `W` 的卡片 —— 渲染宽度取 `--cols N`，否则取 tmux `#{pane_width}`，否则 80，最小 12 列（`--cols` 最大 500）。边框行是宽度 `W` 的 `╭─╮`（顶）、`├─┤`（分隔）、`╰─╯`（底）；内容行是 `│ ` + 适配到 `W-4` 可见列的内容 + ` │`。适配是 ANSI 感知的，保留 SGR 序列，溢出时以 `…` 截断并用空格补齐，使边框对齐。
- 卡片内容是 `record.card.lines`（由本扩展发布的卡片行）；颜色模式下保留 ANSI，关闭颜色时去掉。`card` 缺失或为空时卡片只显示一行暗淡的占位文本 `statusline pending…` —— 不会合成任何其他内容。 卡片正文与记录里的 `renderState` 出自同一个值：pi-status 每次状态变化只算一次 `deriveRenderState(state, subagentBusy)`，同时喂给渲染内核（`setRenderState`）与发布的记录，所以画出来的 `piState` 字形/帧与任何界面从记录推导出的生效状态（`effectiveRecordState`）不可能不一致。
- 子代理区（仅当 `record.subagents` 非空）：一行分隔边框、一行可折叠标题内容 `Subagents · <N>`（有 `R` 个子代理处于 `queued`/`running` 时加 ` · <R> running`）并在右侧对齐一个 `▾`（展开）或 `▸`（折叠）标记，然后是各行，最后是卡片底边框。各行先按 `startedAt` 升序再按 `id` 升序排序，行首直接是状态字符（不再有 `- ` 前缀），渲染为 `"  ".repeat(min(depth, 3) - 1) + "<glyph> <type> <description>[ · <tokens> tok] · <duration>"`，所以剩下的缩进只有嵌套缩进；状态字符为 running `●`（会动，见下）、queued `○`、completed `✓`、steered `»`、aborted/stopped `■`、error/failed `✗`，其他为 `·`；description 会压缩空白（为空时退回 `type`）；`running`/`queued` 行显示 `now - startedAt`，已结束行显示 `durationMs`（`45s` / `2m` / `1h30m`）；token 显示为 `950` / `12.3k` / `1.2M`。最多 8 行（`maxSubagents`），被隐藏时再追加一行 `  … +<k> more`。
- `running` 子代理的状态字符是动画的：它取自 pi-status `piState` 模块的 `valueMap` 数组项（随扩展发布的 `piState.valueMap.gen` 即一组盲文字符帧，每帧 100 毫秒），按 `frames[Math.floor(now / 100) % frames.length]` 从渲染器自己的时钟 `now`（即 `options.now`）取帧，存储记录本身保持静止。帧由侧边栏直接读取 pi-status 的配置层（先 `~/.pi/agent/pi-status.json`，再 `pi-status/config.json`；侧边栏不知道 agent 的 cwd，所以不读项目层）；没有配置数组项（或只有一帧）时该行仍使用静态 `●`。只有 `running` 行会动 —— `queued`、`completed`、`steered`、`aborted`、`stopped`、`error`、`failed` 以及未知状态 `·` 都保持不变，颜色也不会变；`Subagents · N · R running` 与 `Pi agents · N · R running` 两个表头同样不做动画。
- 卡片之间直接紧贴排列，不加空行；最后一张卡片之后没有多余空行。
- 视口（viewport）：给出 `rows` 时（`--rows N`，或 `watch` 循环里面板的 `#{pane_height}`；`0`/省略 = 不限），渲染被裁剪为 `scrollOffset .. scrollOffset + rows - 1` 这段行，命中区的行号也换算为视口内的行号；`scrollOffset` 被夹在 `0 .. max(0, totalRows - rows)` 内。`renderSidebarLines` 会返回 `totalRows`、`scrollOffset`、`maxScrollOffset` 和 `animating`（当**可见**行里有由帧时钟驱动的行时为真，即已绘制的 `running` 子代理行且 `piState` 数组至少 2 帧 —— 被折叠的区域、被 `maxSubagents` 隐藏的行、被视口裁掉的行都不算）。滚动偏移为 0 时列表顶部始终可见，内容溢出不再把上面的行挤出屏幕。守护进程模式下，守护进程渲染完整逻辑帧（`renderSidebarLogicalFrame`，不传 `rows`/`scrollOffset`），每个查看器自己裁剪可见区域并维护自己的滚动偏移；`animating` 按全部逻辑行计算，所以只要任一查看器有动画行，守护进程就保持 100 毫秒帧节。
- 高亮卡片：所有 `tmux.paneId` 等于侧边栏面板自身所在 tmux 窗口的**活动面板**的 agent 都会高亮：其卡片每一行都带灰色背景 `\x1b[48;2;54;58;79m`，并在每个内层 `\x1b[0m` 之后重新施加、行尾复位；其边框行使用蓝色而非 comment 灰。这只在颜色模式下发生 —— `color: false` 时渲染返回纯文本、不含任何 SGR 字节（卡片里的 ANSI 也一并去掉），也不会做活动面板查询。没有 `tmux` 位置或位于其他面板的记录永远不会高亮 —— 包括同一窗口里位于其他面板的 agent；共享活动面板的多个 agent 全部高亮；下一次重绘时高亮会跟随面板焦点切换。本地模式下，高亮面板是 `hostPaneId`，在数据刷新（interval tick、存储变化、resize）时用 `tmux display-message -p -t <window> '#{pane_id}'` 重新探测，最快每 `HOST_PANE_PROBE_MS`（500 毫秒）一次，侧边栏所在窗口没有任何 agent 记录或颜色关闭时完全跳过，滚动或折叠的重绘不会重新探测；窗口来自启动时解析一次的 `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'`。守护进程模式下，守护进程渲染一份逻辑帧，每张卡片的行都带 `focused` 变体；每个查看器用 `agents` + `activePaneByWindow[window]`（来自守护进程唯一的 `list-panes -a` 查询）找出所有 `paneId` 等于活动面板的焦点 agent，并在本地将这些 agent 的行替换为 `row.focused`。
- 返回的每一行可见宽度都不超过 `W`，且永不换行。
- 颜色：`watch` 中 stdout 为 TTY 或带 `--color` 时开启，`--once` 除非显式 `--color` 否则关闭；`--no-color` 强制关闭，此时渲染不产生 SGR 字节，卡片里的 ANSI 也会被去掉。`--no-color`/`--color` 以命令行上最后一个为准。这个「无转义字节」的保证只覆盖卡片内容：`watch` 循环与两个守护进程查看器不论颜色如何都会写光标与重绘序列 —— 启动时 `\x1b[?25l`、每帧用 `paintDiff`、退出时 `\x1b[?25h`（鼠标开启时另有 `\x1b[?1000h\x1b[?1006h` / `\x1b[?1000l\x1b[?1006l`）。只有 `--once` 只写出帧文本，且没给 `--color` 时输出完全不含转义字节。

## 点击

- stdout 为 TTY 且未给 `--no-mouse` 时，`watch`（本地模式与 node 守护进程查看器）用 `\x1b[?1000h\x1b[?1006h` 开启鼠标上报，并会无条件隐藏光标（`\x1b[?25l`）、退出时恢复（`\x1b[?25h`），鼠标开启时退出还会关闭上报（`\x1b[?1000l\x1b[?1006l`）；Go 画家也是如此（除非 `--no-mouse` 否则开启鼠标上报）。tmux 需要 `set -g mouse on` 才能把点击送进面板。`--no-mouse` 关闭鼠标处理；`--once` 只打印一帧，永不处理点击。
- 左键（SGR 鼠标 button 0，结尾 `M`）点击任何卡片行 —— 边框、内容行、分隔线、子代理行 —— 或点击项目标题（跳转到该块第一个 agent）都会跳到该 agent 的面板：agent 在侧边栏自己的 tmux session 内时，先执行 `tmux select-window -t <window>`（该 agent 有窗口时），再执行 `tmux select-pane -t <pane>`；agent 在另一个 session 时（`--all-sessions` 下会出现），先用 `display-message` 解析侧边栏所在 session 与目标面板所在 session，再对侧边栏 session 的每个已连接 client 执行 `tmux switch-client -c <client> -t <pane>`（这一条命令同时切换 session、当前窗口和活动面板）。
- 鼠标滚轮上/下（SGR 鼠标 button 64/65，结尾 `M`）每次滚 3 行（`SCROLL_STEP`），偏移夹在 `0 .. maxScrollOffset` 内；守护进程模式下立即用缓存帧重绘、不往返守护进程，本地模式下也不读存储也不调用 tmux。两种模式下滚动偏移都是每窗口独立的。点击命中按可见行匹配（视口行加上查看器自己的滚动偏移，在守护进程模式下就是逻辑行号）。
- 左键点击 `Subagents … ▾/▸` 标题行会在折叠/展开之间切换该 agent 的子代理区；绝不执行 `select-window` 或 `select-pane`。本地模式下 `watch` 循环在文件锁下切换 `sidebar-ui.json`、应用返回的集合并立即从缓存记录重绘（绕过 100 毫秒的绘制节流）；守护进程模式下查看器发 `{t:"toggle", agentId}`，由守护进程写入共享状态、重新渲染并向所有客户端推送新帧。
- `  … +<k> more` 溢出处理行没有命中区，不可点击。
- 命中区属于另一个 tmux server、没有 `paneId`，或记录没有 tmux 位置时，点击被忽略（没有 `tmux` 的记录根本不会产生命中区）。
- 折叠状态在所有窗口间共享，存于 `<store>/sidebar-ui.json`：`{ rev, collapsed: string[] }`，按 agent id（`sessionId`，否则 `String(pid)`）索引。写入用锁文件 `<store>/sidebar-ui.lock` 串行化（`O_EXCL`，约 50 × 4 毫秒重试，超过 2000 毫秒的锁视为陈旧）：写者在锁内重新读取文件、应用切换、只在集合真正变化时递增 `rev`，并用 tmp 文件（权限 0600）+ rename 原子替换；读者通过监听 store 目录里的该文件名得到通知（20 毫秒防抖）。守护进程模式下守护进程是唯一写者；本地模式的 `watch` 进程也在同一把锁下写入，所以一个面板里的切换会被其他面板及下一帧守护进程帧看到。`--once` 从不读这个文件，总是把每个区块渲染为展开。
- 原始模式下 Ctrl-C 会以字节 `\x03` 到达并停止面板。

## 手动 CLI（`sidebar-cli.ts`）

`node sidebar-cli.ts <command>` —— `-h` / `--help` 把用法打印到 stderr 并退出 0；解析错误打印 `sidebar: <error>` 加用法并退出 2。用法文本为：

```
Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions|--session] [--cols N] [--rows N] [--no-mouse]
                       [--color|--no-color] [--renderer daemon|local] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS] [--renderer daemon|local]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS] [--renderer daemon|local]
  sidebar-cli.ts ensure-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session]
                            [--interval-ms MS] [--exit-when-empty SECONDS]
                            [--renderer daemon|local]
  sidebar-cli.ts close-all [--store DIR]
  sidebar-cli.ts reload-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session] [--exit-when-empty SECONDS]
                            [--renderer daemon|local]
  sidebar-cli.ts daemon [--store DIR] [--renderer daemon|local]
  sidebar-cli.ts status [--store DIR]
```

默认值：`--interval-ms 1000`（最小 50）、`--width 34`（限制在 4–500）、`--cols 0`（0 表示从面板解析）、`--rows 0`（0 表示在 `watch` 循环里解析面板的 `#{pane_height}`；`--once` 只有显式给出 `--rows` 才裁剪，从不查询面板高度）、`--exit-when-empty 0`（永不退出）、`--all-sessions`（否则 `--session`）、`--all-windows`（否则 `--current-session`）、鼠标开启、`--renderer local`（CLI 自身的默认值；扩展配置的默认值是 `daemon`）。`--renderer` 只接受 `daemon` 或 `local` —— 其他值都是解析错误 —— 为面板 / `ensure-all` 生成的命令只在值为 `daemon` 时才写出它。`--all-windows|--current-session` 与 `--all-sessions|--session` 是两个独立的组，每组中命令行上最后一个标志生效。`--interval-ms`、`--width`、`--cols`、`--rows` 会被截断为整数并夹到范围内（分别为 ≥ 50、4–500、0–500、0–500）。`--exit-when-empty` 只夹到 0 … `Number.MAX_SAFE_INTEGER`，**不**截断，因此 `parseArgs` 接受小数秒，`watch` 直接按 `秒 * 1000` 使用；而为 `ensure-all` / `reload-all` 构造的守护进程命令在转发前会用 `Math.trunc` 截断它。任何数值参数给了非数值都属于解析错误。

- `watch` 用 `paintDiff(prev, lines)` 原地**按行做差**重绘：只有文本变化的行才写出，每行是 `\x1b[<n>;1H` + 行内容 + `\x1b[0m\x1b[K`；每个绘制块以 `\x1b[H`（回到左上角，绝不发 `\x1b[2J`）开头。它绝不发送 ED 2（`\x1b[2J`）—— tmux 会把 ED 2 当作整屏上滚，于是每个 tick/帧的清屏重绘都会把一整帧推进该面板的回滚历史（17 个侧边栏 × 1M 行 history-limit 会让 tmux server 的内存与重绘开销在数小时内爆掉）—— 帧里也没有换行符，所以不会滚动面板。每帧重画所有行还会让 tmux 把整个面板重新发给客户端、让终端光标在面板间跳来跳去（看起来就是闪烁）；做差之后，10 Hz 的 spinner 只重写一行。没有任何变化的帧对应空块（空闲 tick 不写任何字节）；首次绘制时用一次 `\x1b[J` 清掉帧以下区域。守护进程查看器（node 与 Go）使用同样的绘制方式。
- `watch` —— 面板查看器。带 `--renderer daemon`（且不是 `--once`）时运行 node 守护进程查看器：开始时解析一次渲染宽度和侧边栏所在 tmux 窗口，连接守护进程 socket 并绘制收到的帧（见渲染器守护进程）。`SIGWINCH` 时本地重新解析视口高度与宽度，宽度变化时发送 `resize {width}`。滚动、焦点与裁剪都在本地；不读存储、不渲染、不探测活动面板。若启动后 2 秒内没收到 `hello_ok`/帧，它恢复终端并回退到下面的本地 watch 循环（折叠状态通过 `sidebar-ui.json` 共享）。`--once` 忽略 `--renderer daemon` 与共享状态文件（总是按全部展开渲染）。带 `--renderer local`（直接运行 CLI 时的默认值）时，`watch` 是本地面板渲染器：开始时解析一次渲染宽度（`--cols` 大于 0 时用它，否则用 `$TMUX_PANE` 的 tmux `#{pane_width}`，否则 80，上限 500）、解析一次侧边栏所在 tmux 窗口、解析视口高度（`--rows` 大于 0 时用它，否则用 `$TMUX_PANE` 的 tmux `#{pane_height}`，否则不限）并会在 `SIGWINCH` 时重新解析，以及（带 `--session` 时）所在 tmux session 的面板集合。存储变化、每个 `--interval-ms` tick、`SIGWINCH` 都会重绘，最快每 100 毫秒一次（`MIN_DRAW_GAP_MS`）—— 卡片内容里会动的东西（例如 pi-status 中数组形式的 `valueMap`）靠卡片发布者重写存储记录来驱动重绘。此外，只要上一帧返回了 `animating`，循环就会自己按 100 毫秒一帧的节奏（即 pi-status valueMap 的帧长，仍受 `MIN_DRAW_GAP_MS` 限制）请求重绘，用的是缓存记录：既不提高 1 秒的数据 tick 频率，也不重新读存储或探测 tmux，而 `paintDiff` 只写出状态字符变化的那一行，所以父 agent 空闲而子代理在跑时每帧只有一行输出。当可见行里不再有 running 子代理（例如记录报出子代理已完成、该区域被折叠、或该行滚出视口）时动画会自行停止。数据刷新（tick、存储变化、resize）会重新读取存储，并在颜色模式下重新解析侧边栏所在窗口的活动面板，使高亮卡片跟随面板焦点；滚动与折叠重绘复用缓存记录与缓存的活动面板，不读存储也不调用 tmux。折叠集合在启动时从 `<store>/sidebar-ui.json` 读取，切换在文件锁下写入该文件，循环同时订阅该文件的变化（所以另一个面板里的切换会触发这里重绘）。`--once` 打印一帧（只有显式给 `--rows` 才裁剪）后退出 0，不处理鼠标也不使用共享折叠状态。带 `--exit-when-empty N`（`N > 0`）时，在存储列出零条记录持续 N 秒后退出 0。
- `ensure` / `toggle` —— 需要 `$TMUX` 与 `$TMUX_PANE`；否则把 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 打印到 stderr 并退出 0。两者都用 `display-message #{window_id}` 解析当前窗口并读取其面板；`ensure` 复用已有的 `@pi_sidebar=1` 面板，否则切出一个左侧面板 `-hbf -l <width> -d -P -F '#{pane_id}' -c <cwd> <watch command>` 并标记为 `@pi_sidebar=1`；`toggle` 则杀掉已有的标记面板，没有时创建一个。守护进程模式下 watch 命令带 `--renderer daemon`（它们创建的面板是 node 查看器；只有 `ensure-all` 使用 Go 画家）。
- `ensure-all` —— 按 tmux server 唯一的守护进程（前台运行直到被中断）。带 `--current-session` 且没有 `$TMUX_PANE` 时打印 `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` 并退出 0，且不获取锁。否则取得锁后循环：列出目标窗口（`--all-windows` = `tmux list-windows -a`，`--current-session` = `tmux list-windows -t "$TMUX_PANE"`），跳过已有 `@pi_sidebar=1` 面板的窗口，对剩下的每个窗口用面板命令切出一个左侧面板（守护进程创建的面板总是带 `--color`），然后睡完本 tick 剩余的时间。面板列表为空的窗口会被跳过 —— 读取失败绝不导致重复切分。守护进程模式（`--renderer daemon`）下每个 tick 还监管渲染器守护进程 —— 最多每 2 秒一次，`<store>/sidebar-daemon-<hash>.lock` 里没有存活 pid 时分离启动 `node <abs sidebar-cli.ts> daemon --store <dir> --renderer daemon` —— 并且面板命令优先用编译好的 Go 画家（`sidebar-painter --socket <path> --window <window id> --all-sessions|--session --color --exit-when-empty <n>`）；画家无法编译或缺少 `go` 时回退到 `node <abs sidebar-cli.ts> watch ... --renderer daemon`。当 tmux 无法再列出目标窗口时退出 0，或者带 `--exit-when-empty N`（N > 0）且在存储里连续 N 秒没有活跃记录后退出；计时从第一次看到零条记录开始，一旦看到任何记录就重置。正常退出、SIGINT 与 SIGTERM 都会释放锁。
- `close-all --store DIR` —— 停止本 tmux server 的 `ensure-all` 守护进程（向锁文件中的 pid 发 SIGTERM，每 20 毫秒轮询最多 500 毫秒，再删除锁文件），若本 store 的渲染器守护进程锁 pid 存活则也停止它（SIGTERM，同样有界等待），尽力删除守护进程 socket，然后执行 `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`，对每一行标记为 `@pi_sidebar=1` 的执行 `tmux kill-pane -t <pane_id>`。未标记的面板永不被触碰，但该操作是全 server 范围的：其他 tmux session 中的侧边栏面板也会被杀。`list-panes` 或 `kill-pane` 失败会被跳过；不向 stdout/stderr 写任何内容，退出 0。
- `reload-all` —— 同步执行与 `close-all` 相同的步骤，然后通过 `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n> [--renderer daemon]'` 分离启动一个新的 `ensure-all` 守护进程。守护进程在第一个 tick 重建侧边栏面板（并在第一次监管检查时重新启动渲染器守护进程）。退出 0。
- `daemon --store DIR` —— 在前台运行渲染器守护进程（`ensure-all` 分离启动的就是这条命令）。它从 `$TMUX` 推导 tmux server id（未设置时为 `default`），取得 `<store>/sidebar-daemon-<hash>.lock`（已有存活守护进程时立刻退出 0），监听守护进程 socket，并在 SIGINT/SIGTERM、socket server 出错、或 60 秒没有客户端连接后退出 0。`--renderer` 被接受但忽略。
- `status --store DIR` —— 向 stdout 打印一行后退出 0：`daemon pid=<pid|-> alive=<yes|no> socket=<path> state.rev=<n> collapsed=<count> code=<ok|stale|->`。它基于文件（锁 pid 是否存活、socket 路径、`sidebar-ui.json` 与锁里记录的代码指纹），从不连接守护进程。`code=ok` 表示存活的守护进程跑的就是磁盘上现在的代码；`code=stale` 表示锁里的指纹不符（或缺失，即比指纹机制更早的守护进程），下一个 ensure-all tick 会重启它；`code=-` 表示没有存活的守护进程。

锁与运行时路径：`ensure-all` 锁是 `<store>/sidebar-ensure-all-<hash>.lock`，渲染器守护进程锁是 `<store>/sidebar-daemon-<hash>.lock`，其中 `<hash>` 是 tmux server id（取自 `$TMUX`，`TMUX` 未设置时用字面量 `default`）的 sha256 前 12 个十六进制字符。渲染器守护进程的 socket 是 `$XDG_RUNTIME_DIR/pi-panel/d-<hash>.sock`（`<store>\0<serverId>` 的哈希；`XDG_RUNTIME_DIR` 未设置或路径超过 100 字节时为 `$TMPDIR/pi-panel-<uid>/d-<hash>.sock`），共享折叠状态存于 `<store>/sidebar-ui.json`（锁 `<store>/sidebar-ui.lock`）。

会话范围：`allSessions: true`（`--all-sessions`）列出该 tmux server 上所有活跃 pi agent；`allSessions: false`（`--session`）只列出 `tmux.paneId` 属于 `$TMUX_PANE` 所在 tmux session 面板集合的记录（`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`），没有 `tmux` 位置的记录会被丢弃。本地模式下，如果 tmux 无法回答面板查询，`--session` 退回为不过滤，面板继续运行；守护进程模式下守护进程则把该 session 的面板集合视为空，因此该客户端在 tmux 恢复应答前看到的是空状态行。

## 看板（Kanban）

看板是 pi-panel 的第三个界面：`kanban/` 是存储与查询内核，`kanban-tool.ts` 是面向模型的 `kanban` 工具，`kanban-command.ts` 是给人用的 `/pi-panel:kanban` 命令，`kanban-cli.ts` + `kanban-tui.ts` 是 tmux popup 简版 TUI，`pi-web/` 是浏览器面板。存储位置 `~/.pi/agent/kanban`（可用 `kanban.directory` 或 `PI_KANBAN_DIR` 覆盖）：

```
~/.pi/agent/kanban/
  projects.json                                项目注册表（id、name、paths/repos、columns、labels、board）
  boards/.trash/<id>-<ts>[-N]/                被删项目里还有 item 的 board（名字被占用时加 `-2`、`-3`… 后缀）
  boards/<projectId>/meta.json                 {v, columns, labels, nextNumber}
  boards/<projectId>/items/<number>.json       一条一个文件（tmp + rename 原子写）
  boards/<projectId>/comments/<number>.jsonl   一行一条评论，追加写（轮转后另有一段 <number>.1.jsonl）
  boards/<projectId>/events.jsonl              看板历史，1 MiB 轮转
                                               op：create/update/move/claim/release/comment/link/unlink/parent/archive/delete
  boards/<projectId>/.lock                     O_EXCL 看板锁，50 × 4 ms，2 s 过期
```

**`op: "move"` 是历史事件分类。** labels-only 看板已经没有 move 动作、RPC、子命令，也没有「移到哪个 list」这种参数，但只改 `labels`、`order` 和/或 `closedAt` 的 patch 仍然记在 op `move` 名下（`kanban/model.ts` 的 `EVENT_OPS`，由 `kanban/store.ts` 的 `eventOpFor` 挑选）—— 关闭/重开是 `archive`，其它 patch 是 `update`。永不发明新 op，旧 reader 因此仍能解析每一条事件。

入口：

- `/pi-panel:kanban`（以及顶层别名 `/kanban`）：`open [project]`（tmux popup TUI）、`board [project|--all] [--closed]`（纯文本）、`new --project <id> <title…>`（无 label —— 用 `label add` 给它贴 label）、`claim <id>`、`release <id>`、`label add <id> <label…>` / `label rm <id> <label…>`（贴 / 揭 label —— board 的一个 list 就是一个普通 label，所以给卡贴上一个 label list 或从它上揭下来就是这两条：scoped label `scope::name` 会替换同 scope 的那个，无 scope 的 label 直接追加）、`close <id>`（关闭 = archive：从默认看板隐藏）、`reopen <id>`、`delete <id> [--force]`（未关闭的条目必须加 `--force`）、`comment <id> <text…>`、`lists [project|--all]`（列出每个 board list 的计数 + List Options）、`projects`（列出注册表）、`project [list|new <name> [--id <id>] [--desc <text>] [--repo <url|path>]… [--path <dir>]…|update <id> [--name <n>] [--desc <text>] [--repo …]… [--path …]…|delete <id> [--force]]`、`option <show-open|show-closed> <on|off> [--project <id> | --all]`（写项目的 List Option；带 `--all` 则写全局总览自己的 `projects.json.globalBoard`）、`migrate [project] [--dry-run]`、`sync`。没有 `move` 也没有 `done` 子命令：卡片在 label list 之间的移动就是「添上一个 label、揭下另一个」（`label add` / `label rm`，或 TUI / web 看板上的列移动），关闭就是 `close` / `reopen`。`<id>` 为 `<project>#<number>`，裸数字必须配 `--project`；写入使用人类 actor（`human:$USER`）。flag（`--project`/`-p`、`--all`、`--limit`、`--closed`、`--force`、`--dry-run`）只在子命令后的前置参数段解析（`--closed` / `--force` / `--dry-run` 也可以跟在 id/项目后面，如 `delete <id> --force`、`board <project> --closed`、`migrate <project> --dry-run`）：遇到第一个非 flag 词即停止并当作自由文本，`--` 显式结束 flag 段（`new --project p -- a title --all`），因此标题或评论正文里的 `--all` / `--project x` 会原样保留。显式 `--project` 优先于 `--all`（与工具、RPC、web 面板一致）。
- `kanban` 工具（面向模型）：`board`、`lists`、`list`、`show`、`new`、`update`（`title`/`description`/`order`/`assignees`/`labels`/`weight`/`startDate`/`dueDate`/`archived` 任意一项）、`label`（`add` 和/或 `remove`，label 数组）、`claim`、`release`、`comment`、`link`、`unlink`、`parent`、`archive`（archived: true/false）、`close` / `reopen`（同一个字段，换成对人友好的说法）、`delete`（未关闭的条目要 `force: true`）、`projects`、`project_new`、`project_update`（含 board 的 label list `lists` 与 List Options `showOpenList`/`showClosedList`）、`project_delete`、`events`、`sync`、`migrate`（可带 `dryRun`，或只迁一个 `project`）。**没有 `status` 字段、没有 `status` 参数，也没有状态**：条目只有 `labels`，而 board 的一个 list 就是这些 label 里的一个（`state::doing` 是普通 label，跟 `priority::high`、`yauth` 完全一样）。`label { add, remove }` 贴 / 揭 label（算出的完整 label 列在一次 `labels` patch 里写回：scoped label 会替换同 scope 的那一个）；`update { labels }` 写整份 label 列表；没有 `move` 动作，也没有「移到哪个 list」这种参数。`new`/`update` 通过 `labels` 给 label（不传就是无 label 的新条）；`board`/`list` 用 `label` 过滤（全名或短名）；`lists` 打印每个 list 的计数与 List Options；`board`/`list` 对「同时在 Open 和它带的每个 label list 里」的卡片按 `project#number` 去重。项目一律显式指名（`project`）；`board`/`lists`/`list`/`events`/`sync` 不传时，若恰有一个项目就用它，否则用所有项目的全局总览。写入 actor 依次取 `PI_TELECOM_CALLSIGN` → 会话名 → `agent:<id8>`。
- tmux popup 简版 TUI：`kanban-cli.ts tui --store <dir> [--project <id> | --all]`，由 `kanban-popup.ts` 用 `tmux display-popup -E -B -w 90% -h 90%` 打开。它渲染看板的 **list**（Open、board 的每个 label 一列、Closed），并且只做贴 label / 认领 / 评论 / 关闭 / 重新打开 / 删除（`x`、`X` + `y` 确认）—— 长文编辑回 web 面板。给卡贴上某个 **label 列** 的 label 就是添上那列的 label、揭下来源列的 label（一次 `update { labels, archived }` patch，scoped label 自然就是同 scope 替换，和 GitLab 一样；已关闭的卡加入 label 列时会跟着重开），贴到 Closed/Open 是关闭/重开（`archive`）。这样的写入不传 `order` 时保留卡片原有的 `order`（整块 board 共用一个 order 空间），因此它在目标 list 里的位置就是它的 order。
- web 面板：`pi-web/kanban/` 通过 HTTP/SSE 提供同一份存储的看板；看板是 pi-web 的**主视图**（main view）—— 点 web 侧栏的 `Kanban` 按钮后它直接替掉会话窗口（顶部 Header + 聊天区 + 输入框），`Back to session` / `Esc` / 选中某个会话都会回到会话窗口。面板里的每个抽屉（条目详情、新建条目、新建/设置项目）都是 `role="dialog" aria-modal="true"` 的对话框，打开时把焦点拿进抽屉；因此抽屉打开时 `Esc` 只关抽屉（宿主 Escape 会给 `[aria-modal="true"]` 让路，不会退出整个看板视图）。看板本体是两行工具条（项目选择 + 实时连接点 + `+ New`/`⟳`；搜索 + assignee/label 过滤与可点的过滤 chip + 结果计数）加一个横向滚动的列区（列宽 288/264/240 px，≤ 640 px 时 `min(82vw, 320px)`）和右侧详情抽屉（≥ 1100 px 880 px、821–1099 px 780 px、≤ 820 px 满宽）；所有颜色取宿主主题变量，因此随 pi-web 的 Auto/Dark/Light 设置自动切换（详见 `pi-web/kanban/README.md`）。**两个视图各有自己的 board 配置**：项目视图写它的 `board`（`project_update { patch: { board } }`），**全局总览**写 `projects.json.globalBoard`（`global_board_update { patch }`）—— List Options（`Show Open list` / `Show Closed list`，在工具条的 List Options 菜单和移动端筛选 sheet 里都有）、`Add list…`、`Remove list`、`Move list left` / `Move list right` 与列头拖拽把手在两个视图里都能用，总览的 label 列按 label 跨项目分桶（两个视图都保留空列）。列头还能折叠（`Collapse list` 或列头 chevron）：折叠后的列是一条 168 px 窄条、只留列头，并保留自己的 `[data-kanban-column]` 元素（因此仍是投放 / 重排目标）；折叠状态是浏览器视图偏好（`localStorage`，`pi-kanban:collapsed:<projectId|all>`），不是 board 配置。关闭/删除：已关闭条目默认隐藏，每列用一个 `+N closed` chip 计数；`Show Closed list`（board 配置开关 —— web 面没有 `includeArchived` 过滤）重新显示它们，而一个 label 列都没有的板会在看板上方给一行提示。卡片本身**不再带任何条目操作**：`Claim`/`Release`、`Close`/`Reopen`、`Delete…` 全在详情抽屉头部的 `…` 菜单里（任何宽度都一样）。删除一定先问一次 —— 一个 kit 确认弹窗（`Cancel` 聚焦、`Esc`/遮罩取消、删除确认优先于抽屉，未关闭时给"not closed — delete anyway"提示并写 `force: true`）；抽屉里没有自己的内联确认，抽屉的条目在别处被删会在 `not-found` 时自己关闭。看板上的一个 list 就是一个普通 label，所以 web 直接改 label：把卡拖到某个 label 列（或对选中的卡按 `h`/`l`）写的是一次 `update { labels, order, archived }` patch —— 添上目标列的 label、揭下来源列的 label（scoped label 就是同 scope 替换，已关闭的卡加入 label 列时随之重开）；丢到 `Open`/`Closed` 只是重开/关闭。scoped label 渲染成 GitLab 的**双色胶囊**（soft 色的 scope 段 + solid 色的名字段，屏幕上不再有 `::`）。详情抽屉就是 GitLab issue 页面：头部（`<project>#<number>`、`Edit` 把标题和描述当一个表单编辑、条目 `…` 菜单、`Reload`、`Close`）、正文（标题 → markdown 描述 → **Children** → **Linked Items** → 合并后的 **Activity** 信息流：评论 + 历史，带 `Comments`/`History` 复选框和 `Newest First`/`Oldest First` 选择器，最下面是评论框）、以及 232 px rail 上恰好四组 —— `Assignees`、`Labels`（弹出层：勾选加、取消勾选删，scoped label 会替换同 scope 的那个）、`Parent`、`Weight`；没有 State 组，也没有 State/Label 分隔，也没有 `Related` 组（那是正文的 Linked Items）。`Add list` 接受 payload 候选池里的任意 label（全局总览里是每个项目的 label 池）或新建一个，列的色点是 label 名的哈希（`labelTone`；Open 蓝、Closed 暗）—— 没有任何按名字固定配色的列。项目对话框只编辑 **name、id（仅新建）和 description**：`repos`、`paths`、`columns` 仍留在项目记录与 RPC / 工具 / CLI 接口里（`project_update`），对话框既不显示也不发送它们。移动端（≤ 820 px）：工具条收成单行（项目选择 + 搜索 + `+ New` + 筛选按钮，点开是底部 sheet，里面是同一份 assignee/label 选择、`Clear`、两行 List Options、`New project` / `Project settings` / `Refresh board`），看板上方多了一条列 tab 条（`aria-current`、点击跳列、跟着横滑走），手机上一次一列（`x mandatory` + `scroll-snap-stop: always`），卡片加大并带一个 `⋮` 打开 **Labels sheet** —— 一张扁平清单：board 的 label 列外加卡片带的其他 label，勾选即加上、取消勾选即揭下（同一次 `update { labels }` 写入），下面只有一行 `Open details`，没有 `Close`/`Reopen`/`Delete…` 行（触屏不走指针拖拽，长按 450 ms 打开同一个 sheet）；详情抽屉变成固定全屏 sheet、原有 meta 行变成底部固定操作栏（Edit 模式的 `Save`/`Cancel` 与 `closed` chip，44 px 触点、`100dvh` + 安全区 + `--app-h` 键盘抬升、16 px 评论框），条目操作仍在头部 `…` 菜单里。
- `kanban-cli.ts board [--project ID | --all] [--closed]` 输出纯文本看板（脚本 / 非 TTY；列头用 list 短名 `Open (N):` / `Doing (N):` / … / `Closed (N):`，表头的总数对「同时在 Open 和它带的每个 label list 里」的卡片只算一次；`--closed` 把已关闭条目内联列出）；`kanban-cli.ts lists [--project ID | --all]` 输出各 list 的计数与 List Options；`kanban-cli.ts migrate [--project ID | --all] [--dry-run]` 跑 board list 迁移（v3：把旧 `status` 折成对应的 label 并删掉该字段，报告 `N legacy status fields stripped`）；`kanban-cli.ts rebuild` 跑 `rebuildDerived`（participants、评论计数）。

### label 与 board list

条目**只有 `labels`** —— 没有 `status` 字段、没有派生镜像、没有 `status` 输入，任何入口都不存在「状态」。`state::todo` / `state::doing` / `state::idea` / `state::done` 就是**普通的 GitLab label**（v3 的 seed 私有在 `kanban/migrate.ts` 里，只用于历史迁移：新项目的 label 候选池就是调用方给的那几个，默认 board **没有**任何 label list），和 `yauth`、`priority::high` 是同一种东西：**同一 scope 的 scoped label 互斥**（`withScopedLabel` 替换同 scope 的那一个 —— `state::doing` 替换 `state::todo`，`priority::high` 替换 `priority::low`），所以一个条目在一个 scope 下至多一个 label，而且没有任何东西会强制加一个：`createItem` 不加 label，无 label 的新条目就停在 Open list，直到它拿到 label（`label add`、`update { labels }` 或看板上的移动）。没有哪个 label 会关闭条目，改 label 也永远不会动 `closedAt`。scoped label 规范存成小写：写 `state::Doing` 实际存 `state::doing`（手工写成 `state::Doing` 的条目文件仍然会落进 `state::doing` list、也能命中 label 过滤，因为成员判定忽略大小写）；读路径同样会对 scoped label 去重 —— `normalizeItem` 里的 `dedupeScopedLabels` 保留每个 scope 的**最后一个** label（与写路径完全一致），所以手改文件塞了两个同 scope label 的条目仍然会归一成「一卡一列」。显式写的 `state::planning` label 保留名字 `planning` —— **label 上没有 `planning` → `idea` 别名**（这个映射只存在于 v3 迁移对旧 `status` 的处理里）。

**关闭是另一条轴。** `archived`（Closed list）与 `closedAt`（关闭时间，重开后置回 `null`）只由 close/reopen 写：`archiveItem`、`updateItem({ archived })`（工具里的 `update { archived }`）、工具的 `close`/`reopen`/`archive`、`/kanban close|reopen`、RPC 的 `archive`、TUI 的 `x`。关闭**保留 labels**（已关闭的卡身上还挂着 `state::doing`）。

**board** 渲染的是 *list*，顺序如下：

| list | kind | 成员 | 说明 |
| --- | --- | --- | --- |
| `Open` | `open` | 所有未关闭条目 | 最左；`showOpenList`，默认 **true** |
| `board.lists` 每项一个 | `label` | 带该 label 的条目（大小写不敏感比较：`state::*` label 与 `yauth` 是同一种 list） | **默认 board 一个 label list 都没有**（`lists: []` —— GitLab 的默认行为：新项目只有 Open/Closed，用户用 `Add list` / `project_update { lists }` 自己加）；任何 label 都能做 list |
| `Closed` | `closed` | 所有已关闭条目 | 最右；`showClosedList`，默认 **false** |

**同一张卡会同时出现在多个 list 里**（照 GitLab 的行为）：Open **和**它带 label 的每个 label list 各出现一次。所以凡是计数的地方都按 `project#number` 去重 —— 工具 `board` 表头、`lists`、`list` 动作、TUI/CLI 的纯文本看板。`board.lists` 里可以放任意 scope 的 label，也可以放不带 scope 的（`priority::high` → list id `priority-high`，`yauth` → `yauth`）；label 列从来没有任何特权。

两个总数回答两个问题：`board` 表头（`kanban demo: 2 items (…)`）数的是**本视图渲染出来的卡片** —— 已去重，被本视图隐藏的已关闭条目不算在内（板上条目全关掉时会打印 `0 items`）；而 `lists` 打印 `N items (O open, C closed)` —— 板上的全部条目，含已关闭的。

**移动就是一次 `update` patch。** 没有 move 原语：`updateItem` / `Board.update` 支持 patch `{ labels?, order?, archived? }`（全在 `PATCHABLE_FIELDS` 里，支持 `expectedRev`/`base`）。每个界面在把卡移到某个 label 列时都自己算出**完整的 label 列表**：添上目标 label、揭下来源列的 label（scoped label 会替换自己的 scope，所以同 scope 的拖拽就是一次替换），然后一次 rev 自增、一条事件写完。已关闭的卡加入 label 列时在同一个 patch 里重开（`archived: false`）—— 规则完全通用，不看 label 名字。`open` 是重开（`archived: false`）、`closed` 是关闭（`archived: true`，会打上 `closedAt`），都不动 labels；同列重排只写 `{ order }`。想改已关闭条目的 label 而**保持关闭**，就别带 `archived`：工具 `update { labels: ["state::doing"] }` 只换 label，不碰 `archived`/`closedAt`。order 是整块 board 共用的一个空间：移动不传 `order` 时卡片保留原有 order，所以它在每个出现过的 list 里位置一致。

board 配置存在 `projects.json` 的每个项目里：`board: { lists: [{ id, kind: "label", label }], showOpenList, showClosedList, migratedAt? }`。`createProject` 建出来的项目拿到的是 `defaultBoardConfig()` —— `lists: []`、显示 Open、隐藏 Closed —— 而 label 候选池就是调用方传入的那几个：**内核里一个 label 名都不 seed**（`SEED_BOARD_LABELS` 已从 kernel 移除，那四个名字只留在 `kanban/migrate.ts` 里给历史迁移用；项目声明了旧 `columns` 时，`boardConfigFromColumns` 仍按列名推导普通 label list）。旧的 `columns` 数组**保留但已废弃** —— 仍然照写、新代码不再读它，这样旧的 `web.js`、旧 TUI 进程或外部脚本都还能用；两者冲突时以 `board` 为准。`updateProject(id, { board })` 做部分合并，所以 `{ showClosedList: true }` 不会重置 lists，`{ lists: ["state::doing", "state::todo", …] }` 按 board 顺序替换 label list —— 工具的 `project_update { lists }` 做的就是这件事（增删、重排 label list；Open/Closed 是隐式的、始终保留），RPC 的 `patch.board { lists }` 同样如此，web 看板也有对应的 UI：`Add list`（棋盘末尾的按钮 + List Options 菜单项）、列头 `…` 菜单里的 `Remove list`，以及拖列头把手或 `Move list left` / `Move list right` 重排（细节见 `pi-web/kanban/README.md` → **board lists are editable (GitLab `Add list` / reorder / `Remove list`)**）。`lists: []` 是合法的 board 配置 —— 0 个 label list，只剩 Open/Closed —— 所以删掉**最后一个** list 会真的留在盘上，而不是被读回默认 board（`normalizeBoardConfig` 只在 `lists` 缺失、或非空数组里一个可用条目都没有时才保留 fallback）；工具、RPC 和 web 三处都接受它，web 也只在 RPC 答复成功后才弹成功 toast。这两个布尔值就是 board 的 **List Options**：`List Options: showOpenList=… showClosedList=…`（工具 `lists`、`kanban-cli.ts lists`）、`project_update { showOpenList/showClosedList }`（带 `scope: "all"` 则是全局 board）、`/kanban option <show-open|show-closed> <on|off> [--project <id> | --all]`，以及 web 看板的 List Options 菜单（见 `pi-web/kanban/README.md`）。`boardView({ showOpenList?, showClosedList? })` 可以对单次渲染覆盖它们 —— TUI 的 `C` 就是这么做的。**全局总览**（`scope: "all"` / TUI 的全局视图）有**自己**的 board 配置：`projects.json.globalBoard` —— `{ lists: [{ id, kind: "label", label }], showOpenList, showClosedList, migratedAt? }`，形状与项目的 `board` 完全一样 —— 由 `updateGlobalBoard(root, patch)` 写入（入口：RPC 的 `global_board_update { patch }`，也就是 web 看板的 List Options 菜单与 `Add list` / `Remove list` / 重排发的那份；工具的 `project_update { scope: "all", lists?, showOpenList?, showClosedList? }`；`/kanban option <show-open|show-closed> <on|off> --all`），并且每一次项目写入（`createProject` / `updateProject` / `deleteProject`）都会保留它。缺失时按默认读（`lists: []`、显示 Open、隐藏 Closed），所以全新的全局总览只渲染 Open 列 —— **不是**各项目 label list 的并集。全局的 label 列就是一个普通 label，纯粹按 label 跨项目匹配（项目本身不必声明它），所以一个 `state::doing` 列会装上每个项目的 `state::doing` 条目；Open/Closed、保留空列、`hiddenUnlabeled` 与每列 `+N closed` 计数都与项目视图一致，`boardView.closedCount` 独立于 label 列报告匹配 filter 的所有项目的 archived 条目数（零 label list 的板没有这个 chip，web 看板会用一行提示指出被隐藏的已关闭条目，并提供打开 Closed list / 添加 label list 的入口）。`boardView({ showOpenList?, showClosedList? })` 可以对单次渲染覆盖配置 —— TUI 的 `C` 就是这么做的（仅本次会话的覆盖，不写盘）。

### 迁移（旧 `status` → label + board 配置）

`kanban/migrate.ts`（`BOARD_MIGRATION_VERSION = 3`）把旧 store 幂等地升到上面的形状：

**版本门控**：这是历史迁移，所以只对**v3 之前**的 board 做 seed 和 `state::*` 回填 —— 注册表里还没有 `board` 配置的项目、`meta.v < 3` 的 board、或者注册表已经迁过（`board.migratedAt`）但 `meta.json` 还没落盘的 board（被打断的运行）。已经 v3 的 board（`meta.v >= 3`，也就是 store 写出的每个 `meta.json` 都带的版本，真实库就是这个状态）**绝不动它的 label**：纯 label 卡保持原样（`["yauth"]` 还是 `["yauth"]`，不会长出 `state::todo`），无 label 卡保持无 label，项目候选池也不会被塞回 seed。对它唯一还会发生的事就是：清掉残留的 `status` 字段（旧会话回写）以及幂等的 order 重排。

**item 形状门控**：只看 vintage 不够 —— `073bc5a`/`e93ab84` 窗口里新建的板（已经是纯 label，但旧的 `store.writeMeta` 还没打 v3 版本号）落在 `meta.v = 1`，而它的条目已经**完全没有 `status` 字段**。这种中途窗口板 vintage 上是 legacy，但根本没有东西可迁，所以 seed 和回填还要再看 item 形状：候选池（`project.labels` + `meta.labels`）只在项目还没有 `board` 配置（`boardAdded`），或 legacy board 的原始 item 文件里还有 `status` 字段时（`boardAdded || (legacy && items.some(hasStatusField))`）才 seed；单个条目只在它的 RAW JSON 确有 `status` 键时才回填（`legacy && 无 state label && hasStatusField`）—— 没 `status` 的无 label 卡绝不会被 mint 一个 state label。`board.migratedAt` 与 `meta.v` bump 到 3 只由这次真实迁移触发：中途窗口板（`meta.v = 1`、纯 label 条目、无 `status`）一个字节都不写（items / meta / 注册表逐字节、mtime 都不变，不建备份、不追事件），而 v3 板的 `status` 回写只被 strip（不回填、不 seed、不盖 `migratedAt`、不 bump `meta.v`）。pre-v3 历史条目只要还真带 `status` 字段（含 `status: ""` → `state::todo`）就照旧回填。

1. **注册表**（持 `projects.lock`）：只对 item 形状判定为可迁的 pre-v3 项目（`boardAdded`，或 legacy board 里还有带 status 的条目）把 4 个 `state::*` label seed 进 `project.labels`，项目还没有 `board` 时由 `columns` 推导（声明的列名原样就是 list 的 label —— `doing`、`todo`、`planning`、`idea`、`done`：普通 label，既不加 `state::` scope 也不把 `planning` 折成 `idea`），打上 `board.migratedAt`，`columns` 原样保留。没有变化就不写盘；
2. **每个 board**（持看板锁）：在 **pre-v3** board 上，原始 JSON 仍带 `status` 字段且没有 `state::*` label 的条目从该旧 `status` 补一个（`doing` → `state::doing`、`planning` → `state::idea`、空/空白（`""`／空白／非字符串）→ `state::todo`、其它非空值 → `state::<value>`（既有行为））；已经有 `state::*` 的条目以 label 为准；没有 `status` 键的条目不 mint；旧 `status` 字段在**任何** board 上都会从文件里删除，v3 也一样（`statusesStripped` 数删掉的字段数，`itemsChanged` 数改写的文件数）；`rev + 1`、`updatedAt`/`updatedBy` 不动，每个被改的条目追加一条 patch 只带 `{ labels }`（只掉了 `status` 时为空）的 `update` 事件，`meta.v = max(3, meta.v)` 和 `meta.migratedAt` 只在真实迁移（seed/回填）时写，评论和其它所有字段逐字节不变（解析失败的条目文件计入 `skipped`、原样留着）；
3. **一次备份**，在第一次写之前落到 `<root>/backups/pre-migrate-<ts>/`（`projects.json` + 整个 `boards/` 树）；回滚就是把这个目录拷回根目录。`backup: false` 跳过备份，`dryRun` 完全不写盘；
4. **幂等**：第二次跑报 `0 items changed`、`0 legacy status fields stripped`、不建备份、不写任何文件。已经迁过的条目（有状态 label、没有 `status` 字段）永远不会被重写。

触发点（全部幂等）：工具的 `migrate` 动作（`{ dryRun }`，或带 `{ project }` 只迁一个 board，每个 board 报 `N legacy status fields stripped`）、`/kanban migrate [project] [--dry-run]`、`kanban-cli.ts migrate [--project ID | --all] [--dry-run]`，以及 `initStore(dir)` —— 它 best-effort 调 `migrateAllBoards(root, { backup: false })`（锁被占用或 `projects.json` 读不出来都不影响 init），让 CLI / 测试入口落到已迁移的 store 上。从未迁移过且条目还带 `status` 的 board（比如 `meta.v: 1`）走这套变换（只是 `meta.v: 1`、条目已经纯 label 的中途窗口板一个字节都不写）；store 写出的每个 `meta.json` 都打上 `meta.v = 3`（`BOARD_SCHEMA_VERSION`），所以当前代码建出来的 board 永远不会被当成 pre-v3 —— 全新纯 label store 上跑 `initStore` 一个字节都不写。**读路径永不迁移**：`boardView`/`boardStats`/`itemView` 保持无锁只读、不写盘；没有任何 label 的条目只会出现在 Open list（已不再有旧的 `status` 兜底）。

v3 上线前真实 store 的只读快照：5 个项目、**73 条** —— 73 条都还带着 `status`（done 52 / todo 14 / doing 7），其中 72 条有对应的 `state::*` label，1 条旧条目（`pi-extensions#29`）没有任何 `state::*` label，**12 条 archived（已关闭）**；`boards/pi-extensions/meta.json` 还是 `v: 1`，其余四个是 `v: 2`。跑一次 v3 后：每条都有了自己的状态 label、没有条目文件再带 `status`、`archived`/`closedAt` 不变、每个 `meta.v` ≥ 3，再跑一次报 `0 items changed / 0 status fields stripped`。

### popup 简版 TUI

布局分档：`W ≥ 100` 卡片 2 行（标题 + `● 2 ◐ me`）、`80 ≤ W < 100` 单行卡、`W < 80` 单行卡且只显示 `focus ± 1` 三列；`z` 把 focus 列放大到全宽。列等宽 —— `colW = floor((W - 4) / 5)`，尾列吃余数 —— 每列独立滚动，溢出时末尾显示 `⋮ +N`。标题条依次是 项目 · 视图（project/global）· `N closed` / `showing closed list` chip · `/filter` chip · 提示消息 · 状态；focus 列头反显**且**带 `▶` 标记，选中卡带 `▸`，不单靠颜色区分。只用单宽 glyph（✓ ● ◐ ○ ▶ ▸ · ✎ ⧉ ⋮ …）。彩色模式下，列间那一格空格换成暗色 `│` 竖线，非 focus 列头是粗体列名 + 弱化计数（Closed list —— 唯一的 `done` 列，带 `✓` glyph —— 整体压暗），未选中卡的第二行 meta 压暗 —— 只改样式：可见文本与每格宽度与无色帧逐字节一致。

| 键 | 动作 |
| --- | --- |
| `q` / `Ctrl-C` | 退出（`Esc` 永不退出：只取消输入、关闭覆盖层或清过滤） |
| `h` `l` `←` `→`、`1..9` | 换列 / 直跳某列（board 依次是 Open、项目自己的 label list、按 `C` 后的 Closed；新建项目还没有 label list，所以就是 Open 加第 2 个 Closed） |
| `j` `k` `↓` `↑`、`g` `G`、`PgUp` `PgDn` | 选卡、列首/列尾、翻页 |
| `⏎` | 详情覆盖层（只读：assignees、labels、weight、rev、dates、parent/children、links、description 前几行、评论、最近 events、`✎ edit in web`） |
| `m` 后按 `1..9` / `h l`、`⏎`、`Esc` | 贴 label 模式：选目标 list、确认、取消。贴到 label 列时卡片的 label 列表变成「添上该列 label、揭下来源列 label」；贴到 Closed/Open 就是关闭/重开 |
| `H` / `L` | 给卡贴上左/右相邻那个 list 的 label（添上目标列的 label、揭下来源列的 label；Closed/Open 是关闭/重开） |
| `a` / `u` | 认领（`assignees += actor`）/ 取消认领 |
| `c` | 单行评论（`⏎` 提交、`Esc` 取消、退格编辑） |
| `x` | 关闭选中的卡（`archived: true`）；已经是关闭状态时则重新打开（`archived: false`） |
| `X` 再 `y` | 真删除该卡；`Esc`/`n`/其它键取消。未关闭的卡会在确认提示里标出 `(not closed — delete anyway)`，写入带 `force: true` + `expectedRev`（按两次键即明确确认） |
| `C` | 显示 Closed list（**本次会话本地开关**）：带 `showClosedList: true` 重读看板。它绝不写 board 配置（既不写项目的 `Show Closed list` List Option，也不写全局总览的 `projects.json.globalBoard`）；Closed list 排在最后 —— 六个 list 一次最多显示五个，所以按 `6` 跳到它 |
| `p` | 切项目覆盖层（含全局视图） |
| `/` | 跨列实时过滤（`Esc` 或空 `⏎` 清除） |
| `r` / `z` / `?` | 重载 / 放大 focus 列 / 帮助覆盖层（键位表在 80×24 下完整可见） |

写操作走 store 并带 `expectedRev`：冲突时给一行提示并重载该 item，不崩。`watchBoard`（30 ms 去抖，重载节流 100 ms）让看板在别的 agent 或 web 面板编辑时保持实时；重绘按行 diff（`paintTuiFrame`，绝不使用 `\x1b[2J`）。TUI 不占用 `Ctrl-b` / `Ctrl-s` / `Ctrl-z` / `Home` / `End` / `Ctrl-Shift-方向键`（tmux 绑定），单独的 `Esc` 会在 30 ms 后冲刷，因此 `escape-time` 非 0 也能用。它需要 TTY：非 TTY 会打印提示并以 2 退出（请用 `kanban-cli.ts board`）。

### 关闭（close = archived）与真删除（delete）

**关闭就是 `archived` + `closedAt`。** `close`/`reopen`、工具的 `archive { archived: true|false }` 与 `update { archived }`、RPC 的 `archive`、TUI 的 `x`、`/kanban close|reopen` 都是给 item 写同一个 `archived` 字段并打上 `closedAt`（关闭时间；重开时清回 `null`）—— 关闭不是第二个隐藏标志，而且与 labels 无关：关闭保留 labels，也没有任何 label 会关闭条目。关闭后条目仍在磁盘上，评论、事件和 labels 都保留，只是退出 Open list 和所有 label list，住进 **Closed** list —— 只有当前视图的 board 配置打开了 `showClosedList`（项目的 `board.showClosedList`，或全局总览的 `projects.json.globalBoard`）时看板才渲染它（TUI 的 `C` 是本次会话本地打开，`--closed` / `includeArchived: true` 则按老方式把已关闭条目内联进 label list）。用 `reopen` / `update { archived: false }` / `includeArchived: true` 随时找回。label/open 列视图另外带 `closed: N` —— 该列因关闭被隐藏、且满足其余过滤条件的条目数（为 0 时省略字段，Closed list 已显示时也没有）；工具里显示成 `… N closed (pass includeArchived: true, or show the Closed list)`，TUI/CLI 里是列头/列尾的计数。

**删除是真删，并且有守卫。** `deleteItem(root, project, number, { force?, expectedRev?, base?, actor? })`（工具 `delete`、`/kanban delete`、TUI `X`+`y`）会删掉 `items/<n>.json` 和两段评论文件（`comments/<n>.jsonl` 及轮转后的 `comments/<n>.1.jsonl`）。整个过程在板锁内按以下顺序完成：

1. 并发守卫 —— 用 `[...PATCHABLE_FIELDS, "parent", "comments", "links"]` 校验 `expectedRev`/`base`，持有旧数据的客户端拿到的是 `conflict`（带当前 item），绝不会删掉它没读过的内容；
2. 关闭守卫 —— `archived` 不是 `true` 的条目在未传 `force: true` 时以 store 码 `not-archived` 拒绝（`item <key> is not closed — close it first, or pass force to delete it anyway`）。工具把它映射成 `invalid_request`（带消息与当前 item），`/kanban delete` 映射成提示「先 close 或加 `--force`」的 warning，TUI 显示一行提示；被拒绝时**不写任何文件**；
3. 引用清理 —— 同板其它 item 中指向被删条目的 `parent` 会被清掉、指向它的 link 会被过滤，各自 `rev + 1`、更新 `updatedAt/updatedBy`、把删除者记进 participants，并各发一条 `parent`/`unlink` 事件（返回 `cleaned: [{ number, parent?, links? }]`）。不 bump rev 的话，拿着旧 rev 的客户端还能把 link 重新链到已删编号，看板上也会留下幽灵 `#N (untitled)` 父项和 `(missing item)` link；
4. 删文件 —— 条目文件 + 两段评论文件（被删掉的评论条数通过 `comments` 返回）；
5. 编号保护 —— **始终**写回 `meta.json`，值取 `nextNumber = max(nextNumber, number + 1)`（与 `create` 的 `metaFirst` 一致）。无条件写回是关键：`meta.json` 缺失或读不出来时，上下文会回退到 `maxItemNumber + 1`，删掉当前最大号之后那个值正好落回被删编号，下次 `create` 就会把它重新发出去；
6. 历史 —— 向 `events.jsonl` 追加一条 `delete` 事件（`patch: { title: [旧值, null] }`，`rev` 为条目消失时的 rev）。该条目更早的事件仍然保留，所以条目没了之后 `events`/`itemView`/审计记录依然完整。

删一个不存在的条目（或重复删除）是 `not-found`，不会幂等地返回 ok。`items/<n>.json` 存在但解析不出来时返回 `not-found` 并在消息里点名该文件 —— 读不出来的数据**绝不** `rmSync`，留给人工处理。板锁被占用是 `lock`，什么都不删。步骤之间崩溃只会留下两种残留：「引用已清、条目还在」（可重试）或「条目已删、引用短暂悬空」（各渲染端本来就容忍 link/parent 目标缺失），两种都可读、都可恢复。

本阶段的已知限制：（1）全局总览有自己的 board 配置（`projects.json.globalBoard`，`global_board_update`），和项目视图一样保留空列，所以 `closed: N` 在两个视图里都按 label 列上报；唯一一列都没有的形状是 `lists: []` 且 `showOpenList: false` —— 此时看板正文会退回「No items yet」，而上方的 closed 提示仍然会点名被隐藏的已关闭条目（`closedCountOf` 只累加渲染出来的列）并提供 `Show Closed list`；（2）store 层的 `linkItems` 仍允许链到已不存在的编号（只有工具的 `link` 动作会校验目标存在），所以删除之后、手里已有该编号的调用者仍可能写出悬空 link —— 被清理条目上的 `rev` bump 会让持有旧 rev 的客户端先撞 `conflict`，各渲染端本就容忍 link 目标缺失；（3）一张卡可以同时出现在多个 list 里 —— 它带的每个 board label 各一个（再加 Open）—— TUI 的贴 label 模式/`H`/`L` 为「源列 → 目标列」这一步写的是整份 label 列表（添上目标列的 label、揭下来源列的 label）；工具的 `label { add, remove }` / `update { labels }` 与 web 看板的列移动写的是同一个 patch，`order` 是整块 board 共用的条目级单值，所以它的排序位置处处相同（移动不传 `order` 时保留原 order）；（4）label 就是普通的 GitLab label，没有任何特权名：任何 label 都能做 board 列（`state::doing` 与 `yauth` 是同一种列），`state::done` 是真正的 label、从来不是关闭，`planning` → `idea` 只存在于 v3 迁移对旧 `status` 的处理里；（5）没有批量编辑（多选 + 批量贴 label/关闭）；web 看板的 list 编辑（棋盘末尾与 List Options 里的 `Add list`、列头 `…` 菜单里的 `Remove list` + `Move list left/right`、拖列头把手重排）粒度与 GitLab 一致：每次写的是整个 `board.lists` 数组，所以两个浏览器同时改是后写覆盖（工具的 `project_update { lists }`、RPC 的 `patch.board.lists` 与 `projects.json` 的 `board.lists` 就是同一次写）；label 也没有自定义颜色 —— scoped chip 的颜色是哈希出来的 `labelTone`；（6）一条历史遗留：GitLab 式 labels-only 看板（v3）之前由旧 `status` → `closed` 镜像关闭过的条目，可能仍然带着 `closedAt` 时间戳却是**未归档**的 —— 所以单看 `closedAt` 不等于「已关闭」：Close/Closed 语义的唯一权威是 `archived`（`itemInList`、Closed list、`showClosedList`），遗留的 `closedAt` 在任何渲染路径上都没有影响，v4 清理迁移会删掉它；本阶段不改写这些条目数据。

项目是**用户自己维护的逻辑项目**：一个项目可以跨多个仓库（例如 `yvault-factory`、`yvault-factory-apps`、`yvault-cd` 同属 `yvault` 这一个项目），并且不再有任何自动登记 —— 已去掉 cwd → 项目（realpath 最长前缀 / git 仓库 / remote 归一化）与 `ensureProject` 自动注册。`~/.pi/agent/kanban/projects.json` 里每个项目声明 `name`、可选 `description`、`columns`（`{id, name, canonical, done}` —— 默认五列 doing/todo/planning/idea/done，`canonical` 把项目私有列归到全局列，例如 `shipping → done`）、`labels` 候选池，以及 `repos`/`paths`。`repos`/`paths` 仅作信息（展示给用户、给 agent 当上下文参考），**不参与 item 归属**：`item.project` 永远显式传入，`create`/`new` 不传项目直接报 `invalid_request: project is required`。

项目 CRUD 全部显式：`project_new`/`project_update`/`project_delete` 工具动作、`/pi-panel:kanban project …` 子命令、web 面板的项目选择器（`All projects` + 各项目、`New project`、`⚙` 项目设置）。`kanban.deleteProject(id, { force })`：项目里还有 item 时拒绝（`conflict` 并带上 item 数）；带 `force: true` 时把整个 board 移到 `boards/.trash/<id>-<时间戳>`（不悄悄丢数据）；没有 item 的空 board 直接删除。这个移走动作**绝不降级成递归删除**：item 计数与判定都在看板锁（`boards/<id>/.lock`）内完成（并发写条目既不会在计数之后溜进来被当成「空板」删掉，也不会被误判）；目标 trash 名已被占用时换 `-2`、`-3`… 后缀（`boards/.trash/<id>-<ts>-2`）；确实移不走时（看板锁被占用 → `lock`；rename 失败，如权限或 `.trash` 不是目录 → `io`）返回结构化错误并说明看板仍在原地，看板、item 和注册表条目都不动。注册表条目只在目录已经删掉/移走之后才移除，所以删除失败也不会丢项目。注册表的 `columns` 就是 board 的列（meta.json 只缓存 labels/nextNumber），所以在项目设置里改列会立刻作用到已有的 board。项目的 `name`/`description` 会被折成一行（连续空白折成一个空格），`paths`/`repos` 里带换行/CR/Tab 的条目会被丢掉，因为 `projects` 是一行一个项目；显式 id 在各入口行为一致 —— 工具、CLI、RPC、web 对话框都会把它 slug 化（`My Project` → `my-project`），对话框会显示将要保存的 slug。web 对话框只编辑 **name、id（仅新建项目）和 description**：`repos`、`paths`、`columns` 仍留在项目记录与 RPC / 工具 / CLI 接口里（`PROJECT_PATCH_FIELDS`），对话框既不显示也不发送它们（`ProjectFormValues` 就是 `{ id, name, description }`），而 `project_update` 只写 patch 里带的字段，所以已存的 `repos`/`paths`/`columns` 在 UI 保存后仍然保留（旧的 `columns` 列表仍会被 `projectColumns` / `boardConfigFor` 读取）。要改它们用工具、CLI 或直接编辑 `boards/projects.json`。

`boards/<projectId>/` 目录若没有对应的注册表条目（手工改坏/丢失注册表的遗留），不会出现在任何列表里 —— 注册表是项目的唯一来源 —— 但数据仍留在磁盘上；用同一个 id 重新登记（`/pi-panel:kanban project new <name> --id <id>`、`project_new { name, id }`、`project_create { name, id }`）就会把那个 board 连 item 一起接回来。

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
    "exitWhenEmptySeconds": 600,
    "renderer": "daemon"
  },
  "kanban": {
    "enabled": true,
    "directory": ""
  }
}
```

- `enabled` —— 本扩展的总开关：为 false 时 agent 侧完全不激活（不发布卡片，`session_start` 也不启动 `ensure-all`）。
- `store.directory` —— 必须与 pi-status 的 `store.directory` 一致，卡片补丁与侧边栏的记录监听才能看到同一批 `<pid>.json`。留空（或非字符串）使用默认值（`$XDG_RUNTIME_DIR/pi-status`，否则 `/tmp/pi-status-<uid>`）。
- `sidebar.enabled` —— `session_start` 时自动启动 `ensure-all` 守护进程。
- `sidebar.width` —— 侧边栏面板宽度（列），整数并夹在 4–500（发布的卡片按 `width - 4` 渲染，最小 8）。
- `sidebar.allSessions` —— 布尔值，决定守护进程的显示范围是 `--all-sessions`（true）还是 `--session`（false）。
- `sidebar.exitWhenEmptySeconds` —— 整数并夹到 ≥ 0；面板/守护进程在没有活跃记录这么多秒后退出，`0` 表示永不退出（默认 600）。
- `kanban.enabled` —— 看板界面（工具、命令、popup）的总开关；为 false 时每个 kanban 命令都回答 `kanban: disabled`。
- `kanban.directory` —— 看板存储根的绝对路径；留空用 `resolveKanbanDir()`（`~/.pi/agent/kanban`，`PI_KANBAN_DIR` 可覆盖）。
- `sidebar.renderer` —— `"daemon"`（默认）通过按 store 唯一的渲染器守护进程 + 轻量画家面板渲染；`"local"` 保留旧的每面板 `watch` 渲染器。只有精确的字符串 `"local"` 才会退出守护进程模式；缺失或其他任何值都用 `"daemon"`。两种模式下折叠状态都通过 `<store>/sidebar-ui.json` 共享；滚动位置与高亮行仍是每窗口独立的。

布尔字段（`enabled`、`sidebar.enabled`、`sidebar.allSessions`）只接受真正的 `true`/`false`，其他值退回默认值。非数值的 `width` / `exitWhenEmptySeconds` 也退回默认值。`sidebar.renderer` 除非恰好是 `"local"`，否则都退回 `"daemon"`。带注释的模板见 `config.example.json`。

## 测试

在本目录执行 `node --test *.test.ts` 即可跑顶层测试套件（599 个测试，含 CLI、守护进程与 node 查看器的子进程集成测试；直接 `node --test` 会连 kanban 套件一起跑，共 959 个 —— 954 pass、5 skip、0 fail）。`sidebar-state.test.ts` 覆盖共享状态文件，`sidebar-daemon.test.ts` 覆盖守护进程协议/帧/锁/空闲退出，`sidebar-viewer.test.ts` 覆盖 node 查看器（滚动、焦点、stale/重连、回退），`sidebar-cli-daemon.test.ts` 覆盖 CLI 集成（画家的 `go build`、守护进程监管、`status`、`close-all`、本地模式共享折叠状态、node 查看器回退），`kanban-tui.test.ts` 覆盖 popup TUI 的纯逻辑（60/80/100/120 × 24/40 的布局分档、列溢出、按键解码、reducer 状态机及其 effects、close/delete 确认与 `C` 本地 Closed list、`columnLabelPlan`（label 列的 `labels` 与 Closed/Open 的 close/reopen）、详情/帮助/项目覆盖层、帧 diff），`kanban-cli.test.ts` 覆盖其外层 CLI（argv 解析含 popup 启动器的 argv、actor/视图解析、effect → store 写入与真实冲突（含 `update { labels, archived, order }`）、`board --closed`/`lists`/`migrate`/`rebuild`/非 TTY 退出码、用假 TTY 流驱动的交互循环含 `x`/`C`/`X`+`y`/`X`+`Esc`）。看板存储/查询/工具测试在 `kanban/*.test.ts`（`node --test kanban/*.test.ts`）。

## 说明

- 这里的一切都由 TUI 驱动：非 TUI 会话（`hasUI=false` 或 `mode !== "tui"`）不发布任何内容、不触碰存储，也不执行任何 tmux 命令。
- 卡片内容跟随 `~/.pi/agent/pi-status.json` 里 pi-status 的 `render` 配置。
- 改完配置或代码后执行 `/pi-panel:sidebar reload`（重置渲染配置缓存并重启面板与渲染器守护进程）或 `/reload`。
- `sidebar-cli.ts status --store <dir>` 用一行输出渲染器守护进程的锁 pid、存活状态、socket 路径、共享折叠状态的版本与代码状态（`code=ok|stale|-`）。
- tmux 用户：点击需要 `set -g mouse on`，焦点状态需要 `set -g focus-events on`。
