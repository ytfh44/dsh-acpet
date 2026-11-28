#!/usr/bin/env node
/**
 * A scriptable ACP agent for tests. It speaks the same NDJSON JSON-RPC as a real
 * agent, so the client cannot tell it apart — only its behaviour is chosen by
 * MOCK_PROFILE and MOCK_SCENARIO.
 *
 * Profiles: full | minimal | lying-declared | silent-impl | auth-required | v2 | malformed
 * Scenarios: default | permission | cancel | slow | subagent | no-announce | tools
 */
import { createInterface } from 'node:readline'

const PROFILE = process.env.MOCK_PROFILE ?? 'full'
const SCENARIO = process.env.MOCK_SCENARIO ?? 'default'

const write = message => process.stdout.write(JSON.stringify(message) + '\n')
const respond = (id, result) => write({ jsonrpc: '2.0', id, result })
const fail = (id, code, message, data) => write({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } })
const notify = (method, params) => write({ jsonrpc: '2.0', method, params })
const update = (sessionId, payload) => notify('session/update', { sessionId, update: payload })

let protocolVersion = PROFILE === 'v2' ? 2 : 1
const sessions = new Map()
const history = new Set()
const activePrompts = new Map()
const pendingInbound = new Map()
let sessionCounter = 0
let inboundCounter = 0

const capabilities = () => {
  if (PROFILE === 'minimal') {
    return { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, mcpCapabilities: {}, sessionCapabilities: {}, auth: {} }
  }
  const caps = {
    loadSession: true,
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    mcpCapabilities: { http: true, sse: false },
    sessionCapabilities: { list: {}, delete: {}, resume: {}, close: {}, additionalDirectories: {}, systemPrompt: {} },
    auth: { logout: {} },
  }
  if (PROFILE === 'silent-impl') {
    caps.sessionCapabilities = { list: {}, close: {}, additionalDirectories: {} }
  }
  if (PROFILE === 'lying-declared') {
    caps.sessionCapabilities = { list: {}, delete: {}, resume: {}, close: {}, additionalDirectories: {} }
  }
  return caps
}

const configOptions = [
  { id: 'model', name: 'Model', type: 'select', category: 'model_config', currentValue: 'mock-small', options: [{ value: 'mock-small', name: 'Mock Small' }, { value: 'mock-large', name: 'Mock Large' }] },
  { id: 'thinking', name: 'Thinking', type: 'boolean', currentValue: true },
]

const newSessionRecord = (cwd, additionalDirectories = []) => {
  sessionCounter += 1
  const sessionId = 'sess-' + sessionCounter
  const record = { sessionId, cwd, additionalDirectories, modes: { currentModeId: 'code', availableModes: [{ id: 'code', name: 'Code' }, { id: 'plan', name: 'Plan' }] }, configOptions: structuredClone(configOptions) }
  sessions.set(sessionId, record)
  history.add(sessionId)
  return record
}

const callClient = (method, params) => new Promise((resolve, reject) => {
  inboundCounter += 1
  const id = 'mock-' + inboundCounter
  pendingInbound.set(id, { resolve, reject })
  write({ jsonrpc: '2.0', id, method, params })
})

const text = value => [{ type: 'text', text: value }]

const finishTurn = (sessionId, stopReason) => {
  const active = activePrompts.get(sessionId)
  if (!active) return
  clearTimeout(active.timer)
  activePrompts.delete(sessionId)
  respond(active.id, { stopReason })
}

const streamBasics = async sessionId => {
  await delay(5)
  update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm-' + sessionId, content: { type: 'text', text: 'Hello from the mock agent.' } })
  update(sessionId, { sessionUpdate: 'plan', entries: [{ content: 'Step one', priority: 'high', status: 'pending' }, { content: 'Step two', priority: 'low', status: 'pending' }] })
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Mock tool', kind: 'other', status: 'pending' })
  await delay(5)
  update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'tool output' } }] })
  update(sessionId, { sessionUpdate: 'usage_update', used: 1234, size: 200000, cost: { amount: 0.01, currency: 'USD' } })
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function promptScenario(id, params) {
  const sessionId = params.sessionId
  const record = sessions.get(sessionId)
  if (!record) return fail(id, -32002, 'unknown session', { sessionId })
  activePrompts.set(sessionId, { id, params })
  try {
    if (SCENARIO === 'permission') {
      const outcome = await callClient('session/request_permission', {
        sessionId,
        toolCall: { toolCallId: 'call-perm', title: 'Run the tests', kind: 'execute', status: 'pending' },
        options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }],
      })
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'permission outcome: ' + JSON.stringify(outcome?.outcome ?? outcome) } })
      return finishTurn(sessionId, 'end_turn')
    }
    if (SCENARIO === 'cancel') {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm-cancel', content: { type: 'text', text: 'working…' } })
      return
    }
    if (SCENARIO === 'slow') {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm-slow', content: { type: 'text', text: 'slow start' } })
      await delay(250)
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm-slow', content: { type: 'text', text: ' and slow finish' } })
      return finishTurn(sessionId, 'end_turn')
    }
    if (SCENARIO === 'subagent') {
      update(sessionId, { sessionUpdate: 'subagent_update', sessionId: 'child-1', title: 'Test investigator', description: 'Checks platform failures.', capabilities: { cancel: {} }, state: { state: 'running' }, cwd: record.cwd })
      update('child-1', { sessionUpdate: 'session_message', messageId: 'cm-1', senderSessionId: sessionId, recipientSessionId: 'child-1', content: text('Investigate the failing test.') })
      update('child-1', { sessionUpdate: 'agent_message_chunk', messageId: 'child-msg', content: { type: 'text', text: 'Looking into it.' } })
      update('child-1', { sessionUpdate: 'tool_call', toolCallId: 'call-child', title: 'grep', kind: 'search', status: 'completed' })
      update(sessionId, { sessionUpdate: 'subagent_update', sessionId: 'child-1', state: { state: 'idle', stopReason: 'end_turn' } })
      await delay(5)
      return finishTurn(sessionId, 'end_turn')
    }
    if (SCENARIO === 'no-announce') {
      update('ghost-child', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'unannounced child work' } })
      return finishTurn(sessionId, 'end_turn')
    }
    if (SCENARIO === 'tools') {
      const read = await callClient('fs/read_text_file', { sessionId, path: record.cwd + '/mock-file.txt' })
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'read: ' + (read?.content ?? 'none') } })
      const write = await callClient('fs/write_text_file', { sessionId, path: record.cwd + '/mock-write.txt', content: 'written' })
      const terminal = await callClient('terminal/create', { sessionId, command: process.execPath, args: ['-e', 'console.log("terminal-ok")'], cwd: record.cwd })
      const output = await callClient('terminal/output', { sessionId, terminalId: terminal.terminalId })
      const exit = await callClient('terminal/wait_for_exit', { sessionId, terminalId: terminal.terminalId })
      await callClient('terminal/release', { sessionId, terminalId: terminal.terminalId })
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'terminal: ' + JSON.stringify({ output: output?.output, exit }) } })
      return finishTurn(sessionId, 'end_turn')
    }
    await streamBasics(sessionId)
    return finishTurn(sessionId, 'end_turn')
  } catch (error) {
    return fail(id, -32603, 'mock prompt failed: ' + String(error?.message ?? error))
  }
}

const handlers = {
  initialize: (_id, params) => respond(_id, {
    protocolVersion,
    agentCapabilities: capabilities(),
    agentInfo: { name: 'acp-mock-agent', title: 'ACP mock agent', version: '1.0.0' },
    authMethods: [],
    ...(params?.protocolVersion === 2 ? {} : {}),
  }),
  authenticate: id => respond(id, {}),
  logout: (id) => (capabilities().auth?.logout ? respond(id, {}) : fail(id, -32601, 'logout unsupported')),
  'session/new': async id => {
    if (PROFILE === 'auth-required') return fail(id, -32000, 'Authentication required')
    const record = newSessionRecord(process.env.MOCK_CWD ?? process.cwd())
    return respond(id, { sessionId: record.sessionId, modes: record.modes, configOptions: record.configOptions })
  },
  'session/list': (id) => {
    if (!capabilities().sessionCapabilities.list && PROFILE !== 'silent-impl') return fail(id, -32601, 'session/list not implemented')
    return respond(id, { sessions: [...history].map(sessionId => ({ sessionId, cwd: sessions.get(sessionId)?.cwd ?? process.cwd() })), nextCursor: null })
  },
  'session/set_mode': (id, params) => {
    const record = sessions.get(params.sessionId)
    if (!record) return fail(id, -32002, 'unknown session', { sessionId: params.sessionId })
    if (!record.modes.availableModes.some(mode => mode.id === params.modeId)) return fail(id, -32602, 'unknown mode')
    record.modes.currentModeId = params.modeId
    return respond(id, {})
  },
  'session/set_config_option': (id, params) => {
    const record = sessions.get(params.sessionId)
    if (!record) return fail(id, -32002, 'unknown session', { sessionId: params.sessionId })
    const option = record.configOptions.find(item => item.id === params.configId)
    if (!option) return fail(id, -32602, 'unknown config id')
    if (option.type === 'boolean' && params.type !== 'boolean') return fail(id, -32602, 'boolean option needs type:boolean')
    if (option.type === 'select' && typeof params.value !== 'string') return fail(id, -32602, 'select option needs a string value')
    option.currentValue = params.value
    return respond(id, { configOptions: record.configOptions })
  },
  'session/close': (id, params) => {
    if (!capabilities().sessionCapabilities.close && PROFILE !== 'silent-impl') return fail(id, -32601, 'session/close not implemented')
    sessions.delete(params.sessionId)
    return respond(id, {})
  },
  'session/delete': (id, params) => {
    if (PROFILE === 'lying-declared') return fail(id, -32601, 'session/delete not implemented')
    if (!capabilities().sessionCapabilities.delete) {
      if (PROFILE === 'silent-impl') { sessions.delete(params.sessionId); history.delete(params.sessionId); return respond(id, {}) }
      return fail(id, -32601, 'session/delete not implemented')
    }
    sessions.delete(params.sessionId)
    history.delete(params.sessionId)
    return respond(id, {})
  },
  'session/resume': (id, params) => {
    if (!capabilities().sessionCapabilities.resume) return fail(id, -32601, 'session/resume not implemented')
    if (!history.has(params.sessionId)) return fail(id, -32002, 'unknown session', { sessionId: params.sessionId })
    const record = sessions.get(params.sessionId) ?? { sessionId: params.sessionId, cwd: params.cwd, modes: null, configOptions: structuredClone(configOptions) }
    sessions.set(params.sessionId, record)
    return respond(id, { modes: record.modes ?? undefined, configOptions: record.configOptions })
  },
  'session/load': async (id, params) => {
    if (!capabilities().loadSession) return fail(id, -32601, 'session/load not implemented')
    if (!history.has(params.sessionId)) return fail(id, -32002, 'unknown session', { sessionId: params.sessionId })
    const record = sessions.get(params.sessionId) ?? { sessionId: params.sessionId, cwd: params.cwd, modes: null, configOptions: structuredClone(configOptions) }
    sessions.set(params.sessionId, record)
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed message' } })
    return respond(id, { modes: record.modes ?? undefined, configOptions: record.configOptions })
  },
  'session/prompt': (id, params) => promptScenario(id, params),
}

function onCancel(params) {
  const sessionId = params?.sessionId
  const active = activePrompts.get(sessionId)
  if (!active) return
  activePrompts.delete(sessionId)
  clearTimeout(active.timer)
  respond(active.id, { stopReason: 'cancelled' })
}

function route(message) {
  if (message.id !== undefined && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
    const pending = pendingInbound.get(String(message.id))
    if (!pending) return
    pendingInbound.delete(String(message.id))
    if (message.error) pending.reject(new Error(message.error.message))
    else pending.resolve(message.result)
    return
  }
  if (typeof message.method !== 'string') return
  if (message.id === undefined) {
    if (message.method === 'session/cancel') return onCancel(message.params)
    if (message.method === '$/cancel_request') {
      const pending = pendingInbound.get(String(message.params?.requestId))
      if (pending) { pendingInbound.delete(String(message.params.requestId)); pending.reject(new Error('cancelled')) }
      return
    }
    return
  }
  const handler = handlers[message.method]
  if (!handler) return fail(message.id, -32601, 'method not found: ' + message.method)
  try { handler(message.id, message.params ?? {}) } catch (error) { fail(message.id, -32603, String(error?.message ?? error)) }
}

const reader = createInterface({ input: process.stdin })
reader.on('line', line => {
  if (line.trim().length === 0) return
  if (PROFILE === 'malformed' && !globalThis.__badLineSent) {
    globalThis.__badLineSent = true
    process.stdout.write('this is not json\n')
  }
  let message
  try { message = JSON.parse(line) } catch { return }
  route(message)
})
reader.on('close', () => {
  for (const [sessionId, active] of activePrompts) {
    clearTimeout(active.timer)
    try { respond(active.id, { stopReason: 'cancelled' }) } catch { /* closed */ }
  }
  activePrompts.clear()
  process.exit(0)
})
