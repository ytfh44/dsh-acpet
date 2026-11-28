import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  commandOf, isWithin, judgeToolCall, kindOf, normalizePath, normalizeScope, pathsOf,
} from '../../host/walker/scope.js'
import { evidenceRule, inspectEvidence } from '../../host/walker/evidence.js'
import { SECTION_NAMES, WALKER_ORDER, WALKER_TOOLS, walkerSections } from '../../host/walker/prompt.js'
import { SIGNAL, describeSignals, evaluateSignals, nextStall } from '../../host/walker/watch.js'
import { checkAgentCtx, checkServices, refusalOf } from '../../host/walker/selfcheck.js'

// ---------------------------------------------------------------- scope ----

test('a scope without paths falls back to the dog cwd and folds separators', () => {
  const scope = normalizeScope({}, 'E:\\Repo\\Project\\')
  assert.deepEqual(scope.paths, ['e:/Repo/Project'])
  assert.equal(scope.allowCommands, null)
})

test('explicit paths win over the dog cwd', () => {
  const scope = normalizeScope({ paths: ['E:\\a', 'E:\\b\\'] }, 'E:\\dog')
  assert.deepEqual(scope.paths, ['e:/a', 'e:/b'])
})

test('containment refuses prefix lookalikes', () => {
  assert.equal(isWithin('E:\\repo', 'E:\\repo\\src\\a.ts'), true)
  assert.equal(isWithin('E:\\repo', 'E:\\repo'), true)
  assert.equal(isWithin('E:\\repo', 'E:\\repo-other\\a.ts'), false)
  assert.equal(normalizePath('C:\\X\\'), 'c:/X')
})

test('a write outside scope is judged outside; inside is not', () => {
  const scope = normalizeScope({ paths: ['E:\\repo'] })
  const inside = { kind: 'edit', locations: [{ path: 'E:\\repo\\src\\a.ts' }] }
  const outside = { kind: 'edit', rawInput: { file_path: 'E:\\elsewhere\\b.ts' } }
  assert.equal(judgeToolCall(inside, scope).outside, false)
  const verdict = judgeToolCall(outside, scope)
  assert.equal(verdict.outside, true)
  assert.match(verdict.reason, /write outside scope/)
  assert.match(verdict.detail, /elsewhere/)
})

test('commands are judged only when an allowlist exists', () => {
  const limited = normalizeScope({ allowCommands: ['pnpm test', 'git status'] })
  assert.equal(judgeToolCall({ kind: 'execute', rawInput: { command: 'pnpm test --watch' } }, limited).outside, false)
  const blocked = judgeToolCall({ kind: 'execute', rawInput: { command: 'rm -rf /' } }, limited)
  assert.equal(blocked.outside, true)
  assert.match(blocked.reason, /allowlist/)
  const open = normalizeScope({})
  assert.equal(judgeToolCall({ kind: 'execute', rawInput: { command: 'rm -rf /' } }, open).outside, false)
})

test('reads and unclassifiable calls are never out of scope', () => {
  const scope = normalizeScope({ paths: ['E:\\repo'] })
  assert.equal(judgeToolCall({ kind: 'read', locations: [{ path: 'E:\\etc\\x' }] }, scope).outside, false)
  assert.equal(judgeToolCall({ title: 'thinking' }, scope).outside, false)
  assert.equal(kindOf({ title: 'Write file' }), 'write')
  assert.deepEqual(pathsOf({ rawInput: { path: 'a' } }), ['a'])
  assert.equal(commandOf({ rawInput: { command: 'ls' } }), 'ls')
})

// ------------------------------------------------------------- evidence ----

test('the three evidence kinds are recognised', () => {
  const test = inspectEvidence('12 passing (34ms)\nexit code 0')
  assert.equal(test.ok, true)
  assert.ok(test.kinds.includes('test'))
  const diff = inspectEvidence('diff --git a/x b/x\n@@ -1,2 +1,2 @@')
  assert.ok(diff.kinds.includes('diff'))
  const command = inspectEvidence('```bash\n$ pnpm test\n```')
  assert.ok(command.kinds.includes('command'))
})

test('a bare claim is not evidence', () => {
  const verdict = inspectEvidence('我做完了，一切正常')
  assert.equal(verdict.ok, false)
  assert.equal(inspectEvidence('').ok, false)
})

test('an objective can add acceptance clauses but never remove the floor', () => {
  const rule = evidenceRule('修好登录\n验收：pnpm test 必须全绿\n随便写')
  assert.match(rule.floor, /可复现证据/)
  assert.equal(rule.extra.length, 1)
  assert.match(rule.extra[0], /验收/)
})

// ---------------------------------------------------------------- prompt ---

test('walker sections come before the harness identity and name the dog', () => {
  const sections = walkerSections({
    dog: { name: 'guide_tp7xgf', target: 'omp', cwd: 'E:\\repo' },
    objective: '修好 auth 测试',
    scope: normalizeScope({ allowCommands: ['pnpm test'] }),
    limits: { idleMinutes: 60, stallRounds: 5 },
    walkerName: 'walker/guide',
  })
  assert.deepEqual(sections.map(item => item.name), [SECTION_NAMES.rules, SECTION_NAMES.binding, SECTION_NAMES.done])
  assert.equal(sections[0].order, WALKER_ORDER)
  assert.ok(WALKER_ORDER < -1000, 'must sort before HARNESS_IDENTITY (-1000)')
  assert.match(sections[0].text, /60 分钟/)
  assert.match(sections[0].text, /5 轮/)
  assert.match(sections[1].text, /guide_tp7xgf/)
  assert.match(sections[1].text, /修好 auth 测试/)
  assert.match(sections[2].text, /可复现证据/)
})

test('the walker tool allowlist has no write or shell tools', () => {
  for (const forbidden of ['write', 'edit', 'bash', 'pwsh', 'shell']) {
    assert.equal(WALKER_TOOLS.includes(forbidden), false, forbidden)
  }
  assert.ok(WALKER_TOOLS.includes('acp_prompt'))
})

// ----------------------------------------------------------------- watch ---

test('idle fires only after the threshold', () => {
  const now = 1_700_000_000_000
  const notYet = evaluateSignals({ now, lastEventAt: now - 59 * 60000, idleMinutes: 60 })
  assert.deepEqual(notYet.fire, [])
  const idle = evaluateSignals({ now, lastEventAt: now - 61 * 60000, idleMinutes: 60 })
  assert.deepEqual(idle.fire, [SIGNAL.IDLE])
  assert.match(idle.reasons.idle, /61 minutes/)
})

test('unmet requires a finished turn without evidence', () => {
  assert.deepEqual(evaluateSignals({ now: 1, lastEventAt: 1, turnEnded: true, evidenceOk: true }).fire, [])
  assert.deepEqual(evaluateSignals({ now: 1, lastEventAt: 1, turnEnded: true, evidenceOk: false }).fire, [SIGNAL.UNMET])
  assert.deepEqual(evaluateSignals({ now: 1, lastEventAt: 1, turnEnded: false }).fire, [])
})

test('out-of-scope and stall are independent signals', () => {
  const out = evaluateSignals({ now: 1, lastEventAt: 1, outOfScope: true })
  assert.deepEqual(out.fire, [SIGNAL.OUT_OF_SCOPE])
  const stalled = evaluateSignals({ now: 1, lastEventAt: 1, stalledRounds: 5, stallRounds: 5 })
  assert.deepEqual(stalled.fire, [SIGNAL.STALLED])
})

test('the stall counter resets on progress and increments otherwise', () => {
  assert.equal(nextStall(0, false), 1)
  assert.equal(nextStall(3, false), 4)
  assert.equal(nextStall(4, true), 0)
})

test('signals are described as facts, not conclusions', () => {
  const text = describeSignals([SIGNAL.IDLE], { idle: '61 minutes without events' })
  assert.match(text, /idle: 61 minutes/)
  assert.equal(describeSignals([], {}), '当前没有需要干预的信号。')
})

// ------------------------------------------------------------- selfcheck ---

test('missing services are reported by name', () => {
  const empty = checkServices({})
  assert.equal(empty.ok, false)
  assert.ok(empty.missing.includes('subagents.startActivation'))
  const full = checkServices({
    on: () => {},
    get: name => (name === 'subagents'
      ? { startActivation: () => {}, sendMessage: () => {} }
      : name === 'agents' ? { get: () => {} } : undefined),
  })
  assert.equal(full.ok, true)
  assert.deepEqual(full.missing, [])
})

test('a child without the two seams is refused loudly', () => {
  assert.deepEqual(checkAgentCtx({}).missing, ['agent.ctx.systemPrompt.section', 'agent.ctx.tools.restrict'])
  const ok = checkAgentCtx({ systemPrompt: { section() {} }, tools: { restrict() {} } })
  assert.equal(ok.ok, true)
  assert.equal(refusalOf(ok), null)
  const refusal = refusalOf(checkAgentCtx({}))
  assert.match(refusal, /disabled rather than silently skipped/)
})
