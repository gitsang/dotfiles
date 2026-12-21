# pi-focus

pi 扩展中唯一的焦点上报者。

- 通过 `pi-focus:change` 广播 `{ focused: boolean }`。
- 聚焦是证据驱动的。强证据（人类正在操作这个 pane）：
  - 送达本 pane stdin 的键盘 / 粘贴 / 鼠标输入（终端自动应答——设备属性、光标位置报告、颜色报告——会被过滤掉）
  - 交互式提交的 prompt（`input` 且 `source` 为 `interactive`）或 `!` 命令（`user_bash`）
  - TUI 模式下启用 `ESC[?1004h`，收到 DEC 1004 `ESC[I`（focus-in）
- 每条聚焦证据都会重新广播（即使当前已是 focused），让订阅者能响应每一次“用户在场”的信号（例如清除 `done` 状态）。
- 失焦只由 DEC 1004 的 `ESC[O` 判定。tmux pane/window 状态刻意不作为证据（其他 client、脚本等也会改变它）。
- 其他扩展（如 pi-statusline、pi-status）订阅该事件；请勿自行启用或消费 DEC 1004。

## 使用

- `/pi-focus` — 查看监听器状态。

在 tmux 中，需要 `set -g focus-events on`，焦点切换才会被转发。

无需配置。
