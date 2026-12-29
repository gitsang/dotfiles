# pi-orchestrate

把主 agent 变成**调度器（dispatcher）**的 pi 扩展。

```
/pi-orchestrate         # 看当前状态与配置
/pi-orchestrate on      # 开启：默认派 subagent 干活
/pi-orchestrate off     # 关闭（仅本会话）
/pi-orchestrate swarm   # 开启 + 大幅提高并行扇出（同一套规则 + 预算/tempo 增量块）
```

- **默认模式可配**：每个会话开始时按 `config.json` 的 `mode`（`off` / `on` / `swarm`，默认 `off`）启动；
  `/pi-orchestrate on|off|swarm` 只覆盖**当前会话**，不写回 `config.json`，新开/恢复会话又回到 config 默认值。
  `/pi-orchestrate status` 会标明当前模式来自 `config` 还是 `session override`。
- 只有**提示词注入**，不摘工具、不拦 `tool_call`（除了下面 worktree 路径改写那一层）。
- 状态栏常驻：向 pi 发布 `orchestrate` 状态的原始值 `orchestrate:on` / `orchestrate:swarm`（`off` 时不发布）。
  `pi-status` / `pi-statusline` 里有一个 `ext-status` 模块（key `orchestrate`）把它渲染成 `⚙ on`（黄）/ `⚙ swarm`（洋红）
  显示在 footer 第二行右侧（`branch` 右边，priority 90），见 `../pi-status/config.json` 的 `render.modules.orchestrate`；
  改配置后 `/pi-status reload` 或 `/reload`。

## 注入方式

`before_agent_start` 里写 `event.systemPromptOptions.sections.orchestrate`（`off` 时 `delete`）。
pi 只 diff 变化的 section 做一次小 patch，不烧整个 prompt cache；而 `sections` 渲染在 `<cwd>`
之后，`@tintinweb/pi-subagents` 继承父提示词时在 `<cwd>` 处截断 ⇒ **子代理不会继承这些规则**，
扩展也会在子代理会话里跳过注入（`PI_SUBAGENT_CHILD=1`，或 `ctx.mode === "print" && !ctx.hasUI`
且 session header 有 `parentSession`）。

## 注入的提示词（见 `prompts.ts`）

- **主 agent 只做四件事**（提示词里以「What is yours」列出）：和用户对话、管理 subagent（用本机装上的
  **任何能派发子 agent 的工具**：launch / continue / redirect / stop / 读回结果，括号里是本机
  `@tintinweb/pi-subagents` 的示例名 `Agent`/`resume`/`steer_subagent`/`get_subagent_result`）、写文字并
  评判报告（prose：计划、每条 brief、综合、最终报告，**不是文件**；以及读回并评判 subagent 的报告）、
  维护任务列表（用本机**任何提供 todo/task list 的工具**：每个工作项一个 task，随派发/回收更新状态，
  每一波之前和汇报之前读回；括号里是本机 `@tintinweb/pi-tasks` 的示例名
  `TaskCreate`/`TaskUpdate`/`TaskList`/`TaskGet`；「How you work」第 8 条要求汇报时任务列表与报告状态
  一致）。**其余一切都交给 subagent：读文件、`grep`/`find`、
  shell 命令、跑测试、commit、诊断、改代码。** 提示词里不再留任何「主 agent 可以自己干活」的口子（没有
  只读上下文例外、没有 `ls`/`git status` 例外、没有任何“顺手自己做”的例外）；想知道仓库里的事就派
  subagent 去查（不知道范围就并行派 1–2 个研究 subagent，brief 里带上现象和已知线索，要求回报
  文件/行号、根因、证据、建议修法）。
- **并行写**：同一波里两个以上写者必须各自 `isolation: "worktree"`；只读研究不需要；worktree 代理
  不能用来评审未提交 diff；分支由集成 subagent 合并，主 agent 不自己 merge。
- **brief 模板**、**验证**（换一个没写代码的新 subagent 验证，不能只信报告）。
- **swarm 增量**：在飞 6–8、按波次、单任务总量 ≤24（`config.json` 可改），并说明成本。

## 配置：`config.json`（同目录，见 `config.example.json`）

| 键 | 默认 | 作用 |
|---|---|---|
| `mode` | `"off"` | 每个会话启动时的默认模式：`"off"` / `"on"` / `"swarm"`（大小写、首尾空白不敏感；其它值告警并回退 `"off"`）。只在 `session_start` 时读取；`/pi-orchestrate on\|off\|swarm` 只在本会话内覆盖，不写回配置 |
| `worktreeRestrain` | `true` | 吸收 `pi-worktree-restrain` 的能力：注入 `.worktrees/<name>` 路径规则（`promptGuidelines`，与模式无关、始终生效）+ `tool_call` 把你写的 `git worktree add <repo 外路径>` 改写到 `<repo>/.worktrees/<name>` 并确保 `.gitignore` 有 `.worktrees/`；`cd`/`pushd`/`git -C` 这类无法判定 cwd 的调用会被 block 并给出原因 |
| `statusBar` | `true` | 状态栏常驻指示 |
| `swarm.inFlight` / `swarm.inFlightMax` / `swarm.totalMax` | `6` / `8` / `24` | swarm 预算头与提示词数字（`inFlight……inFlightMax` 会渲染成 `6-8`）。pi 后台并发池默认 10，超出只会排队；>25 个排程会触发 `⚠ Large workflow` 警告 |

配置在 `session_start` 时读取；改了 config 后 `/reload` 或新开会话生效。

## 与 `pi-worktree-restrain` 的关系

本扩展已包含它的两层能力（规则去重：`promptGuidelines` 里已有 `.worktrees` 就不再重复注入；
`tool_call` 改写是幂等的）。因此可以删掉 `~/.pi/agent/extensions/pi-worktree-restrain/`；
若两个都留着也不会重复发规则或冲突，只是各跑一次 git 检查。

## 其他注意

- **提示词不绑定插件**：subagent 派发只要求「任何能派发子 agent 的工具」，进度只要求「任何提供
  todo/task list 的工具」；括号里的 `Agent`/`resume`/`steer_subagent`/`get_subagent_result` 与
  `TaskCreate`/`TaskUpdate`/`TaskList`/`TaskGet` 只是本机 `@tintinweb/pi-subagents` / `@tintinweb/pi-tasks`
  的示例工具名。卸掉对应插件后这些要求本身依然成立：条目写成条件句（`if the install gives you …`），
  条件不成立时那条要求自然跳过。注意扩展不做运行时工具探测，所以括号里的示例工具名**仍会照原样渲染**，
  它们只是示例，不代表本机装了这个插件。
- 不与 `@tintinweb/pi-subagents` 竞争：不注册 `Workflow`/`SubagentWorkflow` 工具；节名用
  `orchestrate`（`sections.swarm` 被 `pi-swarm-board` 占用）。
- 扩展命令 `/pi-orchestrate` 不再与 prompt 模板 `$PI_CODING_AGENT_DIR/prompts/orchestrate.md` 同名，因此不会遮蔽它。
- 命令在流式期间执行时，注入的 section 已建好 → 提示词从**下一条消息**开始生效。
- 没有硬限制（只有提示词）：主 agent 依然能调 `edit`/`write`/`bash`/`read`，只是在提示词里
  **不允许**它自己干活（只允许和用户对话、管 subagent、写文字、维护任务列表）；需要 code 级硬保证时再说
  （`selectedTools` 摘工具 / `tool_call` block）。
