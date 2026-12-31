# pi-status

Pi 状态界面背后的库 + 数据层。每个交互式 pi 进程把自身 `idle` / `gen` / `done` 状态与会话元数据发布到共享运行时存储；tmux sink 把同一 tmux 窗口的活跃记录汇聚后写入 `@pi_t` 窗口选项；渲染内核（`render.ts` + `config-render.ts`）导出给各界面扩展导入使用。pi-status **不**安装 footer，**不**调用 `ctx.ui.setStatus`，也**不**拥有任何 tmux 面板 —— 这些分别属于 `pi-statusline`（footer）、`pi-panel`（侧边栏 + 卡片发布者）以及 tmux sink 本身。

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

导入严格单向：`pi-statusline` 与 `pi-panel` 从 `pi-status` 导入（`render.ts`、`config-render.ts`、`store.ts`、`aggregate.ts`、`worktree.ts`）；`pi-status` 从不导入这两个扩展，也完全不知道 footer、侧边栏面板或卡片的存在。

## 渲染库

`render.ts` 是渲染内核，`config-render.ts` 是它的配置加载器。两者都是普通模块，任何扩展都可以直接导入（不需要扩展初始化，也没有事件总线协议）。

```ts
import { renderLines, resetRenderConfigCache } from "../pi-status/render.ts";
```

`renderLines(ctx, width, opts?) -> string[]`

- 通过分层加载器（`loadRenderConfig(ctx)`）解析 `ctx` 对应的渲染配置，因此会自动遵循 `~/.pi/agent/pi-status.json` 的 `.render`、本扩展 `config.json` 的 `.render`，以及受信任项目的 `<cwd>/.pi/pi-status.json` 的 `.render`（见「渲染配置」）。
- `opts.lines` 在这一次调用中覆盖配置的行列表（footer 壳就是把自己的 `lines` 传到这里）；不传时使用解析出的 `cfg.lines`。
- `opts.focus`（`"focused"` | `"unfocused"`）只覆盖这一次调用的焦点状态。省略时默认取 `renderFocused`（由 `setRenderFocus` 设置），并受 `focus.enabled` 门控：`focus.enabled: false` 时结果永远是 `"focused"`。变暗（`focus.dimUnfocused` → 所有颜色强制为 `focus.unfocusedColor`）只在解析出的焦点为 `"unfocused"` **且** `focus.dimUnfocused` 为真时才发生。
- 每一行配置都会被渲染：`full` 行是单块，`left`/`right` 行会填充到右块贴齐 `width`。返回的每一行可见宽度都不超过 `width`；溢出时先按 `priority` 从低到高丢弃模块（只丢 `priority < 90` 且未设 `truncate: "end"` 的模块），再把左块省略号化（`…`），最后整行裁剪。
- 出现任何错误时返回一行填充到 `width` 的空行：`["".padEnd(width)]`。

`FooterDataLike` 为 `{ getGitBranch?(): string | null; getExtensionStatuses?(): Map<string, string> | undefined }` —— 即界面拿到的 footer data 对象；传 `undefined` 也可以，只是 `footer.branch` / `ext-status` 为空。

导出的类型：`ColorSpec`、`FocusConfig`、`LineConfig`、`ModuleConfig`、`RawRenderConfig`、`RenderConfig`（自 `config-render.ts` 再导出）、`RenderOptions`、`RenderState`、`RenderFocus`、`FooterDataLike`、`TaskTiming`、`ExtStatusSource`；另外再导出加载器的 `loadRenderConfig`、`resetRenderConfigCache` 以及常量 `MAX_PLAUSIBLE_TPS`、`LEAD_STATUS_KEY`。

### 扩展状态（ext-status）

外部扩展的"往行里放东西"只有一个钩子：

- `setExternalStatus(key, text | undefined)` 发布一个状态（`undefined` / `""` 清除），`getExternalStatuses()` 返回实时 `Map`，`clearExternalStatuses()` 全部清掉；`ext-status` 模块按 `key` 读它。
- `registerExtStatusSource(key, { glyph?, color?, priority? })` 让发布这个 key 的扩展登记自己这段的展示形式，于是渲染配置里只需要写 `source: "ext-status"` + `key`；`getExtStatusSources()` 返回已登记的展示，`clearExtStatusSources()` 清空（测试/卸载）。**只在模块配置没写该字段时才用登记值** —— 模块里显式写了的一律以配置为准（用户可自行改样式）。

`LEAD_STATUS_KEY = "ext-lead"` 是通用**引导位（lead slot）**的 ext-status key：随扩展发布的 `config.json` 在首行 `title` 之前放了一个 `extLead` 模块（`source: "ext-status"`、`key: "ext-lead"`、`lead: true`），自己不写 glyph/color/priority；web 卡片按 `lead` 标记把它提到标题之前（`WebCardItem.lead`）。掌握会话"身份"的扩展登记这个 key 的展示形式并把显示文本发布到它上面：没发布时该位什么都不渲染（无文本、无分隔符），没人登记时也仍会渲染裸文本。内核不知道是谁在用这个位。

### 共享内核状态

可变的内核状态 —— `renderState`、`renderFocused`、`renderClock`、`subscribeRenderInvalidation` 的监听集合、elapsed / frame 计时器以及全部 timing/task 状态 —— 都存放在同一个进程级全局槽（`Symbol.for("pi-status.render.kernel.v1")`）。Pi 加载每个扩展时各用独立的 jiti 实例且 `moduleCache: false`，所以 `pi-status`、`pi-statusline`、`pi-panel` 各自求值出一份 `render.ts` 副本；若用普通模块级变量，状态会按扩展分叉（pi-status 的 `setRenderState` 对 pi-panel 的 `renderLines` 不可见）。所有副本读写同一个 kernel 对象，因此 state、focus、timing 与失效通知在各扩展间共享。

### 生命周期钩子（计时状态）

计时/任务/tps 状态作为模块级状态保存在 `render.ts` 中，由界面扩展转发 pi 生命周期事件来驱动：

- `beginTurn()` / `finishTurn()` —— 任务耗时窗口（`task.elapsed`，累计进 `task.elapsedTotal`）；`beginTurn()` 会启动 1 秒一次的失效通知定时器。
- `noteRequestStart()` —— 标记请求开始（prefill 窗口起点）。
- `noteMessageStart()` —— 把消息窗口锚定在请求起点。
- `noteMessageUpdate(event)` —— 第一个 `*_delta` 助手消息事件记录首 token（TTFT 锚点）。
- `noteMessageEnd(event)` —— 对助手消息计算 TTFT 与 TPS 并累计会话总计；同时总是清除请求锚点。
- `noteThinkingLevel()` —— 再次发出失效通知（`thinking` 源是惰性读取会话分支的）。
- `resetTiming()` —— 清空 TTFT/TPS 历史、prefill/decode 总计、任务耗时与各锚点；不触碰渲染状态与焦点。
- `currentTaskTiming() -> TaskTiming` —— `{ elapsed, elapsedTotal, ttft, tps, ttftAvg, tpsAvg, prefill, decode, measured }`。

计时说明：

- `ttft` = 请求开始 → 首个 delta；`tps` = 输出 token 数 /（首 token → 消息结束）。
- 缓冲网关回退：当「首 token → 结束」窗口算出的速度超过 `MAX_PLAUSIBLE_TPS = 1000` tok/s 时，说明整个响应是一次性 flush 下来的，该窗口作废，改用从请求开始算的端到端吞吐。
- `tps.avg` 是聚合值 Σ 输出 token / Σ 生成毫秒（不是每条消息速率的平均）；`ttft.avg` 是已测得 TTFT 的平均值。
- `prefill` / `decode` 是给 `breakdown` 括号用的会话总计（同时以独立数据源 `task.breakdown` 暴露，好让 `(prefill/decode)` 单独成一个模块、单独设优先级）：prefill = Σ（请求开始 → 首 token），decode = Σ（首 token → 消息结束），触发缓冲回退时把请求耗时拆成 TTFT + 余量。两者只在有真实测量（`measured: true`）时累计。

### 状态 / 焦点 / 时钟访问器

- `setRenderState(state)` / `getRenderState()` —— 渲染内核的模块级状态（`"idle"` | `"gen"` | `"waiting"` | `"done"`，默认 `"idle"`），内置 `state` 源读取它。非法值被忽略；真正变化时才发失效通知。pi-status 在每次状态变化时都把**生效状态**镜像进去（激活、`agent_start`/`before_provider_request` → `gen`、`agent_settled` → `done`、focus-in 时 `done` → `idle`、`/pi-status state <s>`、以及每次子代理忙态翻转），并在停用时重置为 `idle`，因此 footer 与侧边栏卡片看到的永远与记录里的 `renderState` 一致。所以 `getRenderState()` **可能返回 `waiting`**。`RenderState = "idle" | "gen" | "waiting" | "done"` 定义在无宿主依赖的 `aggregate.ts`（`render.ts` 再导出），同处还有 `RENDER_STATE_PRIORITY`（`gen: 0, waiting: 1, done: 2, idle: 3`）与 `effectiveRecordState(record)`。RPC 会话（没有 TUI footer，也不激活 store）会直接从 `session_start`/`agent_start`/`agent_settled`/`session_shutdown` 镜像相同的状态转换，供 pi-web 状态栏发布器使用；print/headless 子会话从不改动内核状态。
- `setRenderFocus(focused)` / `isRenderFocused()` —— 默认焦点解析使用的焦点状态（默认 `true`；非布尔值忽略；变化时发失效通知）。
- `subscribeRenderInvalidation(listener)` —— 当状态、焦点、计时或任务耗时真正变化时回调；返回取消订阅函数。
- `setRenderClock(now | undefined)` —— 测试钩子，用于注入时钟（默认 `Date.now`）。

## 渲染配置

渲染配置位于 `pi-status.json` 的 `render` 键下：

```json
{
  "render": {
    "lines": [{ "left": ["cwd"], "right": ["branch"] }],
    "modules": { "branch": { "source": "footer.branch", "color": "green" } },
    "focus": { "enabled": true, "dimUnfocused": true, "unfocusedColor": "comment" }
  }
}
```

分层（后者覆盖前者）：

1. 内置默认（`DEFAULT_RENDER_RAW`）
2. `~/.pi/agent/pi-status.json` → `.render`
3. `pi-status/config.json` → `.render`（可选；随扩展发布的文件不含 `render` 键）
4. 受信任的 `<cwd>/.pi/pi-status.json` → `.render`（非受信任项目跳过）

文件缺失/不可读、JSON 格式错误、文件不是对象、或 `render` 段不是对象时，该层被跳过。合并语义：`lines` 被后一层整体替换，`modules` 按模块名浅合并（后一层的同名模块覆盖前一层，只有前一层定义的模块保留），`focus` 按字段合并。pi-status 自己的键（`enabled`、`store`、`tmux`）就在同一个文件里，但会被渲染加载器忽略。

行字段（全部可选）：`left`、`right`、`full`（模块名数组）、`sep`（同组项之间的分隔，默认 `" "`）、`sepLeft` / `sepRight`（左右侧各自的覆盖）、`groupSep`（不同 `group` 之间的分隔，默认 `" │ "`）。

模块字段：`source`、`key`（`ext-status` 的键）、`text`（`literal` 的文本）、`glyph`、`format`、`valueMap`、`color`、`estimateColor`、`prefix`、`suffix`、`breakdown`、`breakdownColor`、`cells`（`ctx.bar` 格数）、`nullText`、`estimateMarker`、`group`、`priority`、`truncate`（`"start"` | `"end"`）、`lead`（web 卡片：把该模块的 chip 提到标题之前）。

`valueMap` 把数据源的原始值映射成显示文本。值可以是**字符串**（固定），也可以是**字符串数组**（动画）：显示帧为 `entry[Math.floor(now / VALUE_MAP_FRAME_MS) % entry.length]`，其中 `now = renderClock()`、`VALUE_MAP_FRAME_MS = 100`，因此每次渲染结果是确定的，只要调用方在更晚的时钟重绘就会推进一帧。空数组渲染为空（该项被丢弃）；时钟非有限值时取第 0 帧。`color.map` / thresholds 仍然按原始值匹配，而不是按动画帧。只要有渲染出来的模块确实选中了数组项，`renderLines` 就会启动 100 毫秒的帧计时器，通知 `subscribeRenderInvalidation` 的订阅者（footer shell 与卡片发布者据此重绘）；当某次渲染不再用到数组项时计时器停止。辅助导出：`valueMapDisplay(entry, now)`、`isValueMapAnimationActive()`，以及来自无宿主依赖的 `pi-state-frames.ts`（帧时钟放在这里，供没有 pi 宿主模块加载器的消费者使用）的 `piStateAnimationFrames()` —— 它从 global + extension 两层配置解析 `piState` 模块 `gen` 的 valueMap 帧。示例 —— 会动的 `piState`：

```json
{ "source": "state",
  "valueMap": {
    "idle": " ",
    "gen": ["⠦", "⠧", "⠇", "⠏", "⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠤"],
    "done": " ",
    "waiting": ["⠁ ", "⠈ ", "⠐ ", "⠠ ", "⢀ ", "⡀ ", "⠄ ", "⠂ "] } }
```

**若你自己定制了 `render.modules.piState`，记得补上 `waiting` 键**（以及 `color.map.waiting`）。`render.modules` 按模块整体替换，用户层的 `piState` 若没有 `waiting` 项就会整块盖掉随扩展发布的那份 —— 原始值 `waiting` 没有映射，模块会直接显示字符串 `waiting`（颜色落到默认色）。

数据源：`session.cwd`、`session.name`、`footer.branch`、`model.id`、`thinking`、`usage.input`、`usage.output`、`usage.cacheRead`、`usage.cacheWrite`、`usage.ch`、`usage.cost`、`ctx.percent`、`ctx.tokens`、`ctx.window`、`ctx.nums`、`ctx.bar`、`ttft`、`ttft.avg`、`prefill`、`decode`、`tps`、`tps.avg`、`task.elapsed`、`task.elapsedTotal`、`task.breakdown`、`ext-status`（用 `key` 取值）、`state`、`literal`（取 `text`）、`focus`。`ext-status` 就是外部扩展的接入口（`setExternalStatus`）：会话级的身份段也走这里 —— 随扩展发布的 `config.json` 在首行 `title` 之前有一个 `extLead` 模块（`source: "ext-status"`、`key: "ext-lead"`、`lead: true`），自己不写 glyph/color/priority，这些全由登记 `ext-lead` 的扩展通过 `registerExtStatusSource` 提供；该 key 下没有发布值时什么都不显示。未知数据源、不存在的模块名、以及没有 `nullText` 的 null 值都会让该项从行中消失。

格式化：`tok`、`pct`、`sec0`、`sec1`、`hms`、`tps1`、`dollars3`、`int`、`raw`（默认）。

颜色规格：Tokyo Night 调色板名（`fg`、`fgDark`、`comment`、`dark5`、`blue`、`cyan`、`blue5`、`magenta`、`purple`、`orange`、`yellow`、`green`、`green1`、`red`）、`"R;G;B"` 真彩色三元组、`{ "map": { value: color }, "default": color }`，或 `{ "thresholds": [{ "op": "gte" | "gt" | "lte" | "lt", "n": number, "color": color }], "default": color }`（首个命中生效，否则用 `default`）。`color` 缺省为调色板的 `fg`。

焦点配置：`{ enabled, dimUnfocused, unfocusedColor }`，默认 `false`、`false`、`"comment"`。`enabled` 只有在配置里字面写着 `true` 时才为真；`dimUnfocused` 会被强制转成布尔。只有 `enabled && dimUnfocused` 且解析出的焦点为 `"unfocused"` 时才会变暗。

默认 4 行：

```json
[
  { "left": ["cwd"], "right": ["branch"], "sepLeft": " ", "sepRight": " " },
  { "left": ["title"], "right": ["model", "thinking", "stier"], "sepLeft": " ", "sepRight": "  " },
  {
    "left": ["tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost"],
    "right": ["ctxLabel", "ctxBar", "ctxPct", "ctxNums"],
    "sepLeft": "  ",
    "sepRight": " ",
    "groupSep": " │ "
  },
  { "full": ["elapsed", "ttft", "ttftAvg", "tps", "tpsAvg"], "sep": "  " }
]
```

默认模块名：`cwd`、`title`、`branch`、`model`、`thinking`、`stier`（来自 `ext-status` 的 service tier）、`tokIn`、`tokOut`、`cacheR`、`cacheW`、`cacheHit`、`cost`、`elapsed`、`ctxLabel`、`ctxBar`、`ctxPct`、`ctxNums`、`ttft`、`ttftAvg`、`tps`、`tpsAvg`。内置没有 `state`、`focus` 或 `extLead` 模块 —— 需要放进行里就在 `render.modules` 中自行添加。随扩展发布的 `config.json` 会整体替换行列表（首行是 `piState autoTitle extLead title`）并定义它用到的模块，包括上面说的 `extLead` 引导位。

缓存：`loadRenderConfig(ctx)` 以各层路径加上文件的 `mtimeMs:size` 签名作为缓存键，文件未改动时返回同一个 `RenderConfig` 引用。如果编辑后文件字节数不变且落在同一个 mtime 刻度内，需要调用 `resetRenderConfigCache()`（两个界面壳的 reload 命令都会这么做）。

## 状态模型（`idle` / `gen` / `waiting` / `done`）

记录里的 `state` 主字段始终只有三个取值：`idle`、`gen`、`done`。`waiting` 是**派生**渲染状态：主会话没有在生成，但本会话还有 in-flight 子代理（本会话 pi-subagents 异步 run 状态文件中 `state` 为 `queued`/`running`）。它以 `RenderState = "idle" | "gen" | "waiting" | "done"` 的形式暴露（渲染内核 + `record.renderState`），从不出现在 `record.state` 里。

| 生效状态 | 字形（`piState.valueMap`） | 列宽 | 动画 | 颜色（`color.map`） | 触发 |
|---|---|---|---|---|---|
| `idle` | `"\ue22c "`（Nerd Font） | 2 | 静态 | `comment` | 激活，或 focus-in 清掉 done |
| `gen` | 11 帧 braille `⠦⠧⠇⠏⠋⠙⠹⠸⠼⠴⠤` | 1 | 100 ms/帧（1.1 s） | `cyan` | `agent_start` / `before_provider_request` |
| `waiting` | 8 帧单点 braille `⠁ ⠈ ⠐ ⠠ ⢀ ⡀ ⠄ ⠂`（每帧 = glyph + 空格） | 2 | 100 ms/帧（0.8 s） | `purple` | 主状态不是 `gen` **且**本会话有 in-flight 子代理 |
| `done` | `"\uf05d "`（Nerd Font） | 2 | 静态 | `green` | `agent_settled`（且已无 in-flight 子代理） |

优先级是严格全序：**`gen` > `waiting` > `done` / `idle`**。真正的 turn 永远显示 `gen`（即使同时有子代理在跑）；主状态是 `idle` 或 `done` 时才显示 `waiting`；最后一个 run 结束后回到主状态。`waiting` 与 `idle`/`done` 一样是 2 列，彼此切换不会使整行错位；`gen ↔ waiting` 与既有的 `gen ↔ done` 同为 1 列变化。随扩展发布的 `waiting` 颜色是 `purple`（157;124;216）：Tokyo Night 深底对比度 5.13:1、浅底 3.08:1 —— 调色板里唯一在深浅两底都过 3:1 的紫色系，且与 `cyan` 色相差 64°。

`effectiveRecordState(record)`（无宿主依赖，在 `aggregate.ts`）是所有界面共用的读取规则：`state === "gen"` → `gen`（防御：过期的 `renderState` 永远不能盖住真正的 turn）；否则 `renderState === "waiting"` → `waiting`；否则 `state`。它的写入方对照函数在同一文件：`deriveRenderState(state, subagentBusy)`（`gen` 优先，否则忙态 → `waiting`，否则 `state`）。pi-status 每次状态变化只算一次，并把同一份值同时喂给两个消费者 —— 渲染内核（`setRenderState()`，即 footer 与卡片里的 piState 模块）与发布的记录（`record.renderState`）—— 因此卡片正文与读取方画的状态点不可能分叉，且对任意输入 `effectiveRecordState({ state, renderState: deriveRenderState(state, busy) })` 都等于 `deriveRenderState(state, busy)`。兼容矩阵：

| 写入方 → 读取方 | 记录 | 读取方显示 |
|---|---|---|
| 新 → 新 | `state:"done"`、`renderState:"waiting"` | `waiting` |
| 新 → 旧（旧 `store.ts` / 侧边栏 / 旧 daemon） | 同上 | `state`（`done`）—— 记录仍然合法、不会被丢弃，因为 `state` 的词表没变 |
| 旧 → 新 | 没有 `renderState` 键 | `state`（`effectiveRecordState` 回落） |
| 任意 → 任意 | `renderState` 非法 | 读取时丢弃该字段，记录保留，`state` 生效 |

以下情况**不会**派生 `waiting`：
- **tmux 窗口标记**（`@pi_t`）：`tmux.ts` / `formatAggregateMarker` 仍只统计主 `state`，所以 waiting 会话在窗口条里按 `done`（或 `idle`）计。要新增 `tmux.waiting` 字形属于另一处改动。
- **RPC / pi-web 会话**：不激活 store、没有忙态监控，只会发布 `idle` / `gen` / `done`。
- 配置了 `subagents.busyOnRunning: false` 或 `subagents.asyncRoots: []` 的会话。

## 记录（store）

每个交互式 pi 进程（仅 TUI：`hasUI && mode === "tui"`）原子性地发布 `<pid>.json`（临时文件 + rename，权限 0600）到 `store.directory`，默认为 `$XDG_RUNTIME_DIR/pi-status`，否则 `/tmp/pi-status-<uid>`。对目录的 `fs.watch` 会把记录变化转成进程内的 `pi-status:update` 事件（`{ directory, pid? }`），供各界面订阅。

必填字段：`version: 1`、`pid`、`sessionId`、`state`（`idle` | `gen` | `done`）、`updatedAt`。可选字段在未知时省略：

- `tmux` —— 本进程 tmux 面板的 `{ serverId, windowId, paneId }`。
- `cwd` —— 会话工作目录。
- `title` —— 会话名（为空时省略）。
- `worktree` —— 来自 `detectWorktree(cwd)` 的 `{ root, name, branch?, linked }`。
- `subagents` —— `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` 数组：tracker 当前的窗口，即在跑的行加上仍在 `subagents.keepCompletedMs` 窗口内的已结束行（默认 10 秒，与 pi-subagents 自己 TUI widget 的已完成保留时间一致），按 `startedAt` 升序排列、最多 50 条。两个侧边栏（pi-panel tmux 侧栏与 pi-panel web）渲染的就是这个数组，所以一个完成的 run 在窗口过去后会自己离开记录、也离开两侧的子代理区（tracker 会在最早的到期时刻重新发布，无需其它事件）。
- `usage` —— `{ input, output, cacheRead, cacheWrite, cost, total }`；没有任何用量时省略。
- `context` —— `{ tokens, window, percent }`；宿主不上报时省略。
- `renderState` —— 派生显示状态（`idle` | `gen` | `waiting` | `done`）。pi-status 与 `state` 一起写（`deriveRenderState(state, subagentBusy)`）：turn 在跑时是 `gen`，主会话没在生成但本会话还有 in-flight 子代理时是 `waiting`，其余等于主状态。**`state` 永远不会变成 `waiting`** —— 原因与读取规则见上节「状态模型」；读取方遇到缺失的 `renderState` 必须回落到 `state`，非法值在读取时被丢弃（记录保留，`state` 仍然权威）。
- `card` —— `{ width, lines }`，面板卡片用的渲染后 footer 行。**该键由 `pi-panel` 发布**，不是 pi-status。
- `lastDoneAt` —— 本进程最后一次进入**绘制态** `done` 的时间（取 `effectiveRecordState`）：主 turn 已完成，且本会话不再有 in-flight 的子代理。只在那次转换时写入：`gen`、`waiting`（主 turn 已 settled、subagent 还在跑）、`idle` 心跳均保留旧戳，未改变的 `done` 的重复发布（session 改名、usage 采捕）也不动；首次发布用 `updatedAt` 种子。tmux 侧栏与 pi-web 侧栏的卡片排序都用这个字段 —— 所以 busy 卡片不会被顶到最上面，只有真正完成的卡片才会上浮。

`publish()` 写出整条记录（`renderState` 只在提供时才写键，因此旧写入方的记录不会凭空多出该键）并保留磁盘上已有的 `card`（`status.card ?? existing.card`），因此 pi-status 的状态更新不会丢掉面板的快照。`publishCard(snapshot | undefined)` 只补丁本进程自己的记录的 `card` 键（传 `undefined` 表示删除该键）；当记录不存在、不可读、无效或 pid 不属于自己时，它是严格的空操作 —— 不写文件、不发事件。

读取时会校验记录：可选字段格式错误（`worktree`、`subagents`、`usage`、`context`、`card` —— 例如 `card.width <= 0` 或 `card.lines` 里含非字符串）会否掉整条记录，该记录随后被跳过（并在 `list()` 时清理）。本扩展只有 `publish()` 与 `publishCard()` 两个写入点；pi-status 从不写 `card`。

## tmux 输出

当 tmux 可用（设置了 `$TMUX` 与 `$TMUX_PANE`）且 `tmux.enabled` 为真时，`TmuxStatusSink` 汇聚所有 `tmux` 位置与当前 tmux server + window 相同的活跃记录：

- 标记写入窗口选项 `@pi_t`（`set-window-option @pi_t "<marker> "`），由该窗口各记录的状态生成：全部 idle → `tmux.idle`；否则为 busy 字符加上 `gen` 记录数的上标计数，和/或 done 字符加上 `done` 记录数的上标计数（idle 隐含不写）。没有任何记录时取消该选项。
- 启动时 sink 会改写本窗口的 `window-status-format` / `window-status-current-format`，把 `tmux.activeGlyph` / `tmux.inactiveGlyph` 替换成 `#{@pi_t}`，并关闭 `monitor-activity` / `monitor-bell`；当 sink 停止且窗口中已无记录时再恢复。
- 每次属于本存储目录的 `pi-status:update` 都会重新同步；记录指纹与标记未变时跳过写入。

配置键：`tmux.{enabled, idle, busy, done, activeGlyph, inactiveGlyph}`。旧的扁平 `idle` / `busy` / `done` 字段、旧的 `tmuxGlyph.{activeGlyph, inactiveGlyph}` 块，以及旧文件 `~/.pi/agent/pi-tmux-status.json` 与 `<cwd>/.pi/pi-tmux-status.json` 仍然会被归一化并可读取。

## 命令

`/pi-status [reload|on|off|state idle|gen|done|status]`

- 不带参数或 `reload` —— 重读配置、重新激活并重新采集会话上下文；提示 `pi-status: config reloaded`。非 TUI 下警告 `pi-status: reload requires the TUI`。
- `on` / `off` —— 在运行时激活/反激活本扩展并翻转运行时 `enabled` 开关；提示 `pi-status: enabled` / `pi-status: disabled`。非 TUI 下警告 `pi-status: command requires the TUI`。
- `state idle|gen|done` —— 强制设置本进程发布的记录状态（`pi-status: state -> <s>`）；当前未激活时会先激活。取值非法时警告 `usage: /pi-status state idle|gen|done`。非 TUI 下警告 `pi-status: command requires the TUI`。
- `status` —— 用一条 info 通知输出 `active`、`mode`、`process`、`session`、`state`、`renderState`（派生显示状态）、`cwd`、`title`、`worktree`、`subagents`、`subagent busy`、`store`、`store records`、`tmux`、`window states`（`idle=…, gen=…, done=…` —— 统计窗口内记录的主状态，waiting 会话仍按其主状态计）、`focused (via pi-focus)` 与 `focus event seen`。
- 其他参数一律警告 `usage: /pi-status [reload|on|off|state <s>|status]`。

`on`、`state`（重新激活时）与 `reload` 都会在激活后重新采集 `cwd`、`title`、`worktree`、`usage` 与 `context`，所以这些记录字段不需要新的 `session_start` 也能保持填充。改名由宿主 `session_info_changed` 事件即时刷新 `record.title`（清名则移除该键）。这里没有侧边栏子命令；侧边栏由 `pi-panel` 扩展的 `/pi-panel` 控制。

## 配置（`pi-status.json`）

优先级（后者覆盖前者）：

1. `~/.pi/agent/pi-tmux-status.json`（旧）
2. `~/.pi/agent/pi-status.json`
3. 本扩展旁边的 `pi-status/config.json`
4. `<cwd>/.pi/pi-tmux-status.json`（旧，仅受信任项目）
5. `<cwd>/.pi/pi-status.json`（仅受信任项目）

```json
{
  "enabled": true,
  "store": { "directory": "" },
  "tmux": { "enabled": true },
  "render": {
    "modules": { "branch": { "source": "footer.branch", "color": "green" } }
  }
}
```

随扩展发布的 `config.json` 写全了整个 `tmux` 块，给出一套 Nerd-Font 字符（`idle` U+E22C、`busy` U+F110、`done` U+F05D、`activeGlyph` U+E795、`inactiveGlyph` U+F489）。键缺省时使用 `index.ts` 里的内置默认值：`idle` U+E22C、`busy` U+F110、`done` U+F00C、`activeGlyph` U+E795、`inactiveGlyph` U+F489 —— 注意随扩展发布的 `config.json` 中 `done`（U+F05D）与代码默认（U+F00C，也是 `config.example.json` 里的值）不同。

- `enabled` —— 本扩展在 TUI 会话中是否激活的总开关。
- `store.directory` —— 共享运行时目录；留空使用默认值（`$XDG_RUNTIME_DIR/pi-status`，否则 `/tmp/pi-status-<uid>`）。
- `tmux.*` —— 上面列出的 tmux sink 键。
- `subagents.asyncRoots` —— 扫描 `pi-subagents` 插件异步运行状态文件（`pi-subagents-*/async-subagent-runs/*/status.json`）的临时目录根，默认 `[os.tmpdir()]`（平台临时目录：Linux 为 `/tmp`，macOS 为 `/var/folders/…`，不要硬编码 `/tmp`）。**这些临时目录是机器级的**：同一用户其它 pi 会话的状态文件也在其中，因此文件源按当前会话的会话文件过滤（`status.json.sessionId` 必须等于 `ctx.sessionManager.getSessionFile()`），且**拿不到会话文件时不产出任何记录（fail-closed）**。设为 `[]` 可完全关闭文件源（fleet RPC 与 tool 事件源仍工作）；也可指定具体目录缩小扫描范围。
- 数据源说明：插件的 fleet RPC 本身已按当前会话过滤，fleet 源不再额外做会话过滤。fleet 的 key 是不透明计数器（`fleet-N`）而非 run id，因此同一 run 可能同时出现 fleet 行与 file/tool 行，两者不合并（已接受的限制）。插件截断 fleet（>16 活跃子代理）时，源不会为窗口中缺失的 key 补发 stopped。
- `subagents.busyOnRunning` —— 默认 `true`。本会话还有子代理在运行时，生效状态是 `waiting`（不再是 `gen`）：渲染内核状态、记录的 `renderState`、pi-panel tmux 侧边栏页头与 pi-panel web 卡片都会显示这个会话正在等子代理，即使主会话本身是 `idle` 或 `done`。真正的 turn（`gen`）永远优先。数据取自侧边栏 tracker 读的同一批 `async-subagent-runs/*/status.json`，但独立判定（见「说明」中的「子代理 waiting」）；`asyncRoots: []` 会连同文件源一起关闭它。设为 `false` 则所有界面只跟主会话状态（不再派生 `waiting`）。
- `subagents.busyPollMs` —— 默认 `1000`：子代理忙态扫描的轮询间隔。状态文件按 mtime + size 缓存，每次轮询只解析发生变化的文件；超过 `busyStaleMs` 未更新的文件不读取直接跳过。tracker 变化（子代理事件）与 `agent_settled` 也会立刻触发一次扫描，因此通常不用等轮询就会翻转。
- `subagents.busyExitDelayMs` —— 默认 `1200`（`>= 0`，`0` 关闭）：退出侧 linger。进入忙态后，观测不到 in-flight run 时仍保持忙态这么久才翻转回来，避免顺序型 workflow（上一个 run 结束几百毫秒后就起下一个）或一次读盘失败把图标闪回 `done`。进入侧从不延迟。
- `subagents.busyStaleMs` —— 默认 `900000`（15 分钟）：状态文件超过这么久没更新时该次运行不再计入忙态，因此被遗弃的 run（runner 被杀、临时目录被清、workflow 的宿主 pid 比 run 活得久）不会把图标永久卡在 busy。
- `subagents.keepCompletedMs` —— 默认 `10000`（10 秒，`>= 0`；`0` 表示完成即消失）：已结束的子代理行在发布的 `subagents` 记录里保留多久，两个侧边栏（pi-panel tmux 侧栏、pi-panel pi-web）渲染的就是它。默认值等于 pi-subagents TUI widget 的已完成保留时间（其 `async-job-tracker` 里的 `completionRetentionMs = 10 s`），因此侧边栏子代理区显示的是与 pi TUI `Async agents` widget 同一集合：running/queued 行加上刚刚完成的 run。旧行为是 10 分钟窗口，侧边栏会把最近十分钟内完成的 run 全部列出（`Subagents · 8 · 2 running`），而 TUI 只显示 widget 里还剩的两行。调大可以保留更久，代价就是与 TUI 不同步。到期由 tracker 里的单个定时器驱动：它删除过期的已结束记录并通知监听者，pi-status 随之重发记录，因此空闲会话不会再把陈旧的已完成行留在磁盘上。只有终态会过期 —— `queued`、`running`、`steered` 永不因超时而丢弃；`waiting` 状态不受影响（见 `subagents.busyOnRunning`）。
- `render.{lines,modules,focus}` —— 渲染库读取的渲染配置（见「渲染配置」）；随扩展发布的 `config.json` 不含 `render` 键。

footer 的行覆盖（只有 `lines`）放在 `~/.pi/agent/pi-statusline.json`；侧边栏放在 `~/.pi/agent/pi-panel.json`。带注释的模板见 `config.example.json`。

## 说明

- 只有交互式 TUI 会话会激活（`hasUI && mode === "tui"`）。进程内子代理子会话（`hasUI=false`、`mode="print"`）会被忽略：从不发布、不会删除父进程的记录，也不会把渲染状态镜像进共享内核。RPC 会话（`mode="rpc"`，没有 TUI footer）同样不向 store 发布，但会镜像其内核渲染状态（`session_start` → `idle`、`agent_start` → `gen`、`agent_settled` → `done`、`session_shutdown` → `idle`），供 pi-web 状态栏发布器渲染相同状态。
- 发布流程：`session_start` 激活、打开存储并发布；`agent_start`/`before_provider_request` 把记录状态置为 `gen`；`agent_settled` 置为 `done`；收到 `pi-focus` 的任意强聚焦证据（focus-in，见 pi-focus）时把 `done` 变回 `idle`；每次变化同时把生效状态镜像进渲染内核（停用时重置为 `idle`）并发布 `renderState`。子代理忙态翻转也会立刻发布（`setSubagentBusy` → `publishState`），让 store 记录跟着图标一起变。`message_end` 会重新计算 `usage`/`context` 并安排一次 200 ms 去抖的发布，子代理跟踪变化同理。`session_shutdown` 删除记录并停止 tmux sink。
- 当窗口中最后一条记录消失时，tmux sink 会回到未改写状态，此时 `@pi_t` 被取消。
- **子代理 waiting**（`subagent-busy.ts`）：本会话还有 in-flight 子代理时，生效状态是 `waiting`。数据源是 pi-subagents 的 `AsyncStatus` 文件（`<tmp>/pi-subagents-<scope>/async-subagent-runs/<runId>/status.json`）—— 与侧边栏 tracker 读的是同一批文件，但忙态在这里独立判定而不走 tracker 的记录，因为 tracker 会把运行状态映射成展示词汇（未登记的状态如 `partial` 会回落成 `running`），而图标只能统计真实在跑的任务。计数条件：`state` 为 `queued` 或 `running`（complete/failed/partial/paused/stopped/rejected 一律不算）、`sessionId` 等于本会话文件（fail-closed：拿不到会话文件则一律不算；其它会话的 run 忽略）、`lastUpdate`（无则 `lastActivityAt`，再则 `startedAt`）在 `busyStaleMs` 之内、状态文件本身的 mtime 也在 `busyStaleMs` 之内、且记录了的 `pid` 仍然存活（`process.kill(pid, 0)`）。根目录缺失、run 目录缺失、状态文件损坏或半写都视为「没有在跑」。扫描按 `busyPollMs` 轮询（不在渲染路径上读盘），并额外由 tracker 变化与 `agent_settled` 触发（`agent_settled` 会先重新扫描再发布 `done`，因此子代理已经结束时直接落到 `done`，不会先闪一帧 waiting）；退出侧有 `busyExitDelayMs` linger，顺序型 run 不会闪烁。翻转时通过 `setRenderState` 触发 `subscribeRenderInvalidation` 并同时写记录，footer/卡片随之重绘，最后一个子代理结束后回到主会话状态（通常是 `done`，若焦点已清过 done 则是 `idle`）。没有子代理也没有数据源时，行为与之前完全一致。
- 焦点只来自独立的 `pi-focus` 扩展，通过 `pi-focus:change` 事件（`{ focused }`）传递，由 pi-status 转成 `setRenderFocus()`。
- 在 tmux 中如依赖焦点状态，请设置 `set -g focus-events on`。
- 改完配置后执行 `/pi-status reload`，改完代码后执行 `/reload`。
