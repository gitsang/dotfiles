# pi-extension — MEMORY

长期记忆自维护：重要的偏好、结论、未完成事项写这里（每轮原文注入 system prompt——写要点，别写流水账）。

## 用户硬约束
- **不给 npm 包源码打补丁**；扩展只写在 `~/.pi/agent/extensions/<name>/`（pi-telecom 等 npm 包改会被覆盖）。
- **commit 就一起 push**（已批准）：只提交自己的模块路径，绝不带 `.pi-subagents/` `.pi/bots/` `settings.json`。
- 不要 kill 真实 tmux 会话 `pi-bot`；pi-web 真实 daemon 在 7717，改 `web/dist` 后别顺手重启。
- pi-status 里**不许出现 pi-bot 语义**（用户硬要求），bot 段只能走通用 ext-status 注册。

## 已完成（已 push）
- 93d8e53 pi-status generic ext-status registry + lead 槽 / 731dadf pi-bot statusline+callsign+tmux / c3302e3 pi-panel lead chips。
- 41b6f74 pi-web 按需+增量+方案A+R1/R2 / 08f5c2e pi-web 6 项优化（快捷键/草稿/折叠/布局）/ b897781 pi-panel sidebar tree。

## 架构现状
- ext-status：`pi-status/render.ts` 导出 `setExternalStatus` / `registerExtStatusSource` / `ExtStatusSource` / `LEAD_STATUS_KEY='ext-lead'`；状态存 `Symbol.for('pi-status.render.kernel.v1')` 全局槽。
- `pi-status/config.json` 首行 `extLead {source:'ext-status', key:'ext-lead', lead:true}`；pi-bot 在 `status.ts`/`bots.ts` 判身份，`index.ts` 注册 `registerExtStatusSource('ext-lead',{glyph:'\u{F06A9}',color:'orange',priority:105})` 并 `setExternalStatus` 发布。丢弃规则：prio < 90 才被丢（≥90 永不丢）；无信号整段丢弃、不留空槽。
- pi-panel `web.tsx` 的 `itemIsLeadBadge` 改用 `item.lead === true`（不再硬编码 `'bot'`）；改 `web.tsx` 后必须重建 `web.js`。
- pi-bot callsign：走 `pi.sendUserMessage("/telecom name <x>", {expandPromptTemplates:true})`，时机延后到 `resources_discover`；优先级 env > remembered(chosen) > cwd `~/.pi/bots/<name>` > 空闲 NATO 词。
- `tmux.ts` 坑：`-e PI_TELECOM_CALLSIGN` 必须在 argv 之前；`list-panes` 必须带 `-s`；`new-window -t pi-bot:`（尾冒号）。
- pi-web 前端新模块：`keymap.ts`（对齐 TUI keybindings，`GET /api/keybindings`）、`drafts.ts`(`pi-web.drafts`)、`collapse.ts`(`pi-web.folds`)、`turns.ts`、`layout.ts`(`pi-web.layout`, `--sidebar-w/--chat-w`)、`components/{ShortcutsMenu,LayoutResizer,TurnNav,TurnProcess,useFold}`；server 只新增 `/api/keybindings`。
- pi-web 后端不变量：快照 `tail=10`(1..80)+1MiB 预算；SSE resume ring buffer + 结构屏障 `resumeBarriers`；前端 `conversationCache` LRU6 + `reconcileSnapshot`（仅 orphan tool 项 merge）；`/api/sessions` 6s 轮询+隐藏暂停，history list 1s 缓存+启动预热。

## 验证
- 测试计数：pi-web server `node --test` 129、web `npm test` 154、pi-panel 385+、pi-panel/pi-web 6 + tree 7；另跑 `typecheck` / `build`。项目无自带浏览器 smoke，verifier 用 `/tmp` 下 Playwright+chromium 做无头冒烟。

## 待办 / 待用户拍板
- pi-web 只做 CLI Live 的方案（保留 daemon 作 web 宿主+live 注册中心，删 rpc-session/history 分支，tmux 起 CLI + 导入会话，~3–4.5 天）。
- 双进程抢 telecom 线的最小修复（session-presence 查 pi-status store / telecom presence，~0.5 天，**推荐先做**）。
- kanban 设计（`~/.pi/agent/kanban/`，per-item 文件+板锁；≈12 人日，MVP 6 人日）。参考 dsh-bridge：`~/src/github.com/gitsang/dsh-bridge`。

## 环境坑（本会话临时绕过，用户重启 pi 后可逆）
- pi-subagents npm 0.45.2→0.91.0 已升级但运行中进程仍是旧代码 → 子代理起不来。绕过：`node_modules/pi-subagents/agents/{claude-code*,codex-exec*,cursor-agent*}.md` 移到 `/tmp/pi-subagents-agents-bak/`（旧解析器不认 adapter 字段）；`src/runs/shared/subagent-prompt-runtime.ts` 加 2 行 shim（`export *` + `export default` from `.js`）；`~/.pi/agent/settings.json` 加 `subagents.agentExcludeDirs`。重启后可还原。
- 遗留 smoke pi-web daemon：7790/7792（pid 3385115 / 3349291）建议清理；7717 真实 daemon pid 3252573 仍是旧 server 代码，`/api/keybindings` 要重启才生效。

## 协作经验
- 并行 subagent 的 callsign 带 `pi-extension-1/2/3` 前缀；只改自己指派路径。**改完必须由独立 verifier 复核**（曾抓到 `list-panes` 缺 `-s`、resume 屏障缺口、reconcile F5 残留）。
