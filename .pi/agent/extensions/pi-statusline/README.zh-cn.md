# pi-statusline

`pi-status` 渲染库之上的薄 footer 壳。本扩展只负责 footer 这一界面：安装 `ctx.ui.setFooter`、把 pi 生命周期与 `pi-focus` 事件转发给渲染内核，并接受一个可选的、只含 `lines` 的壳配置。所有渲染逻辑 —— 模块、调色板、格式化、计时状态、焦点变暗 —— 都在 `../pi-status/render.ts` 中；这里既没有渲染事件总线服务，也没有侧边栏代码。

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
   ┌──────────────────────────────────┐                 ┌─────────────────┐
   │ pi-statusline  thin footer shell │                 │ pi-panel        │
   │ ctx.ui.setFooter()               │                 │ sidebar + cards │
   │ /pi-statusline                   │                 │ /pi-panel       │
   └──────────────────────────────────┘                 └─────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

导入严格单向：`pi-statusline` 从 `../pi-status/render.ts` 导入；`pi-status` 从不导入 `pi-statusline`。

## 行为

- `session_start` → `resetTiming()`，加载壳的 `lines`（`resolveShellLines` 汇总三层）；本壳启用时，仅在 `ctx.mode === "tui"` 下调用 `ctx.ui.setFooter(...)` 安装 footer（print/headless 会话从不安装），并在 `tui` 与 `rpc` 模式下启动 pi-web 状态栏发布器（见 [pi-web 插件](#pi-web-插件)）。
- 安装的 footer 对象是 `{ dispose(), invalidate(), render(width) }`：
  - `render(width)` 返回 `renderLines(ctx, width, shellLines ? { lines: shellLines } : undefined)` —— 壳配置的 `lines` 只是一次性覆盖，其余（行样式、`modules`、`focus`）都来自 pi-status 的 `render` 配置。
  - `dispose()` 同时取消 footer data 的分支钩子与渲染失效监听；旧 footer 的 `dispose()` 不会清除新 footer 的重渲染回调。
- 生命周期事件 1:1 转发进渲染内核：`agent_start` → `beginTurn()`、`agent_settled` → `finishTurn()`、`before_provider_request` → `noteRequestStart()`、`message_start` → `noteMessageStart()`、`message_update` → `noteMessageUpdate(event)`、`message_end` → `noteMessageEnd(event)`、`thinking_level_select` → `noteThinkingLevel()`；`model_select` 只是请求一次重渲染。
- `pi-focus:change`（`{ focused: boolean }`）只用于 `/pi-statusline focus` 的显示；内核焦点状态（`setRenderFocus`）与 state/计时由 pi-status 负责。pi-statusline 自己从不申请 DEC 1004 —— 独立的 `pi-focus` 扩展是唯一焦点来源。
- 重渲染：footer 订阅 `subscribeRenderInvalidation(...)` 并调用 `tui.requestRender()` —— 内核变化时触发（state、focus、计时 ticker、`setExternalStatus`、git branch watcher）。`model_select` 也请求重渲染（model 源在渲染时读 `ctx.model`）；会话生命周期事件由 pi-status 消费，不归壳管。
- `session_shutdown` → `resetTiming()`，并丢弃缓存的重渲染回调。

计时/tps/任务耗时状态与焦点状态都是 pi-status 的 `render.ts` 中的模块级状态（见其 README）；`resetTiming()` 只清空计时历史，不动渲染状态与焦点。

## 命令

- `/pi-statusline`（不带参数）—— 开关状态栏。在 `tui`/`rpc` 模式下，打开时重新加载壳的 `lines`，仅 TUI 重新安装 footer，(重新)启动 pi-web 状态栏发布器，并提示 `statusline enabled`；关闭时调用 `ctx.ui.setFooter(undefined)` 恢复默认 footer、停止发布器（删除已发布记录），并提示 `statusline disabled (default footer restored)`。`rpc` 模式下不会安装 TUI footer，但这个开关仍控制 pi-web 发布器。其他模式（`print` 等）下开关总走关闭分支 —— 不安装 footer，也不发布任何内容。
- `/pi-statusline reload` —— `resetRenderConfigCache()`、重读壳的 `lines`、在已启用且处于 TUI 时重新安装 footer、提示 `pi-statusline config reloaded`，并请求重渲染。这也会吃到 pi-status 自己 `render` 段的改动。
- `/pi-statusline focus` —— 打印焦点状态：`statusline focus: <focused|unfocused> | via pi-focus (<event seen|waiting for event|disabled>)`，当设置了 `$TMUX` 时再追加 ` | tmux: needs 'set -g focus-events on'`。焦点跟踪关闭或当前为聚焦时 `<state>` 为 `focused`；括号内文本在 `focus.enabled` 为 false 时是 `disabled`，否则是 `event seen` 或 `waiting for event`。
- `/pi-statusline:reset` —— `resetTiming()` 并提示 `statusline timing history reset`；清空 TTFT/TPS/prefill/decode/任务耗时历史。

## 配置

壳配置只认 `lines`：

```json
{
  "lines": [
    { "left": ["cwd"], "right": ["branch"], "sepLeft": " ", "sepRight": " " },
    { "full": ["elapsed", "ttft", "tps"], "sep": "  " }
  ]
}
```

分层（后者生效）：

1. `~/.pi/agent/pi-statusline.json`
2. 本扩展旁边的 `pi-statusline/config.json`（随扩展发布为 `{}`）
3. `<cwd>/.pi/pi-statusline.json`（仅受信任项目）

只读取 `lines`。后一层的 `lines` 为数组时整体替换前一层；非对象层与非数组的 `lines` 被忽略。所有层都没有提供 `lines` 时，使用 pi-status 的 `render.lines`（或其内置默认值），因此 footer 与对同一会话直接调用 `renderLines()` 的结果完全一致。

`modules` 与 `focus` 在这里**不**会被读取 —— 壳配置里即使写了这两个键也会被忽略；它们位于 `~/.pi/agent/pi-status.json`（pi-status 的配置）的 `render` 下。行的形状：`{ left?, right?, full?, sep?, sepLeft?, sepRight?, groupSep? }` —— 模块名来自 pi-status 的 `render.modules`（`cwd`、`title`、`branch`、`model`、`thinking`、`stier`、`tokIn`、`tokOut`、`cacheR`、`cacheW`、`cacheHit`、`cost`、`elapsed`、`ctxLabel`、`ctxBar`、`ctxPct`、`ctxNums`、`ttft`、`ttftAvg`、`tps`、`tpsAvg`，以及你在那里自定义的模块）。

改完配置后执行 `/pi-statusline reload`。带注释的模板见 `config.example.json`。

## pi-web 插件

`pi-statusline/pi-web/` 是一个 pi-web 插件（`plugin.json` 名为 `pi-statusline.footer`），含 server facet（`server.ts`）与 web facet（`web.tsx` → `web.js`）：

- **发布器**（本扩展）：在 `tui` 与 `rpc` 模式下把壳行渲染成结构化 `WebCard`（若 `pi-web/config.json` 提供 web 专属 `lines` 覆盖则优先使用），去掉动画 `state` 帧，并为每个活跃进程向 `<pi-status 运行时目录>/statusline` 子存储写入一条记录（可用 `PI_STATUSLINE_WEB_STORE_DIR` 覆盖）。父存储中的 tmux 侧边栏 / pi-panel 记录不受影响。去重键包含 session id、会话标题、渲染状态与卡片，因此改标题会重新发布。记录里除主字段 `state` 外还带 `renderState`（取自 `getRenderState()`：`idle` | `gen` | `waiting` | `done`）；由于 `state` 必须保持 `idle`|`gen`|`done` 字面值（旧读取方会否掉未知取值并删除记录），当渲染状态是 `waiting` 时 `state` 发布为占位值 `"idle"`，准确值放在 `renderState`。footer 本身不绘制 state（web 卡片里 `source: "state"` 的项被剥掉），这只是为将来的界面预留透传。发布在 `session_start` 启动，在 `session_shutdown`、`/pi-statusline` 关闭开关以及进程退出时停止（并删除记录）。
- **Server facet**：注册 `statusline` 流（`?sessionId=<id>&pid=<pid>`），监听该子存储并发送 `{ sessionId, pid, state, renderState, updatedAt, web: WebCard | null }`（旧版 pi-statusline 写的记录没有 `renderState`，会回落到 `state`；匹配不到记录时为 `null`）。已死 pid 与没有合法 `card.web` 的记录会被忽略；同时提供 `sessionId` 与 `pid` 时记录必须两者都匹配（避免 pid 被复用后泄漏别的会话的卡片）。匹配不到时返回 `web: null`。
- **Web facet**：注册 `composer.status` 插槽，在 pi-web composer 下方渲染状态行。没有活跃状态栏时（历史/离线/加载中，或 `web: null`）回退为宿主 composer 提示（`host.composer.hint`）。
- `/pi-statusline` 开关控制发布器：关闭会删除记录，打开会重新发布。
- **插件配置**：`pi-web/config.json`（即 `.pi/agent/extensions/pi-statusline/pi-web/config.json`，可用 `PI_STATUSLINE_WEB_CONFIG` 覆盖路径）沿用现有的只含 `lines` 的壳配置结构 `{ "lines": LineConfig[] }`。有效 web 行 = 插件 `lines` ?? 壳 `lines` ?? pi-status `render.lines`。它只影响 web：TUI footer 仍按壳 `lines` 渲染。在 `session_start` 与 `/pi-statusline reload` 时读取（文件缺失或非法时回退）。详见 `pi-web/README.md`。

浏览器包 `pi-web/web.js` 由 `web.tsx` 构建；修改 web facet 后用以下命令重建：

```bash
node <pi-web>/scripts/build-plugin-web.mjs <pi-statusline>/pi-web
```

插件文件布局与流协议见 `pi-web/README.md`。
