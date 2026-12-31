# pi-extension — MEMORY

长期记忆自维护：重要的偏好、结论、未完成事项写这里（每轮原文注入 system prompt——写要点，别写流水账）。

## 用户硬约束
- **7717 daemon 重启已授权**：pi-web 需要重启时（新 server 代码生效）自行判断时机 `kill -TERM <pid>` + `cd /home/sang && pi-web start -d --no-open`，不必请示；每次重启后冒烟（health/新 pid、plugins、新路由、web.js 与磁盘、日志、tmux 未动）并在回报写新 pid + 结果；不 kill 活着的 pi 会话、不动 tmux/真实数据。当前 pid 见下方。
- **不给 npm 包源码打补丁**（用户硬决定，2026-12）：node_modules 里的包一律不 patch/shim，旧 pi 会话有问题自己 `/reload`；扩展只写在 `~/.pi/agent/extensions/<name>/`。
- **commit 就一起 push**（已批准）：只提交自己的模块路径，绝不带 `.pi-subagents/` `.pi/bots/` `settings.json`。
- **worktree**：同仓库并行写者要隔离；但 pi-web/web 的 node_modules 是 gitignored（worktree 缺依赖），同目录并行要串行或 managed worktree；`.worktrees/` 未在 .gitignore。
- **subagent brief 里不要用反引号**（workflow/script 脚本会被反引号截断报 SyntaxError）；用「」或普通引号。
- pi-web：**只有 Close Session 一个操作，不要 Disconnect 概念**（CLI Live only 下）。
- pi-panel 侧栏：带 lead 标志（通用 `lead: true`，不硬编码 bot 名）的条目置顶 `Bots` 分组 + 分隔线（终端与 web 两条路径，`pi-panel/lead.ts` 共享）。
- 用户要求：派完 subagent 别 sleep 轮询/别一直等，直接结束回合等唤醒。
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
- pi-web 前端新模块：`keymap.ts`、`drafts.ts`(`pi-web.drafts`)、`collapse.ts`(`pi-web.folds`, 绝对 open 语义，无需迁移；turn/tool/custom/thinking key；MAX_FOLDS_PER_SESSION 400)、`turns.ts`（`isTurnRunning`/`turnFold*`）、`layout.ts`、`queue.ts`、`settings.ts`、`theme.ts`、`components/{SettingsDialog,SettingsRow,LayoutResizer,TurnNav,TurnProcess,ToolCard,MessageItems,useFold}`；server 新增 `/api/keybindings`。
- pi-web 默认折叠（4b98433）：TurnProcess/ToolCard/CustomMessage(含 bash) 默认折叠（进行中轮次默认展开，idle 后自动折叠，用户点过 pinned）；assistant 最终回复/用户消息/流式正文不折；折叠态不发 `/full`；`truncated` chip 在折叠头；自定义长 custom_message 仍全量传输（server 不截，前端折叠+不挂载 body 缓解）。
- pi-web telecom 轮次（e2ceabd）：pi 把 telecom 注入记为 `custom_message`（customType telecom-message/ask/reply 等，display:true）非 role:user；`turns.ts` 新增 `TURN_OPENER_CUSTOM_TYPES={telecom-message,telecom-ask,telecom-reply}`/`isInjectedTurnOpener`/`turnSettled`（跳过 custom/compaction，最后工作项须是 answer 且非 `stopReason==="toolUse"` commentary）+ `Turn.opener`；settled 后 wake 类 telecom 开新轮（key `turn:<openerItemId>`；user/lead key 不变），opener 不进 items（不折不计 step、正文永可见、标签 Telecom）；连续 telecom 合并；运行中/passive/非 wake 不切；entries/stream/collapse/server 未改；已知：live vs snapshot opener id 差异 → fold key 首次 snapshot 改名一次；非 wake idle 注入可能无 answer 轮。
- pi-status waiting（cc58afa）：`state` 字面值仍 idle|gen|done；派生 `renderState?: idle|gen|waiting|done`（`aggregate.ts effectiveRecordState` / `RENDER_STATE_PRIORITY gen<waiting<done<idle`）；waiting = 主 turn 非 gen 且本会话有 queued/running subagent（poll 1000ms + tracker/agent_settled 事件 refresh + 1200ms exit linger）；TUI `piState.valueMap.waiting` 8 帧单点 braille + `color.map.waiting="purple"`(#9d7cd8)；pi-panel web `.state-waiting` 虚线紫环 `--purple` 1.2s + sr-only + `N waiting` chip；tmux 侧栏页头 `· W waiting` + 排序 effective；tmux `@pi_t` 仍按主 state（非目标）；用户级 piState 覆盖需自补 waiting 键。
- kanban（d455dcc/52f7e9e/9081006/e0fe979）：close 复用 `archived`（UI 文案 Close/Closed/Reopen）；delete = `deleteItem` 锁内清 parent/links 引用（rev+1+事件）+删 item+两段评论+无条件写回 `nextNumber=max(meta,target+1)`+`delete` 事件；保护 `not-archived` 除非 `force===true`；`EVENT_OPS` 含 delete；`BoardColumnView.closed?`（全局视图无可见项列不带计数）；tool `close/reopen/delete`、`/kanban close|reopen|delete`、`board --closed`、TUI `x/X`(confirm `y`, force+expectedRev)/`C`；web RPC `delete`、`Show closed` 开关（非 BoardFilter）、`+N closed` chip（≤820 34px）、卡片 hover/触屏常显 Close/Reopen/Delete…、`.pi-kanban-modal` 确认框（conflict 用 `current` 刷新快照）、抽屉内联 `role=alert` 确认（Esc 分层 modal→confirm→drawer）、`loadItem not-found` 自动关抽屉+单次 toast、`all-closed` 空态。
- kanban 抽屉 v2（52f7e9e）：GitLab issue 页式 article（大标题/markdown 正文/评论流）+ 232px 属性 rail（≤820 折到正文上方 details）；880(≥1100)/780(821–1099)/100%(≤820)；默认只读展示，点击 inline 编辑（Enter/blur 保存，Esc 取消归还焦点，`editRef` 防双提交，单字段提交相对最新 base 差量）；`parseMarkdown/parseMarkdownInline` 零 import 纯函数→React 元素（无 innerHTML，`safeUrl` 拒 javascript:/data:，O(n) 扫描：游标记忆化 + MD_LINK_TEXT_MAX 512 / MD_LINK_TAIL_MAX 2048）；popover `aria-controls` + sticky foot。
- kanban 移动端（e0fe979）：≤820 `data-kanban-layout=mobile`，桌面保持 92/763/288；单行 toolbar（总 chrome 159px）+ 列 tab 条（aria-current/aria-live/点即滚）；≤640 `x mandatory`+`scroll-snap-stop: always`；触屏禁拖拽→长按 450ms/8px slop **抬手(pointerup)** 开 Move sheet + `swallowLiftClick` capture 一次性吞合成 click（P1 教训：定时器内 setSheet 会被抬手 click 命中 sheet 行）/卡片 `⋮`；Filters bottom sheet 复用 select/chips/Clear + Show closed/New project/refresh；移动抽屉 fixed 全屏 + `.pi-kanban-detail-meta` 变固定底栏（Close/Reopen/Delete… 44px）；评论框 16px/正文 15.5/评论 15/标题 19；`--app-h`+`html.keyboard-open`（宿主 pi-web `viewport.ts` 真有）；rail 铅笔 44×44；`ui.ts` 纯函数 `MOBILE_LAYOUT_BREAKPOINT_PX/isMobileLayout/columnIndexFromScroll/columnScrollLeft/columnPositionLabel/moveTargets`；P3 move 后焦点交目标列 tab ~71%（文档已知限制）。
- pi-web 后端不变量：快照 `tail=10`(1..80)+1MiB 预算；SSE resume ring buffer + 结构屏障 `resumeBarriers`；前端 `conversationCache` LRU6 + `reconcileSnapshot`（仅 orphan tool 项 merge）；`/api/sessions` 6s 轮询+隐藏暂停，history list 1s 缓存+启动预热。

## 验证
- 测试计数（2026-12-31）：pi-web server 164 / 根 76 / web 261、pi-panel 786（781 pass/5 skip；其中 pi-web/kanban 104）、pi-panel/pi-web 26、pi-status 238、pi-statusline 43+5、pi-bot 57、pi-orchestrate 16；另跑 `typecheck` / `build`。verifier 用 `/tmp` 下 Playwright+chromium 做无头冒烟（隔离端口+临时 data，不碰 7717）。pi-web dist 最新：`index-CzhoBbMh.js`(458.51kB) + `index-WnRMP9sC.css`(49.74kB，gitignored、磁盘交付)。
- 构建：改 `pi-panel/pi-web/kanban/web.tsx` 后重建：`cd ~/.pi/agent/extensions/pi-panel && node ~/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs pi-web/kanban`（cwd=pi-panel 保证注释路径一致）；改 `pi-panel/pi-web/web.tsx` 同理 `... build-plugin-web.mjs pi-web`（→49625B）；改 `pi-web/web/src` 后 `cd pi-web/web && npm test && npm run typecheck && npm run build`（dist 被 gitignore，但 7717 直接服务磁盘 dist，`index.html` no-store 刷新即生效，无需重启 daemon）。pi-panel 插件 web.js 也从磁盘按请求读（改完刷新即生效），但 `pi-panel/pi-web/{server,tree,rpc}.ts` 改动需重启 7717 daemon。
- 真实 7717 daemon：pid **2947436**（2026-12-31 04:12 重启，加载了 pi-status waiting + kanban close/delete RPC；启动方式 `cd /home/sang && pi-web start -d --no-open`；data-dir `/home/sang/.pi/agent/pi-web`；log `/home/sang/.pi/agent/pi-web/pi-web.log`；UDS `/run/user/1001/pi-web/agent.sock`；auth passwordRequired，冒烟用 server.json passwordHash 派生 HMAC cookie，不打印明文）。重启流程：先 `ss/ps/pi-web status` 核对、`kill -TERM <pid>`、`pi-web start -d --no-open`、`/api/health` 确认新 pid、冒烟（health/plugins/keybindings/RPC/日志/tmux 未动）。
- 运行中 pi 会话需 `/reload` 才加载新扩展代码（pi-status/pi-panel/pi-bot 等）；tmux 侧栏 `/pi-panel:sidebar reload`。真实 kanban 数据中目前 0 个 archived 项（closed 正向分支靠单测/harness）。
- pi-web #7（已做）：live `message_end` 走方案 A（只切 toolResult.content/details + bashExecution.output，assistant 不截；marker 为兄弟字段；bounded fallback 32条/8MiB）；队列由扩展镜像（pi 1.12.0 不暴露 queue_update 给扩展）发同形 `queue` 事件 + `snapshot.queue`，Composer 上方 strip。
- 主题：`pi-web.theme` auto|dark|light；`:root[data-theme=light]` token 块；插件用 host var 无 fallback；设置唯一入口 = sidebar footer 齿轮 + Ctrl+,（SettingsDialog 三组）。

## 待办 / 待用户拍板
- （本批全部交付完，main 最新 e0fe979；待用户新需求）。
- 已知非阻塞 / 可选：pi-web 长 custom_message 仍全量传输（未做 server 侧 32KB 截断，前端折叠+不挂载 body 缓解）；残留 pending tool 的轮次保持展开直到手动折叠；kanban 无右键菜单；嵌套 `<button>` 在 role=button 卡片内；sheet/抽屉无 focus trap；全局视图 all-closed 无计数；store `linkItems` 仍允许指向已删编号（工具侧校验）；move 后焦点交 tab ~71%；SettingsDialog 桌面固定 600 高留白等 cosmetic。
- tmux `@pi_t` 不含 waiting（非目标）；运行中会话 `/reload` 后 waiting 才会真实出现在 TUI/tmux 卡片。

## 在途（2026-12-31 11:40，等用户 `/reload`，未提交）
- **kanban 大改（看板 #26）**：阶段 1 内核+迁移（`kanban/{model,store,query,projects,migrate}.ts` + tests，140）、阶段 2 tool/命令/CLI/TUI + F1–F6/F8 修复（surfaces 213；`README(.zh-cn)` kanban 段）、阶段 3 Web（`pi-panel/pi-web/kanban/{rpc,ui,web.tsx,web.js,README}`，124 tests；web.js 259,721B）全部在工作区未 commit。pi-panel 全量 885（880 pass/5 skip）、pi-panel/pi-web 156、宿主 267。
- **verifier 结论**：浏览器 headless PASS（35 截图在 `/tmp/kbverify/shots/`，明/暗×1440/800/390；无 P0/P1；P3：亮色 amber scoped 4.489:1、移动 7 列 Move sheet 需滚 28px、拖拽只看 x 既有、Closed→state reopen note 未 toast、new-item Escape no-op 既有、桌面卡快捷 18px）；代码/逻辑 verifier **FAIL** 仅因 **M1**：web `ui.ts` 镜像漏 F6 同步（`withScopedLabel` scope 大小写敏感且不归一 `state::*`；`statusOfLabels` 缺 `.toLowerCase()`；15 条漂移；修 ~3 行 + 扩镜像测试样本；另建议 `rpc.ts isDoneList` 大小写宽容、global `+N closed` 文案、README 未注册 board 不迁移/未知字段丢失）。其余 F1–F6/F8、RPC/SSE、隔离端到端、迁移备份/幂等/锁/坏文件、真实库哈希不变全部通过。
- **shadcn 重写**（用户指令）：preset `b1D0dv72` 可拿到（decode = mira/neutral/lucide/inter/radius default；**preset 不带 base，CLI 默认 Base UI；用 `--base radix` → `style: radix-mira` + `radix-ui@^1.10.1`**，theme 字节相同；已回报 admin）。方案：Tailwind v4 `@tailwindcss/vite`，`@custom-variant dark (&:where([data-theme="dark"] *, [data-theme="dark"]))` 保留 `data-theme`，`@theme inline` 桥接 shadcn token 到 pi-web 现有变量（`--color-primary: var(--accent)`、`--color-accent: var(--bg-hover)`），`shadcn init` 会污染已有 `:root`（写灰 `--accent`）必须删掉换桥接；`ui/sonner.tsx` 去 next-themes；插件继续自绘 CSS 用宿主变量（A 方案）；~247/267 纯逻辑测试不动，~20 个 CSS/源码断言改语义断言；Phase 0 基础设施 → 1 包装层 → 2 逐页（含 Import 文件树）→ 3 清理 → 4 插件视觉对齐。报告 `/home/sang/.pi/agent/sessions/--home-sang-.pi-bots-pi-extension--/subagent-artifacts/3fe31837-…_worker_output.md`（499 行）；探针 `/tmp/shadcn-probe`。
- **Import 文件树视图**（用户指令）：设计报告 `bfd94ae2-…_worker_output.md`（411 行）；计划在 shadcn 版 ImportDialog 上一起落（等 shadcn 基础）。
- **7717 daemon**：pid **2262049**（11:06 重启，已含 pi-focus web focus 路由；`/api/sessions/:id/focus` 404/405/401 冒烟通过）。重启授权已下放自行判断。

## 环境坑（已在 admin 处收尾，本会话旧的临时绕过已废）
- 已无 node_modules patch/shim；pi-subagents 0.91 已正常。
- 遗留 smoke daemon 7790/7792 已清；7717 当前 pid 3471172。
- `/tmp` 验证资产已按 admin 指示清理（含 `/tmp/kanban-ui-harness`、`/tmp/piweb-*`、截图/验证目录，~280MB）；需要重做冒烟时重新搭（chromium 仍在 `/home/sang/.cache/ms-playwright/chromium-1217/chrome-linux64/chrome`；playwright npm 包在 `~/.pi/agent/extensions/pi-web/web/node_modules` 或重新安装）。

## 协作经验
- 并行 subagent 的 callsign 带 `pi-extension-1/2/3` 前缀；只改自己指派路径。**改完必须由独立 verifier 复核**（曾抓到 `list-panes` 缺 `-s`、resume 屏障缺口、reconcile F5 残留）。


## 2026-12-31 12:40 状态
- kanban 大改已 push **6d2abe9**（29 文件；看板 #26 done）；真实 store 已迁移（backup `~/.pi/agent/kanban/backups/pre-migrate-1798691987808/`，67 items/12 archived，state::* 镜像一致）；7717 重启为 pid **2947436**（加载 kanban RPC），冒烟通过，新 `rpc/board` payload 正常；实盘当前 done 50/todo 14/doing 3。
- shadcn Phase 0 worker 在跑（`pi-web/web`：tailwind v4 + `shadcn init --base radix --preset b1D0dv72` → radix-mira + radix-ui，`@custom-variant dark` 认 data-theme，`@theme inline` 桥接现有变量，26 组件，sonner 去 next-themes，TooltipProvider；暂不迁移页面）。
- 待做：shadcn Phase 1 包装层 → Phase 2 逐页迁移（含 Import 文件树视图，设计报告 bfd94ae2）→ Phase 3 清理/文档/截图 → 插件视觉对齐；运行中 pi 会话 `/reload` + tmux `/pi-panel:sidebar reload` 待做。

## 2026-12-31 15:40 状态（shadcn 重写进度）
- 已 push：`55b0cd1` Phase 0（tailwind v4 + shadcn `--base radix --preset b1D0dv72` → radix-mira + token 桥接）、`bdb5dd0` Phase 1（kit 层/icons→lucide/sonner 桥/关键按钮接线）、`e4a7127` Phase 2a（shell: Sidebar/Header/Menu→Radix Popover/Login/MainView/RightPanel/App + Escape shield `[role=menu]`）、`6298ca4` Phase 2b（Composer + ChatView 家族；`@layer base` 修 unlayered reset 压过 Tailwind text-*；`.chip` 曾误删后恢复）、`02deec2` Phase 2c-1（Settings*/StartCli→AppDialog+kit/Tabs、LayoutResizer 视觉、Icons.tsx 删、旧 btn/toast/chip/settings CSS 删；S1 tooltip 改 hover-only 受控 + DialogEscapeProvider 转发；dialog z 70；opener 渲染期捕获修 autoFocus）。
- 测试：宿主 310；pi-status 247、pi-panel 888（883 pass/5 skip）、pi-panel/pi-web 159、kanban 125。dist 当前 `index-DyVOGHpi.js` 688,445B / `index-BEHlj1VS.css` 122,447B（7717 pid 2947436 未重启）。
- 9640 标题同步 bug 已修 push `1ff8889`（pi-status `session_info_changed` handler + `pi-panel/pi-web/{tree.ts cardTitle, web.tsx, web.js 49973B}`；无需重启 daemon，会话 `/reload` + 浏览器刷新）。
- 剩余：Phase 2c-2（ImportDialog 迁 shadcn + Import 文件树视图，设计报告 bfd94ae2；删 `.modal-*/.import-*/.text-input/.badge*`）→ Phase 3（styles.css 收敛/文档 README+PIWEB_PLUGIN_SPEC+docs/FLOW/截图矩阵 明暗×1440/800/390/`.surface*` 残留/插件视觉对齐/最终 verifier）。
