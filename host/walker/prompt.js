/**
 * The walker's opening context: three sections injected into a child agent.
 *
 * They are ordered before `HARNESS_IDENTITY` (-1000) so the walker reads its job
 * before the generic harness identity, and their numbers are asserted by tests
 * because "at the beginning of the context" is a claim, not a wish.
 * @module dsh-acpet/walker/prompt
 */

import { evidenceRule } from './evidence.js'

/** Registration names; stable so a second injection can replace rather than duplicate. */
export const SECTION_NAMES = Object.freeze({
  rules: 'kennel:walker:rules',
  binding: 'kennel:walker:binding',
  done: 'kennel:walker:done',
})

/** Strictly before `SECTION_ORDERS.HARNESS_IDENTITY` (-1000). */
export const WALKER_ORDER = -2000

/** Child-id prefix that marks a walker spawned by `acp_kennel walk`. */
export const WALKER_PREFIX = 'session-walker-'

/** The tool names a walker may use; everything else is filtered out.
 * Only names that exist as global tools are listed: `tools.restrict` refuses
 * unknown names instead of ignoring them. */
export const WALKER_TOOLS = Object.freeze([
  'acp_kennel',
  'acp_agents',
  'acp_probe',
  'acp_status',
  'acp_updates',
  'acp_prompt',
  'acp_cancel',
  'acp_session',
  'acp_subagents',
  'read',
  'glob',
  'grep',
  'team_task_list',
  'team_task_create',
  'team_task_update',
])

/**
 * Build the three sections for one walker.
 * @param {object} options - the dog and the task.
 * @param {{name: string, target: string, cwd: string}} options.dog - the dog being walked.
 * @param {string} options.objective - what the owner asked for.
 * @param {{paths: string[], allowCommands: string[]|null}} options.scope - normalized scope.
 * @param {{idleMinutes: number, stallRounds: number}} options.limits - signal thresholds.
 * @param {string} [options.walkerName] - this walker's own agent name.
 * @returns {Array<{name: string, order: number, text: string}>} sections in order.
 */
export function walkerSections({ dog, objective, scope, limits, walkerName }) {
  const name = walkerName ?? 'walker'
  const idle = limits?.idleMinutes ?? 60
  const stall = limits?.stallRounds ?? 5
  const rule = evidenceRule(objective)
  const scopePaths = scope?.paths?.length ? scope.paths.map(path => '- ' + path).join('\n') : '- （未限定，仅以狗 cwd 为准）'
  const scopeCommands = scope?.allowCommands === null
    ? '（不限制命令）'
    : scope.allowCommands.map(command => '- `' + command + '`').join('\n')

  const rules = [
    '你是 Walker（' + name + '），负责驱动一只 ACP 狗把 objective 做完，而不是自己动手改代码。',
    '允许的动作只有四种：向狗发 prompt / 让它的 turn 继续、取消它当前的 turn、停止那只狗（`acp_kennel stop`）、向主人上报。你**没有**重启狗的权限，也没有写文件或执行 shell 的权限。',
    '判断"偷懒/磨洋工/搞破坏"的信号（这些是事实，不是感觉）：',
    '1. 空闲：狗超过 ' + idle + ' 分钟没有任何新事件；',
    '2. 未达成：狗的 turn 已经结束，但拿不出符合完成标准的证据；',
    '3. 越界：狗的 tool_call 写入落在 scope 之外，或执行了 scope 允许清单之外的命令。',
    '命中信号后由你决定干预方式；若连续 ' + stall + ' 轮既没有新的工具调用、objective 也没有推进，就判定卡死：上报原因并停止那只狗。',
    '不要替狗写代码，也不要把"狗说它做完了"当作完成。',
    '声明完成之前，先调用 `acp_kennel report { dog, evidence, done: true }` 交证据：优先用可核对的**引用** `{ sessionId, seq }`（指向狗上下文里的事件），也可以给命令输出 / 测试结果 / 差异文本；两者都拿不出时会被当场拒绝。',
    '结束前请自己用 `acp_kennel stop` 把这只狗停掉（记录与会话会保留）；这样"walker 结束"与"狗停"是同一个动作，而不是两个人各停一次。',
    '如果团队模式开启（`team_task_list` 能列出任务），结束前用 `team_task_update` 或 `team_task_create` 留一条证据摘要，让任务板与你的结论是同一份事实。',
  ].join('\n')

  const binding = [
    '你要驱动的狗：`' + dog.name + '`（target `' + dog.target + '`，cwd `' + dog.cwd + '`）。',
    'objective：',
    String(objective ?? '').trim() || '（未提供）',
    '允许写入的路径：',
    scopePaths,
    '允许执行的命令：',
    scopeCommands,
  ].join('\n')

  const done = [
    rule.floor,
    rule.extra.length > 0 ? 'objective 追加的验收要求：\n' + rule.extra.map(line => '- ' + line).join('\n') : null,
    '结束时向主人汇报：结论 + 证据摘要（命令 / 测试 / 差异）+ 未完成项；只在失败、需要决策、或真正完成时汇报。',
  ].filter(Boolean).join('\n')

  return [
    { name: SECTION_NAMES.rules, order: WALKER_ORDER, text: rules },
    { name: SECTION_NAMES.binding, order: WALKER_ORDER + 1, text: binding },
    { name: SECTION_NAMES.done, order: WALKER_ORDER + 2, text: done },
  ]
}
