# dsh-acpet

中文 | [English](README.en.md)

DSH 插件：把 **ACP（Agent Client Protocol，ACP v1）** 客户端做成一组 `acp_*` 工具，让 DSH 能**阻塞或异步**地操作本机的其它 coding agent（默认 `omp` 与 `opencode`），并**动态探测**服务端真实实现的能力；服务端若暴露 subagent 子会话，也能检查与（在能力允许时）取消它们。

> 命名澄清：用户口语称 "Agent Communication Protocol"，但这两个 CLI 实现的是 **Agent Client Protocol**（JSON-RPC 2.0 over stdio / NDJSON）。插件按后者实现，包名沿用 `dsh-acpet`。

## 工具一览（12 个）

| 工具 | 作用 |
| --- | --- |
| `acp_agents` | 列出配置的目标、可执行性、连接状态、缓存的能力结论与启动自探测状态（只读，不启动进程） |
| `acp_probe` | **动态能力探测**：声明 / 实测 / 使用反馈三源合并，输出偏差与实现怪癖 |
| `acp_connect` | 启动（或复用）进程并 initialize，可选同时建会话；Kennel 启用时即启动/复用**默认狗** |
| `acp_session` | 会话生命周期：new / load / resume / list / close / delete / set_mode / set_config_option；可传 `dog` |
| `acp_prompt` | 发 prompt；阻塞（带等待窗口）或 `background:true` 交给宿主后台 job；可指定 `policy` / `model` / `dog` |
| `acp_cancel` | 取消 run、会话前台工作，或（能力允许时）某个 subagent 子会话；可传 `dog` |
| `acp_status` | 只读总览：连接、会话、runs、pending 请求、终端、usage、子代理、诊断、探测缓存 |
| `acp_updates` | 按 `seq` 游标增量读会话事件；**只读视图不会为了看历史而启动 agent**，断连后仍可读（`connectionId: null`） |
| `acp_subagents` | 检查服务端暴露的 subagent：list（标题/状态/能力/工具数）、get（子会话完整投影） |
| `acp_answer` | 应答挂起请求（权限 / elicitation），或切换连接的权限策略 |
| `acp_disconnect` | 关闭会话并终止进程；Kennel 启用时即 stop **默认狗**（记录保留），`force:true` 立即终止 |
| `acp_kennel`（含 `report`） | **犬舍**：list / start / stop / restart / adopt / rename / prune / forget / status（见下节） |

## 阻塞与异步

- **阻塞**：`acp_prompt` 最多等 `waitMs`（默认 120s）。等待窗口关闭时返回 `state:"running"` + `runId`，**turn 仍在服务端继续**；之后可用 `acp_status` 观察、`acp_cancel` 结束。
- **异步**：`background:true` → `ctx.jobs.start({kind:'acp-run'})`，返回 `jobId`；进度进入 job ring，宿主的 jobs 工具可读，turn 结束时 job 以 stopReason 收尾。

## 动态能力探测

三源证据，新证据优先：

1. **declared**：`initialize` 返回的能力（协议规定"缺省即不支持"）。
2. **observed**：在**自己创建的临时会话**上真实调用可选方法（shallow 不花钱；full 额外探测 load/resume；`deep:true` 才发一条极短 prompt）。
3. **runtime**：真实使用中每次调用的结果持续回写（成功升级、`-32601` 降级）。

结论带来源与证据；**声明与实测冲突**时两条都保留为 mismatch。缓存按 "可执行文件路径 + argv + 文件 mtime/size" 指纹保存（`.probe` 默认 7 天过期），版本变化不会继承旧结论。

缓存位置是 **profile 级**的：`$DSH_HOME/dsh-acpet-data/capabilities.json`（默认 `~/.dsh/dsh-acpet-data/`），因为结论描述的是构建，而不是工作区。旧版按 workspace 分目录的缓存不再读取。

## 配置与设置界面

- **Cordis 是唯一事实源**：所有值来自 Loader 条目 `dsh-acpet` 的组合 config —— bundle 的 `cordis.patch.yml` 是默认层，profile 的 `~/.dsh/profiles/<name>/cordis.patch.yml` 是覆盖层。
- 插件页（**Plugins → dsh-acpet → 配置**）是这份 config 的投影：读取走 DSH 的 settings 镜像，保存走 settings → configuration editor，写回 profile 覆盖层，带 revision fence 与完整 Config 校验；插件不自建第二份配置、不缓存配置值。
- 页面可改（`.volatile()`，保存后立即生效、不重启插件）：`targets`（Agent 列表）、`defaultTarget`、`promptWaitMs`、`maxPromptWaitMs`、`probe.autoProbe`、`probe.autoProbeDepth`、`probe.defaultDepth`、`probe.hintOnError`。
- 其余字段（`connectTimeoutMs`、`requestTimeoutMs`、`dataDir`、`probe.staleAfterMs`、`probe.deepTimeoutMs`、`policy.*`、`limits.*`、`jobs.*`）仍在 `cordis.patch.yml` 里改；它们是普通配置，改动在下次激活时生效。
- `targets` 为空时回退到内置的 `omp` / `opencode` 默认定义；页面上清空列表等于恢复这组默认。target 的 `command/args/candidates/env` 一旦变化，既有连接会被关闭并在状态里留下证据（只改标题不会重连）。

## 启动自探测

- DSH 启动后（插件 `apply` 返回之后）延迟 `probe.autoProbeDelayMs`（默认 4s）开始，**串行**探测每个已配置 target，默认 `shallow`，绝不 `deep` —— 不花模型 token。
- 先查缓存：命中则零进程；未命中才拉起服务端；可执行文件解析不到的 target 记为 `failed` 且不 spawn。
- 不阻塞启动；单个 target 失败只进诊断与状态，不影响其它 target；插件卸载 / HMR / 关闭开关会中止在途探测。
- 关闭：`probe.autoProbe: false`（或页面开关）。手动刷新仍由 Agent 用 `acp_probe { refresh: true }` 执行。
- 状态可在 `acp_agents` 每个 target 的 `autoProbe` 与 `acp_status` 顶层 `autoProbe` 看到（`running` / `done` / `failed` / `aborted` / `idle`，含 `trigger`、`cached`、耗时与 mismatch/quirk 计数）。

## Kennel（犬舍）

Kennel 是本 bundle 的**第二个组件**（Loader row `dsh-acpet/kennel`），与工具行分别启停。它把 ACP agent 进程当作「狗」来养：命名、启停、重启、认领、清理；右侧栏有一块**只读**看板。**只有模型能启停**，人只观察。

- **默认（Kennel 关）**：每个会话在需要时获得一只隐式狗，cwd = 本会话工作目录；行为与 0.1 完全一致。
- **开启后**：可养一群；工具可传 `dog` 指定，缺省为「本会话的默认狗」；`acp_connect` / `acp_disconnect` 分别是默认狗的启动与停止。
- **命名**：`base_<epoch 秒的 base36>`，base 是小写 kebab；`rename` 只传 base 并重算时间戳；全犬舍唯一，同秒冲突加 `-2`；回显真实名字。
- **状态**：`running` → `stopped`（进程终结、记录保留）→ `dead_session`（ACP 侧会话已不存在）。stop = cancel → close → terminate，15s 未退出则强杀。
- **重启**：严格以能力探测为准——`session/load` 或 `session/resume` 为 supported 才恢复会话，未知先跑一次浅探测；都不行则如实报错并标 `dead_session`。
- **可见域**：自己的狗全部可见；**同工作区**（主人会话 `header.cwd` 字符串完全相等）其它会话的 **stopped** 狗可见且可 `adopt`；别人的 running 不可见。狗的 `cwd` 是执行目录，与可见域无关。
- **持久化**：`$DSH_HOME/dsh-acpet-data/kennel.<profile>.json`（原子写）；损坏则备份为 `.corrupt-<ts>` 后重建并告警；**隐式狗不入盘**。
- **清理**：stopped 不设 TTL；`prune`（默认只删 `dead_session`，要删普通 stopped 需显式传 `state`）与 `forget` 手动清。重启时不自动拉起任何狗。
- **上限**：running 每会话 8 / 全局 16（Kennel 配置页可改）；超限拒绝并列出可停候选。
- **看板**：右侧栏 tab，七列（名字 / target / 状态 / 主人 / 狗 cwd / 最近探测 / 在途）；「可认领」折叠；断线保留最后快照并标 `stale` + 退避重连；Kennel 未启用时显示未启用态。
- **通道**：SSE（`/acpet/kennel/stream`）走 DSH 自己的 HTTP 服务，先经 `ctx.connection.requestRejection`（Host/Origin 围栏 + 签名 cookie），再校验一次性票据（30s、单次、绑定 sessionId）；帧为 `snapshot` / `delta`，带 `seq`（跳号即重连重拉），15s 心跳。`/acpet/kennel/ticket` 负责发票。
- **提示模型**：Kennel 行注册稳定的 system prompt 段落；「有狗停了」这类变化排队成一次性通知，随该会话下一次 `acp_kennel` 结果返回（`AssembleContext` 不含会话，无法按会话注入 prompt）。

## Walker（遛狗人）

Heel 是会话级的「必须有人随行」模式。`acp_kennel` 的 `walk` 动作为一只狗派生一个专用子代理（Walker），由它**推着**狗干活，而不是主人自己盯。

- **组成**：`walk` 时用固定前缀铸造 `childId`，在 `agent/created` 上给这个子代理注入三段上下文（准则 / 狗绑定 / 完成标准），并用 `tools.restrict` 收窄工具面（`acp_*` + 只读）。**不使用 agent preset**，因此它仍是真子代理，保留 8 个活跃上限与结果通知。
- **谁能变成 walker**：Heel 与 Team 双开时，之后所有新建子代理都按同一套注入（类型替换）；只开 Heel 时，只有 `walk` 派生的（按 `session-walker-` 前缀识别）。
- **三档狗来源**：默认**新建**一只狗；显式 `dog` 复用已在跑的狗；`resumeFrom` 新建狗并把旧狗的 ACP 会话 `load`/`resume` 过来（严格证据门槛，不支持则拒绝并说明）。
- **监督**：服务端每 8 秒用 transcript 游标轮询狗的事件；命中「空闲 60 分钟 / turn 已结束但拿不出证据（2 分钟宽限）/ 越界 / 5 轮无进展」时把**事实**推给仍活着的 walker，由它决定是否干预（同类信号 60 秒内不重复）。
- **证据**：声明完成前必须调用 `acp_kennel report { dog, evidence, done: true }`；没有命令输出、测试结果或文件差异会被拒绝。
- **干预范围**：只允许推（prompt/续跑）、取消当前 turn、停狗、上报；**不许重启**、不许写代码。完成必须有可复现证据（命令输出 / 测试结果 / 文件差异）。
- **可见性**：狗仍归主人；`walk` 把 walker 的会话登记为这只狗的**受托者**，因此 walker 能看到并驱动它，主人的可见性不受影响。
- **状态与恢复**：Heel 存在 `kennel.<profile>.json` 的 `heel` 映射（会话级、durable）；walker 关系只在内存，重启后不重建，狗按既有规则恢复为 `stopped`。

人的开关在**模型/思考强度菜单**里，与「启用智能体团队协作」同一行样式（同槽位、同原语）；看板标题旁另有一个快捷开关；模型的开关是 `acp_kennel { action: "heel" }`。

配置（volatile）：`walkIdleMinutes`(60)、`walkStallRounds`(5)、`walkSoftCap`(4)、`walkModel`。

## 错误提示与手动刷新

能力结论可能过期时（方法被拒、协议不符、可执行文件解析失败、启动失败），工具错误消息**末尾**会追加一段固定提示，内含可直接照抄的调用：

```
Strong recommendation: run acp_probe with {"target":"omp","depth":"shallow","refresh":true} now ...
```

适用错误码：`ACP_METHOD_UNSUPPORTED`、`ACP_PROTOCOL_MISMATCH`、`ACP_UNAVAILABLE`、`ACP_SPAWN_FAILED`。运行冲突、超时、会话不存在、鉴权、参数错误等**不会**带该提示——刷新对它们没有意义。可用 `probe.hintOnError: false` 关闭。

## 安装（desktop profile）

1. 完全退出 DSH Desktop。
2. **先装插件自己的依赖**：在插件目录执行 `pnpm install`。`link:` 安装不会替被链接的包安装依赖，而 Host 侧需要 `@deepseek-ai/schemastery` 来声明 `Config`。打包发布（npm / `install_bundle` 的本地目录安装）时依赖随包安装，无需这一步。
3. 在 `~/.dsh/profiles/desktop/package.json` 的 `dependencies` 增加 `"dsh-acpet": "link:/absolute/path/to/dsh-acpet"`，并把 `"dsh-acpet"` 加入 `dsh.profile.bundles`。
4. 在 profile 目录执行 `pnpm install`。
5. 启动 DSH Desktop，新会话即可看到 11 个 `acp_*` 工具；**Plugins → dsh-acpet → 配置** 出现配置页（新增 `Config`/`dsh.client` 需要重启 DSH 后才会被读取）。

配置在 `cordis.patch.yml`（超时 / 权限策略 / 限额 / 探测）；`targets` 默认留空，回退到内置的 `omp` / `opencode`（候选路径按当前用户 home 推导），可在插件页编辑。Kennel 的行为旋钮在它自己的配置页（`dsh-acpet#dsh-acpet-kennel`）。页面可编辑的字段与分层规则见上文"配置与设置界面"。

## 测试

```bash
node scripts/test.mjs            # 单元 + 集成（mock ACP server，无网络、无 token 消耗）
node scripts/verify-targets.mjs  # 按生产路径解析并启动每个 target，验证候选回退
node scripts/validate-patch.mjs  # 用 profile 的 js-yaml 解析 cordis.patch.yml，并用该配置装载插件（需在 profile 目录运行）
node scripts/probe.mjs --target omp --depth shallow
node scripts/conformance.mjs     # 实机：依次 omp → opencode，产出 reports/conformance.md
ACPET_REAL=1 ACPET_TARGET=omp node --test test/real/real.test.js
ACPET_REAL=1 ACPET_TARGET=opencode ACPET_MODEL=opencode/deepseek-v4.1-flash-free node --test test/real/real.test.js
```

`targets` 支持 `candidates` 有序回退：裸名 `opencode` 在 PATH 上可能先命中损坏的 shim（bun 的 remap 失效）或 `.cmd` 垫片，因此配置里把真实包路径排在后面，连接失败会按序尝试下一个候选，并在结果 `attempts` 中留下证据。

测试覆盖（mock 画像 `full/minimal/lying-declared/silent-impl/auth-required/v2/malformed` + 场景 `default/permission/cancel/slow/subagent/no-announce/tools`）：initialize 协商与版本拒绝、会话八法、prompt 流、等待窗口与延迟结算、取消与 pending 权限强制 cancelled、权限三路径、fs 与终端 root set 越界拒绝、elicitation、子代理公告/补丁/会话间消息/未公告诊断、非法帧容忍、探测三深度与缓存、jobs 桥、工具 schema 校验；新增覆盖：Config 默认值与 volatile 路径、`cfg()` 解引用、target 归一化、volatile 路径变更判定、target 活更新与连接关闭、启动自探测（串行/缓存/不可用/中止/手动记录）、并发探测串行化与连接归属、错误提示的适用码与开关。

## 安全边界

- ACP 进程以它自己的工具与文件权限运行；本插件不是沙箱。
- 客户端只声明自己真正实现的 fs/terminal 能力；`fs/*` 与 `terminal/create` 的路径必须在会话 root set 内，越界**拒绝**而非跳过。
- 同一 `requestId` 可能同时挂在两个连接上（JSON-RPC id 按连接编号），此时 `acp_answer` 拒绝猜测并列出候选，需显式 `connectionId`。
- 权限策略默认 `allow_once`（headless 客户端若一律拒绝，agent 无法执行任何工具），每次应答都进入会话事件可审计；可改为 `deny`/`ask`，用 `acp_answer` 人工裁决。
- 子会话按协议**只读**：不能 prompt/load/close/delete；只有公告了 `cancel` 能力才可调用 `acp_cancel`。

## 目录

```
index.js            插件入口（Config schema + 注册工具 + system prompt 段 + 启动自探测接线）
kennel.js           Kennel 行入口（provide acpetKennel + acp_kennel 工具 + SSE 路由 + 提示段）
client.js           Client 半：配置页 + 右侧栏犬舍看板
locale/             en.json / zh.json：插件行与详情页的标题/描述
icon.svg            插件行图标
host/               jsonrpc / transport / connection / client-handlers / transcript /
                    capability / capability-store / prober / policy / registry / service / tools / schema /
                    config（volatile 读取）/ targets（默认定义与规整）/ autoprobe（启动探测）/ hints（错误提示）
host/kennel/        names（命名）/ state（状态与可见域）/ store（落盘与损坏处理）/
                    service（犬群与服务）/ stream（票据 + SSE 帧 + 处理器）
test/unit           纯函数：jsonrpc、transcript、capability、policy、config、hints、volatile paths、kennel 领域
test/integration    连接、探测、子代理、入站处理器、插件注册与服务、target 活更新、启动自探测、错误提示、
                    配置页与看板注册、Kennel 服务
test/real           实机（ACPET_REAL=1）
scripts             probe / conformance / render-report / resolve-executable / test
reports/            conformance.json + conformance.md（生成物）
```
