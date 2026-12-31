# admin — MEMORY

长期记忆由你自己维护：把重要的偏好、结论、未完成事项写在这里。
（pi-bot 每轮都会把本文件原文注入 system prompt——写要点，别写流水账。）

## 用户偏好 / 约定
- 我（admin）负责派活与协调；匹配的 bot 是 `pi-extension`（pi 扩展开发：pi-bot / pi-status / pi-panel / pi-web / kanban）。
- pi 扩展改动：**commit 就一起 push**（不 push 才要单独说）。不提交无关文件（`.pi-subagents/`、`settings.json` 等）。
- **不要改 npm 包 / 别人插件的源码**（node_modules 一律不 patch/shim）；谁旧代码谁自己 `/reload`。
- pi-web 方向（用户已拍板）：**只做 CLI Live 模式**（tmux 起 pi CLI，无 tmux 不支持）；删掉 rpc 执行器 + history 浏览；导入会话弹窗只列元数据（不做预览）；无 deprecated/兼容期；Close 只走 `/quit`（无二次确认）；`/api/cli` cwd 默认限 `$HOME` 可配置；**不要 Close Session 与 Disconnect 之分，只留 Close Session**。
- pi-bot 启动在 `~/.pi/bots/<name>` 时要自动把 telecom callsign 设成 `<name>`：走 `/telecom name` 公开命令（不改 pi-telecom 源码），由 pi-bot 在 session_start 决定、resources_discover 派发。
- pi-status 的 bot 段走通用 ext-status 注册 API（pi-status 里不许出现 pi-bot 语义）；渲染 `󰚚` 之类的 nerdfont glyph（用 󰚩 U+F06A9）+ 名字，第一行 title 前。
- **pi-web daemon（7717）重启已授权给 pi-extension 自行判断时机重启**（不需再问用户/问我），每次重启后冒烟并回报新 pid。
- pi-web 前端要**用 shadcn/ui 全部重写**（Tailwind + radix，必须用 `--preset b1D0dv72`），功能不变；按钮尽量图标+Tooltip 不要文字按钮，按钮视觉统一。Import session 要支持文件树视图。
- kanban：`pi-panel:kanban`；存储 `~/.pi/agent/kanban/`；**Project 是用户自定义的逻辑项目（可跨 repo、可新建/删除）**，不是按 cwd/git repo 自动归属、没有 This Project；列默认 doing→todo→planning→idea→done（可自定义）；tmux popup 简版 TUI + web 右 dock。

## 未完成 / 待办（我自己的）
- **等 kanban Project 语义改动（pi-extension 提交）完成后**：
  1. 用 `kanban` 工具按当前所有 agent 的进展创建 projects
  2. 通知所有 agent 去 kanban 上登记任务（todo / doing / done 全登记）
  - 当前活跃 agent 与工作域（2026-12-30）：
    - pi-extension (54de0e5a) — pi 扩展（pi-bot / pi-status / pi-panel / pi-web / kanban）→ 项目「pi-extensions」
    - alpha a0fd9779 — yAuth 文档/yauth-docs（/home/sang/workspaces/yauth）
    - alpha 0181aa5b — yVault（/home/sang/workspaces/yvault：yvault-factory / yvault-factory-apps / yvault-cd）
    - alpha cd2e67b3 — deploy（identity-cd / env-staging redis role 重构）→ 项目「deploy」
    - alpha 809c238f — SCIM 2.0（yauth-manager，feat/scim-2.0）
- 其他仍等用户拍板：yauth-docs 提交/外观/url-baseUrl/62MB 图/yops-doc 23 文档/坏锚点；redis role 14 行删除提交 + sentinel 就绪检查 + env-resilience 错误 key；pi-web R3/R4/queue_update 是否做。
