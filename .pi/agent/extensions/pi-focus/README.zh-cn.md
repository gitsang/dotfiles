# pi-focus

pi 扩展中唯一的焦点上报者。

- 通过 `pi-focus:change` 广播 `{ focused: boolean }`。
- 聚焦是证据驱动的，来自两个相互独立、按 OR 合成的来源（`focused = terminal || web`）：
  - **终端证据** —— 人类正在操作这个 pane 的强证据：
    - 送达本 pane stdin 的键盘 / 粘贴 / 鼠标输入（终端自动应答——设备属性、光标位置报告、颜色报告——会被过滤掉）
    - 交互式提交的 prompt（`input` 且 `source` 为 `interactive`）或 `!` 命令（`user_bash`）
    - TUI 模式下启用 `ESC[?1004h`，收到 DEC 1004 `ESC[I`（focus-in）
  - **web 证据** —— 用户在 pi-web 浏览器界面里正在看这个会话。pi-web 扩展消费 daemon 的 `web_focus` 通知，并在 `pi-focus:web` 通道上转发：
    ```
    channel: "pi-focus:web"
    payload: { focused: boolean, sessionId?: string }
    ```
    本扩展未激活（非 TUI `session_start`）、`focused` 不是 boolean、或 payload 与本会话都有 id 且不相等时，web 证据被忽略。它不会改动终端 TUI 的焦点状态。
- 每条聚焦证据都会重新广播（即使当前已是 focused），让订阅者能响应每一次“用户在场”的信号（例如清除 `done` 状态）。两个来源都是这个语义：在浏览器里再次点击同一个会话也算一次注意力。
- 失焦只清除对应来源：DEC 1004 的 `ESC[O` 清终端证据，web 的 `{ focused: false }` 清 web 证据。另一来源仍报聚焦时，合成状态保持聚焦且不广播任何事件。tmux pane/window 状态刻意不作为证据（其他 client、脚本等也会改变它）。
- 其他扩展（如 pi-statusline、pi-status）订阅 `pi-focus:change`；请勿自行启用或消费 DEC 1004。

## web 证据由谁上报

只有真实的浏览器手势才算：点击侧栏会话、插件的 `ctx.host.openSession`、导入对话框里 live 会话行的 **Open** 按钮、发送消息。页面加载时自动恢复选中、6s 会话轮询、SSE 重连，以及程序化选中（handoff 跟随、Start CLI、import、resume-into、`/new`）都**不算**。路由、daemon 侧去重窗口与完整触发规则表见 [`../pi-web/WEB_PROTOCOL.md`](../pi-web/WEB_PROTOCOL.md)（`### Web focus`），通知帧本身见 [`../pi-web/PROTOCOL.md`](../pi-web/PROTOCOL.md)（`### Notifications`）。

## 已知限制

- **关页面 / 切 tab / 刷新不发 blur**：浏览器从不上报“我离开了”。残留的 `webFocused: true` 无害 —— 只是让该会话的合成状态保持聚焦（不变灰；下一次 `agent_settled` 仍会正常置 `done`，不阻止任何状态流转）。一旦用户聚焦别的会话，或该 pi 会话重启，状态自然清掉。
- **所有浏览器 tab/client 共用一个指针**：pi-web daemon 只记一个“web 当前会话”（只有一个真人），最后交互为准；两个 tab 看两个会话不会各自有焦点状态。
- **500 ms 去重窗口**（daemon 侧 `WEB_FOCUS_DEDUPE_MS`）：同会话在窗口内重复上报只算一次，所以双击只计一次。边界情况：某个 pi 在某会话上次 web 聚焦后 500 ms 内 reload/重连，下一次点击可能被去重而没被新实例看到 —— 无害（会话仍保持聚焦；超过窗口的下一次点击会再次清 `done`）。
- web 聚焦必须来自同一个 pi 进程：没加载 pi-web 扩展的会话永远不会收到 web 证据（终端证据不受影响）。

## 使用

- `/pi-focus` — 查看监听器状态（`active`、合成 `focused`、`terminal` 与 `web` 两行证据、广播通道，以及 tmux 提示）。

在 tmux 中，需要 `set -g focus-events on`，焦点切换才会被转发。

无需配置。
