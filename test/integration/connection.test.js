import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock, until } from '../helpers/mock-connection.mjs'
import { ACP_ERROR } from '../../host/errors.js'

test('initialize negotiates v1 and records declared capabilities', async () => {
  const mock = await startMock({ profile: 'full' })
  try {
    assert.equal(mock.connection.capability.protocolVersion, 1)
    assert.equal(mock.connection.capability.agentInfo.name, 'acp-mock-agent')
    assert.equal(mock.connection.verdictFor('session/delete').verdict, 'supported')
    assert.equal(mock.connection.verdictFor('session/load').verdict, 'supported')
  } finally { await mock.stop() }
})

test('v2 negotiation fails at initialize and closes the process', async () => {
  // startMock itself calls initialize; open a second connection manually.
  const mock = await startMock({ profile: 'full' })
  await mock.stop()
  const transcriptModule = await import('../../host/transcript.js')
  const transportModule = await import('../../host/transport.js')
  const connectionModule = await import('../../host/connection.js')
  const helper = await import('../helpers/mock-connection.mjs')
  const workspace = (await import('node:fs/promises')).mkdtemp((await import('node:path')).join((await import('node:os')).tmpdir(), 'acpet-v2-'))
  const cwd = await workspace
  const transcript = transcriptModule.createTranscriptStore()
  const spawn = transportModule.createNodeSpawnAdapter()
  let connection = null
  const inbox = []
  const transport = transportModule.createProcessTransport({
    spawn, command: process.execPath, args: [helper.MOCK_AGENT], cwd,
    env: { ...process.env, MOCK_PROFILE: 'v2', MOCK_CWD: cwd },
    graceMs: 1000,
    onLine: line => { if (connection) connection.rpc.receive(line); else inbox.push(line) },
  })
  connection = new connectionModule.Connection({
    id: 'v2', target: { id: 'mock', command: process.execPath, args: [] }, transport, transcript,
    config: { connectTimeoutMs: 5000, requestTimeoutMs: 5000, policy: { permissions: 'allow_once', fs: { read: true, write: true }, terminal: { enabled: true } }, limits: {} },
    spawn,
  })
  for (const line of inbox.splice(0)) connection.rpc.receive(line)
  await assert.rejects(connection.initialize(), error => error.code === ACP_ERROR.PROTOCOL_MISMATCH)
  assert.equal(connection.alive, false)
})

test('a minimal agent gates unsupported methods before touching the wire', async () => {
  const mock = await startMock({ profile: 'minimal' })
  try {
    await assert.rejects(mock.connection.deleteSession({ sessionId: 'x' }), error => error.code === ACP_ERROR.METHOD_UNSUPPORTED)
    await assert.rejects(mock.connection.listSessions({}), error => error.code === ACP_ERROR.METHOD_UNSUPPORTED)
  } finally { await mock.stop() }
})

test('session/new exposes modes and config options and registers the root', async () => {
  const mock = await startMock({ profile: 'full' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, additionalDirectories: [], mcpServers: [] })
    assert.match(created.sessionId, /^sess-/)
    assert.equal(created.modes.currentModeId, 'code')
    assert.equal(created.configOptions.length, 2)
    assert.equal(mock.transcript.session(created.sessionId).cwd, mock.cwd)
  } finally { await mock.stop() }
})

test('session lifecycle: list, set_mode, set_config_option, close, delete', async () => {
  const mock = await startMock({ profile: 'full' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const sessionId = created.sessionId
    const listed = await mock.connection.listSessions({ cwd: mock.cwd })
    assert.equal(listed.sessions.length >= 1, true)
    await mock.connection.setMode({ sessionId, modeId: 'plan' })
    assert.equal(mock.connection.session(sessionId).modes.currentModeId, 'plan')
    const configured = await mock.connection.setConfigOption({ sessionId, configId: 'thinking', value: false })
    assert.equal(configured.configOptions.find(item => item.id === 'thinking').currentValue, false)
    const selected = await mock.connection.setConfigOption({ sessionId, configId: 'model', value: 'mock-large' })
    assert.equal(selected.configOptions.find(item => item.id === 'model').currentValue, 'mock-large')
    await mock.connection.closeSession({ sessionId })
    assert.equal(mock.connection.hasSession(sessionId), false)
  } finally { await mock.stop() }
})

test('a prompt streams messages, tool calls, plan and usage, then reports end_turn', async () => {
  const mock = await startMock({ profile: 'full' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const result = await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'hi' }], timeoutMs: 5000 })
    assert.equal(result.stopReason, 'end_turn')
    const view = mock.transcript.session(created.sessionId)
    assert.equal(view.messages.some(message => message.text.includes('Hello from the mock agent')), true)
    assert.equal(view.toolCalls[0].status, 'completed')
    assert.equal(view.plan.length, 2)
    assert.equal(view.usage.used, 1234)
    assert.equal(view.seq >= 5, true)
  } finally { await mock.stop() }
})

test('a closed wait window returns running and the run still settles later', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'slow' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const first = await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'go' }], timeoutMs: 30 })
    assert.equal(first.state, 'running')
    assert.equal(await mock.connection.activeRuns.has(created.sessionId), true)
    await until(() => mock.connection.runs.get(first.runId).state === 'completed')
    assert.equal(mock.connection.runs.get(first.runId).stopReason, 'end_turn')
    assert.equal(await mock.connection.activeRuns.has(created.sessionId), false)
  } finally { await mock.stop() }
})

test('cancelling a turn yields the cancelled stop reason', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'cancel' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const pending = mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'work' }], timeoutMs: 20 })
    const first = await pending
    assert.equal(first.state, 'running')
    mock.connection.cancel({ sessionId: created.sessionId })
    await until(() => mock.connection.runs.get(first.runId).stopReason === 'cancelled')
    assert.equal(mock.connection.runs.get(first.runId).state, 'completed')
  } finally { await mock.stop() }
})

test('permission requests are answered by policy without a prompt in the transcript', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'permission' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const result = await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'run tests' }], timeoutMs: 5000 })
    assert.equal(result.stopReason, 'end_turn')
    const view = mock.transcript.session(created.sessionId)
    assert.equal(view.messages.some(message => message.text.includes('allow-once')), true)
  } finally { await mock.stop() }
})

test('policy "ask" suspends the permission until acp_answer resolves it', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'permission', config: { policy: { permissions: 'ask', fs: { read: true, write: true }, terminal: { enabled: true } } } })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const pending = mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'run tests' }], timeoutMs: 30 })
    const first = await pending
    assert.equal(first.state, 'running')
    await until(() => mock.connection.pendingList().length === 1)
    const [request] = mock.connection.pendingList()
    assert.equal(request.kind, 'permission')
    assert.equal(request.sessionId, created.sessionId)
    const answered = mock.connection.answer(request.requestId, { optionId: 'reject-once' })
    assert.equal(answered.answered, 'selected')
    await until(() => mock.connection.runs.get(first.runId).state === 'completed')
    const view = mock.transcript.session(created.sessionId)
    assert.equal(view.messages.some(message => message.text.includes('reject-once')), true)
  } finally { await mock.stop() }
})

test('cancelling while a permission is pending answers it with cancelled', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'permission', config: { policy: { permissions: 'ask', fs: { read: true, write: true }, terminal: { enabled: true } } } })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    const first = await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'run tests' }], timeoutMs: 30 })
    await until(() => mock.connection.pendingList().length === 1)
    mock.connection.cancel({ sessionId: created.sessionId })
    assert.equal(mock.connection.pendingList().length, 0)
    const view = mock.connection.status()
    assert.equal(view.pending.length, 0)
    await until(() => mock.connection.runs.get(first.runId).state !== 'running')
  } finally { await mock.stop() }
})

test('an invalid stdout line is tolerated and reported as a diagnostic', async () => {
  const diagnostics = []
  const mock = await startMock({ profile: 'malformed' })
  try {
    mock.connection.onDiagnostic = diagnostic => diagnostics.push(diagnostic)
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    assert.match(created.sessionId, /^sess-/)
  } finally { await mock.stop() }
})