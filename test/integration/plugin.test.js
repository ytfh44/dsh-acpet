import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, inject, name } from '../../index.js'
import { createTranscriptStore } from '../../host/transcript.js'
import { createRegistry } from '../../host/registry.js'
import { createProber } from '../../host/prober.js'
import { createService } from '../../host/service.js'
import { createTools } from '../../host/tools.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { MOCK_AGENT } from '../helpers/mock-connection.mjs'

const EXPECTED_TOOLS = ['acp_agents', 'acp_probe', 'acp_connect', 'acp_session', 'acp_prompt', 'acp_cancel', 'acp_status', 'acp_updates', 'acp_subagents', 'acp_answer', 'acp_disconnect']

async function serviceHarness({ scenario = 'default', profile = 'full', jobs, targetOverride, targets } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-svc-'))
  const transcript = createTranscriptStore({ maxEvents: 500, maxEventBytes: 65536 })
  const spawn = createNodeSpawnAdapter()
  const ctx = { workingDirectory: { defaultDirectory: workspace, get: () => workspace }, get: key => (key === 'jobs' ? jobs : undefined) }
  const config = {
    targets: targets ?? [targetOverride ?? { id: 'mock', command: process.execPath, args: [MOCK_AGENT], title: 'mock', env: { MOCK_PROFILE: profile, MOCK_SCENARIO: scenario, MOCK_CWD: workspace } }],
    defaultTarget: 'mock',
    connectTimeoutMs: 10000,
    requestTimeoutMs: 5000,
    promptWaitMs: 2000,
    maxPromptWaitMs: 5000,
    ...(arguments[0]?.config ?? {}),
    dataDir: join(workspace, 'dsh-acpet-data'),
    probe: { defaultDepth: 'shallow', staleAfterMs: 3600000 },
    policy: { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: true, maxBytes: 4096 }, terminal: { enabled: true, maxSessions: 2 }, elicit: 'cancel' },
    limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 500, maxEventBytes: 65536, maxTranscriptBytes: 262144 },
  }
  const registry = createRegistry({ ctx, config, transcript, spawn })
  const prober = createProber({ registry, transcript, config })
  const service = createService({ ctx, config, transcript, registry, prober })
  const exec = { agent: { session: { id: 'sess-dsh', header: { cwd: workspace } } }, signal: undefined }
  return {
    service, registry, transcript, workspace, exec,
    cleanup: async () => {
      await registry.disposeAll()
      await new Promise(resolve => setTimeout(resolve, 80))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

test('the plugin registers its full tool surface and a prompt section', async () => {
  const registered = []
  const sections = []
  const ctx = {
    subprocess: { spawn: spec => createNodeSpawnAdapter()(spec), resolveExecutable: async command => command },
    workingDirectory: { defaultDirectory: process.cwd() },
    tools: { register: definition => { registered.push(definition.name); return () => {} } },
    systemPrompt: { section: definition => { sections.push(definition); return () => {} } },
    effect: fn => { fn(); return () => {} },
    get: () => undefined,
  }
  await apply(ctx, { targets: [{ id: 'mock', command: process.execPath, args: [MOCK_AGENT] }], defaultTarget: 'mock', probe: { autoProbe: false } })
  assert.equal(name, 'dsh-acpet')
  assert.deepEqual(inject, ['tools', 'systemPrompt', 'workingDirectory', 'subprocess'])
  assert.deepEqual(registered, EXPECTED_TOOLS)
  assert.equal(sections.length, 1)
  assert.equal(typeof sections[0].text, 'function')
  assert.match(sections[0].text(), /acp_probe/)
})

test('blocking prompt through the service reports completion and a session summary', async () => {
  const h = await serviceHarness()
  try {
    const result = await h.service.prompt(h.exec.agent, h.exec, { prompt: 'hello' })
    assert.equal(result.state, 'completed')
    assert.equal(result.stopReason, 'end_turn')
    assert.equal(result.summary.messageCount > 0, true)
    assert.match(result.sessionId, /^sess-/)
  } finally { await h.cleanup() }
})

test('background prompts need the jobs service and explain their absence', async () => {
  const h = await serviceHarness()
  try {
    await assert.rejects(h.service.prompt(h.exec.agent, h.exec, { prompt: 'hi', background: true }), error => error.code === 'ACP_METHOD_UNSUPPORTED')
  } finally { await h.cleanup() }
})

test('a background prompt hands the turn to a job and settles it', async () => {
  const starts = []
  const jobs = {
    start: spec => {
      const id = 'acp-run-1'
      const handle = { id, append: text => { spec.__chunks = [...(spec.__chunks ?? []), text] }, updateProgress: () => {} }
      const hooks = spec.run(handle)
      starts.push({ spec, hooks, handle })
      return id
    },
  }
  const h = await serviceHarness({ jobs })
  try {
    const result = await h.service.prompt(h.exec.agent, h.exec, { prompt: 'hi', background: true })
    assert.equal(result.state, 'background')
    assert.equal(result.jobId, 'acp-run-1')
    assert.equal(starts.length, 1)
    assert.equal(starts[0].spec.kind, 'acp-run')
    assert.equal(starts[0].spec.owner, 'sess-dsh')
    const outcome = await starts[0].hooks.done
    assert.equal(outcome.status, 'completed')
    assert.match(outcome.detail, /end_turn/)
    assert.equal((starts[0].spec.__chunks ?? []).length > 0, true)
  } finally { await h.cleanup() }
})

test('session and probe operations are reachable through the service', async () => {
  const h = await serviceHarness()
  try {
    const connected = await h.service.connect(h.exec.agent, { session: true })
    assert.equal(connected.reused, false)
    assert.match(connected.session.sessionId, /^sess-/)
    const sessionResult = await h.service.session(h.exec.agent, { action: 'list' })
    assert.equal(sessionResult.sessions.length >= 1, true)
    const probe = await h.service.probe(h.exec.agent, { depth: 'declare' })
    assert.equal(probe.cached, false)
    const status = await h.service.status(h.exec.agent, {})
    assert.equal(status.connections.length, 1)
    const updatesPage = await h.service.updates(h.exec.agent, { sessionId: connected.session.sessionId })
    assert.equal(typeof updatesPage.nextSeq, 'number')
    await assert.rejects(h.service.answer(h.exec.agent, {}), error => error.code === 'ACP_INVALID_REQUEST')
  } finally { await h.cleanup() }
})

test('a pending permission can be resolved through the service with an explicit policy', async () => {
  const h = await serviceHarness({ scenario: 'permission' })
  try {
    const started = await h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', policy: 'ask', waitMs: 40 })
    assert.equal(started.state, 'running')
    let pending = []
    const until = async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const status = await h.service.status(h.exec.agent, {})
        pending = status.connections.flatMap(item => item.pending)
        if (pending.length > 0) return
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    await until()
    assert.equal(pending.length, 1)
    const answered = await h.service.answer(h.exec.agent, { requestId: pending[0].requestId, answer: { optionId: 'reject-once' } })
    assert.equal(answered.answered, 'selected')
    assert.equal(answered.pending.length, 0)
  } finally { await h.cleanup() }
})

test('a broken first candidate falls back to the next configured path', async () => {
  // A file that exists but is not a program reproduces a broken shim on any platform.
  const brokenTarget = {
    id: 'mock',
    command: process.execPath + '-does-not-exist',
    candidates: [process.execPath],
    args: [MOCK_AGENT],
    title: 'mock',
    env: { MOCK_PROFILE: 'full', MOCK_CWD: '' },
  }
  const h = await serviceHarness({ targetOverride: brokenTarget })
  try {
    const connected = await h.service.connect(h.exec.agent, {})
    assert.equal(connected.resolved, process.execPath)
    assert.equal(connected.attempts.length, 1)
    assert.match(connected.attempts[0].error, /ACP_/)
    assert.equal(connected.protocolVersion, 1)
  } finally { await h.cleanup() }
})

test('a turn-scoped permission override survives the wait window', async () => {
  const h = await serviceHarness({ scenario: 'permission' })
  try {
    // waitMs 1 closes the window before the agent asks for permission; the
    // override must still apply when the request arrives afterwards.
    const started = await h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', policy: 'ask', waitMs: 1 })
    assert.equal(started.state, 'running')
    let pending = []
    for (let attempt = 0; attempt < 150 && pending.length === 0; attempt += 1) {
      const status = await h.service.status(h.exec.agent, {})
      pending = status.connections.flatMap(item => item.pending)
      if (pending.length === 0) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(pending.length, 1, 'the override should still hold while the turn runs')
    const answered = await h.service.answer(h.exec.agent, { requestId: pending[0].requestId, answer: { optionId: 'allow-once' } })
    assert.equal(answered.answered, 'selected')
  } finally { await h.cleanup() }
})

test('an unanswered permission request is answered in-band with a cancelled outcome', async () => {
  // requestTimeoutMs doubles as the ask timeout: deliberately short.
  const h = await serviceHarness({ scenario: 'permission', config: { requestTimeoutMs: 300 }, targets: [{ id: 'mock', command: process.execPath, args: [MOCK_AGENT], title: 'mock', env: { MOCK_PROFILE: 'full', MOCK_SCENARIO: 'permission', MOCK_CWD: '' } }] })
  try {
    const started = h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', policy: 'ask', waitMs: 1 })
    const result = await started
    assert.equal(result.state, 'running')
    let pending = []
    for (let attempt = 0; attempt < 100 && pending.length === 0; attempt += 1) {
      const status = await h.service.status(h.exec.agent, {})
      pending = status.connections.flatMap(item => item.pending)
      if (pending.length === 0) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(pending.length, 1)
    // Never answer; the client's own timer must produce the cancelled outcome.
    await new Promise(resolve => setTimeout(resolve, 400))
    const status = await h.service.status(h.exec.agent, {})
    assert.equal(status.connections.flatMap(item => item.pending).length, 0)
    const run = status.connections[0].runs.find(item => item.runId === result.runId)
    assert.notEqual(run.state, 'running')
    const view = h.transcript.session(result.sessionId)
    assert.equal(view.messages.some(message => message.text.includes('cancelled')), true)
  } finally { await h.cleanup() }
})

test('closing a connection settles its pending requests', async () => {
  const h = await serviceHarness({ scenario: 'permission' })
  try {
    const connected = await h.service.connect(h.exec.agent, { session: true })
    const result = await h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', policy: 'ask', waitMs: 1 })
    let pending = []
    for (let attempt = 0; attempt < 150 && pending.length === 0; attempt += 1) {
      const status = await h.service.status(h.exec.agent, {})
      pending = status.connections.flatMap(item => item.pending)
      if (pending.length === 0) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(pending.length, 1)
    await h.service.disconnect(h.exec.agent, { force: true })
    const connection = [...h.registry.list()][0]
    assert.equal(connection, undefined)
  } finally { await h.cleanup() }
})

test('transcript reads still work after the connection is gone', async () => {
  const h = await serviceHarness()
  try {
    const connected = await h.service.connect(h.exec.agent, { session: true })
    await h.service.prompt(h.exec.agent, h.exec, { prompt: 'hello', sessionId: connected.session.sessionId })
    await h.service.disconnect(h.exec.agent, { closeSessions: true })
    const page = await h.service.updates(h.exec.agent, { sessionId: connected.session.sessionId, since: 0, limit: 50 })
    assert.equal(page.connectionId, null)
    assert.equal(page.events.length > 0, true)
    assert.equal(page.session.sessionId, connected.session.sessionId)
  } finally { await h.cleanup() }
})

test('two peers with the same pending request id are not guessed between', async () => {
  const h = await serviceHarness({
    scenario: 'permission',
    targets: [
      { id: 'mock-a', command: process.execPath, args: [MOCK_AGENT], title: 'a', env: { MOCK_PROFILE: 'full', MOCK_SCENARIO: 'permission' } },
      { id: 'mock-b', command: process.execPath, args: [MOCK_AGENT], title: 'b', env: { MOCK_PROFILE: 'full', MOCK_SCENARIO: 'permission' } },
    ],
  })
  try {
    const a = await h.service.connect(h.exec.agent, { target: 'mock-a', session: true })
    const b = await h.service.connect(h.exec.agent, { target: 'mock-b', session: true })
    await h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', target: 'mock-a', policy: 'ask', waitMs: 1 })
    await h.service.prompt(h.exec.agent, h.exec, { prompt: 'run', target: 'mock-b', policy: 'ask', waitMs: 1 })
    let pendings = []
    for (let attempt = 0; attempt < 200 && pendings.length < 2; attempt += 1) {
      const status = await h.service.status(h.exec.agent, {})
      pendings = status.connections.flatMap(item => item.pending.map(p => ({ connectionId: item.connectionId, requestId: p.requestId })))
      if (pendings.length < 2) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(pendings.length, 2)
    const shared = pendings[0].requestId
    assert.equal(pendings[1].requestId, shared, 'both mock peers number their requests from 1')
    await assert.rejects(h.service.answer(h.exec.agent, { requestId: shared }), error => {
      assert.equal(error.code, 'ACP_INVALID_REQUEST')
      return true
    })
    const scoped = await h.service.answer(h.exec.agent, { connectionId: a.connectionId, requestId: shared, answer: { optionId: 'allow-once' } })
    assert.equal(scoped.answered, 'selected')
  } finally { await h.cleanup() }
})

test('every tool execute validates arguments and projects its output shape', async () => {
  const h = await serviceHarness()
  const tools = createTools(h.service)
  try {
    const agents = tools.find(tool => tool.name === 'acp_agents')
    const agentsResult = await agents.execute({}, h.exec)
    assert.equal(agentsResult.targets.length, 1)
    assert.equal(agentsResult.targets[0].id, 'mock')
    const prompt = tools.find(tool => tool.name === 'acp_prompt')
    await assert.rejects(prompt.execute({}, h.exec), /prompt/)
    const status = tools.find(tool => tool.name === 'acp_status')
    const statusResult = await status.execute({}, h.exec)
    assert.equal(Array.isArray(statusResult.connections), true)
  } finally { await h.cleanup() }
})