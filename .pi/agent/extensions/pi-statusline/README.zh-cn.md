# pi-statusline

pi 的配置驱动状态栏 / footer。

将会话信息（标题、cwd、git 分支、模型、思考等级、service tier、token/费用、上下文条、任务总耗时、TTFT、TPS、焦点，以及其他扩展的 `ext-status` 值）渲染为多行 footer。

## 使用

- `/statusline` — 开关 footer。
- `/statusline reload` — 修改配置后重载。
- `/statusline focus` — 查看焦点状态与 pi-focus 事件状态。
- `/statusline-reset` — 清空 TTFT/TPS/prefill/decode/任务总耗时历史。

## 配置

优先级（后者覆盖前者）：
1. `~/.pi/agent/pi-statusline.json`
2. 本扩展目录下的 `config.json`
3. `<cwd>/.pi/pi-statusline.json`（仅受信任项目）
4. `~/.pi/agent/pi-statusline-sidebar.json`（仅侧边栏卡片）
5. `<cwd>/.pi/pi-statusline-sidebar.json`（仅受信任项目、仅侧边栏卡片）

配置会与内置默认值深度合并。通过 `lines` 和 `modules` 定义布局；模块数据源包括 `session.cwd`、`model`、`thinking`、`usage.*`、`ctx.*`、`task.elapsed`、`task.elapsedTotal`、`ttft`、`tps`、`prefill`、`decode`、`focus`、`ext-status`、`literal` 等。完整模板见 `config.example.json`。

在耗时模块上加 `"breakdown": true` 会追加会话累计的 prefill/decode，形如 `100s(25s/33s)`：prefill 为“请求开始 → 首个 token”（prompt 处理），decode 为“首个 token → 消息结束”（生成）。两者都不包含工具执行时间，因此相加等于响应耗时，而不是 `task.elapsedTotal`。`breakdownColor`（默认 `comment`）控制括号颜色。

所有间距与分组都在 `lines` 中配置，没有全局 separator 配置。每行支持 `sep`（同组模块间的分隔符）、`sepLeft` / `sepRight`（左右侧单独覆盖）以及 `groupSep`（组间分隔符，默认 `" │ "`）。

每个模块可携带 `priority` 数字（默认 50）：当行溢出时，priority < 90 的模块按优先级从低到高依次丢弃；`truncate: "end"` 的模块会被省略号截断而不是丢弃。

tmux 用户：如需焦点模块更新，请设置 `set -g focus-events on`。

第 4、5 层是仅侧边栏覆盖文件：只对 `variant: "sidebar"` 的渲染（pi-status 侧边栏卡片）生效，深度合并到 statusline 配置之上，并在每次侧边栏渲染时重新读取。两个侧边栏文件都不存在时，卡片与本扩展的终端 footer 完全一致。因此修改侧边栏覆盖文件会在下一次侧边栏刷新时生效，无需 `/statusline reload`；终端 footer 仍需 `/statusline reload`。这两个文件都是可选的用户文件，不在 `config.example.json` 中列出。

## 侧边栏卡片（pi-status）

pi-status 侧边栏中的每张卡片显示的就是本扩展在该 agent 会话里渲染的同一个 footer（相同的配置层、模块与样式系统、行数），由卡片渲染器裁剪或补齐到卡片内容宽度。

- 侧边栏渲染的焦点被强制为 `"focused"`，所以 `focus.enabled` / `focus.dimUnfocused` 绝不会把卡片变暗：侧边栏用自己的灰色背景标记聚焦卡片。
- 卡片请求的宽度是侧边栏 `tmux.sidebar.width` 减 4 列（最小 8）。渲染服务会把每次请求钳制到至少 20 列，所以侧边栏很窄时多出的列会在卡片边缘以 `…` 裁剪。
- pi-status 在激活时、每次状态发布后，以及每 1000 ms 请求一次渲染；它等待回复 500 ms，并且不重复发布没有变化的行。
- `lines` 就是 footer 渲染器的返回值——相同的行数，包含 truecolor ANSI；侧边栏关闭颜色模式时会把 ANSI 去掉。
- 本扩展未加载、尚未采集到 footer 上下文（headless/print 会话或 footer 尚未安装）、渲染抛错，或回复中没有行时，侧边栏改用自身的两行回退卡片布局。

## 跨扩展渲染协议

同一 pi 进程内的其它扩展可以通过 `pi.events` 总线请求本扩展渲染 footer。

- 请求频道：`pi-statusline:render`，负载为 `{ requestId: string, width: number, variant?: "statusline" | "sidebar" }`。
- 回复频道：`pi-statusline:render:reply:<requestId>`，负载为 `{ lines: string[] }` 或 `{ error: string }`。回复在请求处理函数内同步发出，每个被接受的请求只回复一次。
- 以下情况完全忽略（不回复）：负载不是普通对象（null、数组、原始值）、`requestId` 缺失或不是非空字符串、或 `variant` 存在且既不是 `"statusline"` 也不是 `"sidebar"`。
- `width` 缺失、非数值或非有限时回复 `{ error: "invalid width" }`；合法宽度按 `Math.max(20, Math.floor(width))` 钳制（`20.9` → 20，`5` → 20）。
- 尚未采集到 footer 上下文（headless 或 print 会话，或 footer 尚未安装）时回复 `{ lines: [] }`。
- `variant: "sidebar"` 以 `"focused"` 模式渲染侧边栏配置（上面的第 1–5 层）；`variant` 省略或为 `"statusline"` 时以 `"auto"` 模式渲染当前 statusline 配置（`!focus.enabled || focused ? "focused" : "unfocused"`）。
- `lines` 就是 footer 渲染器的返回值：相同的行数，包含 truecolor ANSI。渲染抛错时回复 `{ error: <message> }`。
- 监听器在扩展加载时注册，在 `session_shutdown` 时移除，并在 `session_start` 时重新注册（幂等——新注册会替换旧监听，因此不会泄露）。

供其它扩展使用的导出：`RENDER_REQUEST_CHANNEL`、`renderReplyChannel(requestId)`、`SIDEBAR_CONFIG_NAME`、`resolveConfigFromLayers(base, layers)`、`resolveSidebarConfig(base, layers)` 与 `renderFooter(ctx, footerData, width, cfg?, focus?)`（`focus` 默认为 `"auto"`）。
