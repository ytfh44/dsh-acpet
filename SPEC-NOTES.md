# dsh-acpet 协议说明与实测笔记

## 1. 协议范围

- 实现 **ACP v1**：JSON-RPC 2.0 over stdio，NDJSON（一行一个 JSON 对象，UTF-8，不得含内嵌换行）。
- 我方请求 id 一律字符串 `c1..`，避免与使用数字 id 的 agent 冲突；入站请求 id 单独去重。
- 服务端回不同 protocolVersion → **关闭连接并报 `ACP_PROTOCOL_MISMATCH`**，不做半支持。
- 能力语义：`initialize` 中缺省即不支持；未声明却调用 SHOULD 回 `-32601`。
- 所有路径必须绝对；行号 1-based。

## 2. 不变量（测试逐条断言）

1. 每会话同时最多 1 个未完成 prompt；第二个 → `ACP_RUN_CONFLICT`。
2. 等待窗口关闭 ≠ turn 结束：run 保持 `running` 且 run 记录在连接内，迟到的 stopReason 仍会结算。
3. 子会话只能由父会话的 `subagent_update` 公告；未公告先到的 child update → 记 `unannounced-child` 诊断，不猜父会话。
4. `subagent_update` 补丁语义：字段缺省=不变，`null`=清除，值=整体替换；`capabilities` 不合并，空/缺省=什么都不允许。
5. 发 `session/cancel` 后，必须对所有 pending `request_permission` 回 `cancelled` 并 dismiss elicitation。
6. 未知 `sessionUpdate`/`stopReason`/枚举原样保留并展示，不推断。
7. `fs/*` 与 `terminal/create` 的路径必须在会话 root set（cwd + additionalDirectories）内，越界回 `-32602`。
8. 进程退出 → 连接会话标 `disconnected`，pending 请求收尾，run 失败为 `ACP_DISCONNECTED`。
9. 环形缓冲有界，超限显式 `truncated: true`（事件、transcript、终端输出、prompt 内容）。
10. 探测只操作自己创建的 scratch 会话；除 `deep:true` 外绝不发 `session/prompt`。
12. 只读视图（`acp_updates`/`acp_subagents`）只用**已存在**的连接，绝不为读历史而新起进程；连接消失后仍可从 transcript 读取。
13. `acp_answer` 不猜连接：同一 `requestId` 在多个连接上同时 pending 时必须显式 `connectionId`。
14. 权限/elicitation 的等待超时用**带内应答**（cancelled outcome）收尾，不能再补一个 JSON-RPC error 响应——否则同一 id 会有两次响应。
11. 权限覆盖的作用域是 **turn**：`acp_prompt.policy` 在等待窗口关闭后仍生效，直到该 run 结算（`run.onSettled`），否则 turn 后半段会悄悄退回连接默认策略。
15. `Config` 中标记 `.volatile()` 的字段在运行时是 ref（`{get()}`）；所有读取必须经 `host/config.js` 的 `cfg()`，裸读会把 ref 当成永远为真的对象。
16. 配置 UI 只有一条写入路径：settings → configuration editor → profile 的 `cordis.patch.yml`。插件不读改写该文件、不缓存配置值、不建第二份配置。
17. 启动自探测不阻塞 `apply`、串行、默认 `shallow`、先命中缓存再 spawn、可被插件卸载中止；单个 target 失败只进诊断与 `autoProbe` 状态，不抛出。
18. 能力类错误提示只对 `ACP_METHOD_UNSUPPORTED` / `ACP_PROTOCOL_MISMATCH` / `ACP_UNAVAILABLE` / `ACP_SPAWN_FAILED` 追加，只追加一次，且位于消息末尾；`probe.hintOnError:false` 关闭。
19. 探测串行执行（同一 prober 的队列）；探测只关闭**自己打开**的连接，复用别人连接时保留它——否则启动自探测与手动探测会互相踢掉连接。

## 3. 能力判定规则

| 观测 | 判定 |
| --- | --- |
| `-32601` | unsupported |
| `-32000` | auth_required |
| `-32602` | supported（方法存在，参数/取值被拒） |
| `-32002` | supported（方法存在，资源不存在） |
| `-32800` | supported（被取消） |
| 超时 | timeout（**非**能力证据，不计入 mismatch） |
| `-32603`，文本含 unknown method / not implemented | unsupported + quirk |
| `-32603`，文本含 session not found | supported + quirk（应用 -32002） |
| `session/prompt` 非 -32601 错误 | supported（turn 失败≠方法不存在） |

## 4. 实测发现（2026-11-28）

### omp 19.2.1（`~/.bun/bin/omp.exe acp`）

- protocolVersion 1；authMethods `[{id:"agent"}]`（使用 `~/.omp` 已有凭据，agent-handled）。
- 声明：loadSession / list / resume / close / set_config_option / prompt / cancel ✔；**delete ✗、logout ✗**。
- 实测一致：list/load/close/set_mode/set_config_option/prompt ✔。
- **实现怪癖 1**：`session/delete` 未实现，却回 **`-32603 Internal error` + "Unknown ACP ext method: session/delete"`**（应为 `-32601`）。
- **实现怪癖 2**：对不存在的会话 `session/resume` 回 `-32603` + "ACP session not found: …"（应为 `-32002`）。
- deep prompt 可完成（`end_turn`），update 种类：agent_message_chunk、agent_thought_chunk、plan、tool_call/tool_call_update、usage_update、session_info_update、available_commands_update、config_option_update、current_mode_update、user_message_chunk。
- **未观察到任何 `subagent_update` / `session_message`**：omp 不通过 ACP 暴露 subagent。
- 实测该 agent 接活后可能长时间运行（本次 180s 仍 running，含 15 次工具调用），因此 `acp_prompt` 的等待窗口返回 `running` 是正常路径，取消路径已实测。

### opencode 2.4.2（`@opencode/cli` 的 opencode.exe acp）

> 注意：`~/.bun/bin/opencode.exe` 是损坏的 bun shim（"bin executable does not exist on disk"），不可用；真实二进制在 npm 包内。`scripts/probe.mjs` 会 `--version` 验证并自动跳过坏 shim。

- protocolVersion 1；authMethods `[opencode-login]`；`session/new` 返回 `configOptions`（model select + boolean）。
- 声明：load/list/resume/delete/close ✔（比 omp 完整）。
- 实测：list/set_config_option/close/delete/load/resume/prompt ✔；`session/new` 不返回 modes → set_mode `not_applicable`。
- **实现怪癖 3**：对不存在会话的 `session/load` / `session/resume` 回 `-32602`（应为 `-32002`）。
- deep prompt 完成，update 种类：agent_message_chunk、agent_thought_chunk、available_commands_update、config_option_update、usage_update。
- **未观察到 `subagent_update`**：一次浅探测不能证明"永不暴露"，opencode 的 subagent 需要它自己委派时才公告。
- **账号额度**：免费模型 `opencode/seaglass-alpha-free` 已触发 "Free usage limit reached"；其它免费候选（`opencode/deepseek-v4.1-flash-free` 等）同额度；`kilo/*` 需 provider 认证（`-32000`）。因此实机 prompt **turn** 目前无法完成——这是账号/供应商状态，不是协议或客户端缺陷；`test/real` 会以 skip + 原因记录。

## 5. 可执行文件解析与候选回退

- 插件内生产路径用 `ctx.subprocess.resolveExecutable`；独立脚本用 `scripts/resolve-executable.mjs`（优先 `.exe` 再 `.com/.bat/.cmd`，跨 PATH 条目按扩展名优先级扫描）。
- 裸名 `opencode` 在本机不可靠：PATH 先命中 `~/.bun/bin/opencode.exe`（损坏 shim，exit 255 "bin executable does not exist on disk"）或 npm 的 `.cmd` 垫片（直接 spawn 需 shell）。因此 `targets.candidates` 有序回退：连接失败即尝试下一候选，成功项的路径与失败记录写入 `attempts`、能力缓存也按实际解析路径的指纹分开保存。
- 实测（`reports/verify-targets.json`）：omp 裸名可直接启动；opencode 必须回退到 `node_modules/@opencode/cli/bin/opencode.exe` 才成功。

## 6. 配置、UI 与启动自探测（2026-11-28）

- **事实源**：Loader 条目 `dsh-acpet` 的组合 config。bundle 的 `cordis.patch.yml` 是默认层，profile patch 是覆盖层；UI 保存只写覆盖层。
- **可编辑字段**（volatile）：`targets`、`defaultTarget`、`promptWaitMs`、`maxPromptWaitMs`、`probe.defaultDepth`、`probe.autoProbe`、`probe.autoProbeDepth`、`probe.hintOnError`。其余字段是普通配置，改动在下次激活生效。
- **UI 座位**：`plugins.row.config`，key `dsh-acpet#dsh-acpet`；表单用 `ctx.configForms.get('dsh-acpet')`（entry id = row id），保存 = 一次原子 `mutate(pathOps, revision)`；"恢复默认" = 同组路径 `unset`。
- **活更新**：`loader/volatile-update(paths)` 携带精确嵌套路径；`targets` 变化时重算 target 列表，只有 `command/args/candidates/env` 变化（或 target 删除）才关闭既有连接并记 `target-config-changed` 证据；只改 title 不重连。
- **默认回退**：`targets` 为空 → 内置 `omp`/`opencode`；`defaultTarget` 指向已删除 target → 回退首个并记 `default-target-missing`。
- **缓存位置**：`<$DSH_HOME>/dsh-acpet-data/capabilities.json`（profile 级，按构建指纹分键）。旧 per-workspace 目录不再读取。
- **启动探测状态**：`acp_agents` 每 target 的 `autoProbe` 与 `acp_status` 顶层 `autoProbe`；字段含 `state/trigger/at/depth/cached/durationMs/mismatchCount/quirkCount/error`。
- **依赖**：Host 侧唯一运行依赖是 `@deepseek-ai/schemastery`（`Config` 需要）。`link:` 安装不会替被链接包装依赖，必须先在插件目录 `pnpm install`。

20. Kennel 是同一包的**子路径 row**（`dsh-acpet/kennel`）。子路径 row 不参与 Client 组合（`exactPackageSpecifier` 对子路径返回 undefined），所以一个包可以同时拥有工具行与犬舍行；看板必须由主包的 `./client` 注册。
21. 两条 row 的依赖是**双向软依赖**：Kennel 经 `ctx.get('acpetCore')` 借主行的 target 解析与 registry 工厂，主行经 `ctx.get('acpetKennel')` 借犬舍；任一方缺席都退回各自可用的形态，不使用 `inject` 硬绑。
22. 狗的可见域按**主人会话** `header.cwd` 字符串完全相等划分；狗的 `cwd` 是执行目录，不参与可见域；别人 running 的狗永远不可见。adopt 只发生在同 workspace 的 stopped 狗上。
23. 停 = 进程终结、记录保留（`stopped`）；记录不设 TTL，只由 `prune` / `forget` 显式删除；宿主重启后一律以 stopped 出现，绝不自动拉起。
24. 重启必须先有证据：`session/load` 或 `session/resume` 为 supported 才恢复，未知先浅探测；恢复全部失败才标 `dead_session`。
25. 看板通道 = SSE + `requestRejection` + 单次票据（30s、绑 sessionId）。插件路由默认无鉴权，`requestRejection` 不是可选项。
26. 删路由不会关闭已升级/已建立的长连接：`registerUpgrade`/`register` 的 disposer 只移除路由，SSE 的 `res` 必须自己跟踪并在释放时 `destroy()`；注册 socket 在 `res.on('close')` 时移除。
27. 一次性通知只能随工具结果返回：`AssembleContext` 只有 `{scope, signal}`，没有会话，因此无法按会话注入 system prompt（Q38 的降级实现）。

## 8. 明确不做（v1）

- ACP v2 / Preview 方法；REST 版 Agent Communication Protocol。
- 插件页之外的 UI 卡片/侧栏、持久化 ACP transcript、跨进程恢复、远程 transport（Streamable HTTP）。
- 对子会话发 prompt（协议禁止）。子代理可控面 = 观察 + 具备 `cancel` 时取消。
## 9. Walker 与 Heel（2026-11-29）

### Phase 0 验证（源码取证，非推测）

- **V1 —— `startActivation({childId})` 对已存在的会话抛 `DUPLICATE_CHILD`**（`dsh-subagent/src/manager.ts` 的 `assertChildIdAvailable`：resident、live agent、session 三处任一命中即拒绝）。冷恢复只有一条路：对该 id 调 `sendMessage`。因此 `resumeFrom` 复用 **ACP 会话**（`session/load|resume`），不复用子代理会话。
- **V2 —— 最小段序是 `HARNESS_IDENTITY = -1000`**（`dsh-system-prompt/SECTION_ORDERS`，共 35 项）。`section()` 只校验 `Number.isFinite(order)` 并按升序拼接，因此 `order = -2000` 可以严格排在 harness 身份之前。
- **V3 —— 创建顺序是 `sessions.announce → setup → commit → agents.enter → agents.announce`**（`dsh-agent-loop/src/index.ts:629-638`）。首轮由调用方的 `followup` 驱动，所以在 `agent/created` 里注入严格早于该代理的第一轮。

### 不变量

28. Walker 是**注入式组合**：在 `agent/created` 上对命中的子代理注册三段 prompt（准则 / 绑定 / 完成标准）并 `tools.restrict`，**不使用 agent preset**。因此它仍是真子代理，保留每树 8 个活跃上限与结果 notice 投递。
29. 谁是 walker：**Heel + Team 双开** → 之后所有 `meta.origin === 'subagent'` 的新代理；**只开 Heel** → 只有 `acp_kennel walk` 派生的（用 `childId` 前缀 `session-walker-` 识别）。
30. `agent/created` 的 payload 是 `{ agent, source, signal }` 而不是 agent 本身；且事件由 agent loop 自己的 fiber 发出，监听必须带 `{ global: true }`。
31. `tools.restrict` 对**未知工具名直接抛错**（不是忽略），所以白名单只能列真实存在的全局工具名；没有 `ls`。
32. Heel 是**会话级 durable 状态**，但落在 `kennel.<profile>.json` 的 `heel` 映射里，而不是会话投影：`session.append` 的输入结构与读投影 API 尚未验证，先不引入未证实的依赖。
33. walker 关系**只在内存**：重启后不重建 walker，狗按既有规则恢复为 `stopped`，Heel 状态保留。

34. 狗仍然归**主人**：`walk` 在子代理首轮之前把 walker 的 `childId` 登记成狗的**受托者**（`designateWalker`），可见域对「主人 sessionId 或受托 sessionId」放行；`stop`/`forget`/结算收割时解除。否则 walker 会看不到自己被指派的那只狗（实测过：它会转而另建一只）。
35. 看板第八列显示 walker 状态与 objective；人的 Heel 开关有两个入口：`conversation.input.model.options`（与 shipped 的 agent-team 滑块同槽位、同原语、同 row 形状，读走 `GET /acpet/kennel/heel?session=`、写走 POST）与看板标题旁的快捷开关。两者都经过 `requestRejection`（未带凭证 403、未支持方法 405）。计划里的会话命令通道没有采用。
36. **同生共死**由 8 秒结算收割器落地：walker 对应的子代理不再 live（且已存在超过 15 秒）即判定其轮次结束，停掉那只狗并解除受托；`selfBind`（团队强制转化、尚未绑狗）只释放记录。

37. 监督循环是**事实推送**而不是代办：8 秒 ticker 用 transcript 游标轮询每只正在被遛的狗，命中空闲/越界/停滞信号后，把事实用 followup 推给**仍然 live** 的 walker；它自己从不 cancel/prompt/stop，同类信号 60 秒内只推一次。
38. **证据强制**落在工具边界：`acp_kennel report { dog, evidence, done }` 用 `inspectEvidence` 校验命令输出/测试结果/差异三类形式；`done: true` 但没有证据会被拒绝，并回带缺失的类别。walker 的准则要求在声明完成前先调用它。
39. **结束信号由 walker 自己做**：准则要求它在结束前用 `acp_kennel stop` 停狗（记录与会话保留）。8 秒收割器因此降级为**崩溃兜底**：只有在子代理消失且 10 分钟无任何活动时才停狗，避免上一轮实测到的「收割器打断在途回合」竞态。

40. walker 的工具白名单是**静态清单与 `tools.list()` 的交集**：`tools.restrict` 拒绝未知工具名（`ls` 与未安装的 team 工具都会让整次收窄抛错），所以团队工具只在构建真的暴露它们时才进白名单，否则退回非团队子集。团队回写因此由 walker 自己调 `team_task_*` 完成，而不是插件代写。

41. 「turn 已结束但无证据」是服务端唯一能自己判定的完成类信号：ACP 只在 `session/prompt` 的**响应**里给 stopReason，所以 kennel 从连接自己的 `runs` 表取已完成回合（`dogRuns`），当某回合结束超过 2 分钟且晚于最近一次 `report` 证据时触发；其余完成判断仍归 walker。
42. 证据可以用**可核对的引用**：`report { evidence: { sessionId, seq } }` 会到狗自己的 transcript 里查这条事件（`dogEvent`），查到才算数；文本形状（命令/测试/差异）仍接受，但只是形式匹配，可被排版骗取——引用才是不可伪造的一类。

41. 「turn 已结束但无证据」是服务端唯一能自己判定的完成类信号：ACP 只在 `session/prompt` 的**响应**里给 stopReason，所以 kennel 从连接自己的 `runs` 表取已完成回合（`dogRuns`），当某回合结束超过 2 分钟且晚于最近一次 `report` 证据时触发；其余完成判断仍归 walker。
42. 证据可以用**可核对的引用**：`report { evidence: { sessionId, seq } }` 会到狗自己的 transcript 里查这条事件（`dogEvent`），查到才算数；文本形状（命令/测试/差异）仍接受，但只是形式匹配，可被排版骗取——引用才是不可伪造的一类。
