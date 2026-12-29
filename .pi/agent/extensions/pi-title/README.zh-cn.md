# pi-title

自动为 pi 会话生成简短标题。

- 首次用户输入后自动生成标题（`onFirstTurn`）。
- 压缩后根据摘要重新生成（`onCompact`）。
- 可每 N 轮刷新一次（`refreshEveryTurns`，0 表示关闭）。
- 标题上下文会包含每轮 agent 的最终输出（`includeAssistantOutput`，默认开启）。
- 支持标题语言 `auto` / `zh` / `en`，并可同步到终端标题。

## 使用

只有一个命令：`/pi-title`。

- `/pi-title` — 查看当前标题、自动生成开关与配置快照。
- `/pi-title auto` — 查看 auto 开关状态（同状态输出）。
- `/pi-title auto on` / `/pi-title auto off` — 启用/禁用本次会话自动标题。
- `/pi-title gen` — 立即生成/刷新标题。
- `/pi-title set "我的标题"` — 直接设置会话标题（同时会禁用本次会话的自动生成，避免后续轮次或压缩覆盖手动标题；用 `/pi-title auto on` 重新启用）。

## 配置

读取本扩展目录下的 `config.json`；项目级覆盖：`<cwd>/.pi/pi-title.json`（仅受信任项目）。所有字段见 `config.example.json`（`model`、`onFirstTurn`、`onCompact`、`refreshEveryTurns`、`maxTitleLength`、`language`、`setTerminalTitle`、`includeAssistantOutput`）。

`maxTitleLength` 按终端显示列数计算：CJK/全角/宽字符计 2 列，组合标记计 0 列，普通字符计 1 列。

思考型模型（Qwen3、DeepSeek 等）已做处理：生成标题时会要求 provider 关闭 thinking（仅当 `models.json` 中该模型配置了对应的 `compat.thinkingFormat` 才生效，例如 vLLM + Qwen 用 `"qwen-chat-template"`）、使用 512 token 预算防止思考阶段把响应截断、并剥离回答中内联的 `<thinking>`/`<reasoning>` 文本。
