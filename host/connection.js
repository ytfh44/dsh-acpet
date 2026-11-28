/**
 * One live ACP connection: a peer process, its negotiated capabilities, the
 * sessions created on it, and the prompt runs in flight.
 *
 * A connection is the only place that talks to the wire. Sessions and runs are
 * modelled separately on purpose: a session can outlive many runs, and an agent
 * may keep sending a child session's updates after the parent's prompt turn has
 * already returned.
 * @module dsh-acpet/connection
 */

import { JsonRpc } from './jsonrpc.js'
import { AcpError, ACP_ERROR, RPC_CODE, RpcError, toAcpError } from './errors.js'
import { createClientHandlers } from './client-handlers.js'
import { createCapabilityState, noteCall, summarize, verdictFor, VERDICT } from './capability.js'
import { rootSetOf } from './policy.js'

/** The only protocol version this client implements. */
export const PROTOCOL_VERSION = 1

/** Client identity reported during initialize. */
const CLIENT_INFO = { name: 'dsh-acpet', title: 'DSH ACP client', version: '0.1.0' }

/**
 * Own one ACP peer process and expose its methods as typed operations.
 */
export class Connection {
  /**
   * @param {object} options - identity, transport and policy.
   * @param {string} options.id - client-side connection id.
   * @param {{id: string, command: string, args: string[]}} options.target - configured target.
   * @param {object} options.transport - process transport (`write`, `close`, `exitPromise`).
   * @param {object} options.transcript - transcript store.
   * @param {object} options.config - plugin config slice.
   * @param {(spec: object) => object} options.spawn - process adapter (terminals).
   * @param {string} [options.fingerprint] - build identity computed offline by the registry.
   * @param {(diagnostic: object) => void} [options.onDiagnostic] - protocol irregularities.
   */
  constructor({ id, target, transport, transcript, config, spawn, fingerprint, onDiagnostic }) {
    this.fingerprint = fingerprint ?? null
    this.id = id
    this.target = target
    this.transport = transport
    this.transcript = transcript
    this.config = config
    // Mutable per-connection policy: a single turn may override the permission
    // mode, and every inbound handler reads the current value.
    this.policy = { ...(config.policy ?? {}) }
    this.spawn = spawn
    this.onDiagnostic = onDiagnostic ?? (() => {})
    this.sessions = new Map()
    this.pending = new Map()
    this.runs = new Map()
    this.activeRuns = new Map()
    this.runCounter = 0
    this.closed = false
    this.exitInfo = null
    this.capability = null

    this.rpc = new JsonRpc({
      write: message => this.transport.write(message),
      onRequest: (method, params, meta) => this.#onRequest(method, params, meta),
      onNotification: (method, params) => this.#onNotification(method, params),
      onDiagnostic: diagnostic => this.onDiagnostic({ connectionId: this.id, ...diagnostic }),
      requestTimeoutMs: config.requestTimeoutMs,
    })

    this.handlers = createClientHandlers({
      policy: this.policy,
      spawn,
      rootsFor: sessionId => this.rootsFor(sessionId),
      ask: request => this.#ask(request),
      onNotice: notice => this.onDiagnostic({ connectionId: this.id, ...notice }),
      limits: { maxBytes: this.policy?.fs?.maxBytes },
    })

    this.exitPromise = Promise.resolve(transport.exitPromise).then(outcome => {
      this.exitInfo = outcome ?? {}
      this.closed = true
      const reason = 'ACP process exited (' + describeExit(this.exitInfo) + ')'
      for (const [sessionId] of this.sessions) this.transcript.markDisconnected(sessionId, reason)
      this.rpc.dispose(reason)
      this.#failPending(reason)
      this.runCounter = this.runCounter
      return this.exitInfo
    })
  }

  /** True when the peer process is still running. */
  get alive() {
    return !this.closed
  }

  /** Client capabilities advertised in initialize. */
  clientCapabilities() {
    return {
      fs: {
        readTextFile: this.config.policy?.fs?.read !== false,
        writeTextFile: this.config.policy?.fs?.write !== false,
      },
      terminal: this.config.policy?.terminal?.enabled !== false,
      // The client cannot reproduce the agent's invocation in a terminal.
      auth: { terminal: false },
      session: { notices: {}, configOptions: { boolean: {} } },
      subagents: {},
      plan: {},
    }
  }

  /**
   * Negotiate the protocol and learn the agent's real capabilities.
   * @param {{signal?: AbortSignal}} [options] - cancellation.
   * @returns {Promise<object>} protocolVersion, agentInfo, capabilities, authMethods.
   */
  async initialize({ signal } = {}) {
    const result = await this.#call('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: this.clientCapabilities(),
      clientInfo: CLIENT_INFO,
    }, { timeoutMs: this.config.connectTimeoutMs, signal })
    const version = result?.protocolVersion
    if (version !== PROTOCOL_VERSION) {
      this.closed = true
      this.transport.close()
      throw new AcpError(ACP_ERROR.PROTOCOL_MISMATCH, 'agent negotiated protocol version ' + String(version) + '; this client implements ' + PROTOCOL_VERSION, { protocolVersion: version, target: this.target.id })
    }
    this.capability = createCapabilityState(result, this.target, this.fingerprint ?? undefined)
    this.capability.raw = result?.agentCapabilities ?? {}
    return {
      connectionId: this.id,
      target: this.target.id,
      protocolVersion: version,
      agentInfo: this.capability.agentInfo,
      authMethods: this.capability.authMethods,
      capabilities: summarize(this.capability),
    }
  }

  /** Capability summary for this connection. */
  capabilitySummary() {
    return this.capability ? summarize(this.capability) : null
  }

  /** Effective verdict for one method. */
  verdictFor(method) {
    return verdictFor(this.capability, method)
  }

  /**
   * Refuse a method the peer demonstrably does not implement, naming the evidence.
   * @param {string} method - ACP method.
   */
  assertSupported(method) {
    const resolved = verdictFor(this.capability, method)
    if (resolved.verdict === VERDICT.UNSUPPORTED) {
      throw new AcpError(ACP_ERROR.METHOD_UNSUPPORTED, this.target.id + ' does not support ' + method, { method, source: resolved.source, evidence: resolved.evidence })
    }
    if (resolved.verdict === VERDICT.AUTH_REQUIRED) {
      throw new AcpError(ACP_ERROR.AUTH_REQUIRED, this.target.id + ' requires authentication before ' + method, { method, authMethods: this.capability?.authMethods ?? [] })
    }
    return resolved
  }

  /**
   * Create a session.
   * @param {object} options - workspace and MCP setup.
   * @returns {Promise<object>}
   */
  async newSession({ cwd, additionalDirectories = [], systemPrompt, mcpServers = [], signal } = {}) {
    this.assertSupported('session/new')
    if (this.sessions.size >= (this.config.limits?.maxSessionsPerConnection ?? 32)) {
      throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'session limit reached (' + (this.config.limits?.maxSessionsPerConnection ?? 32) + ')')
    }
    const params = { cwd, additionalDirectories, mcpServers }
    if (systemPrompt) {
      const mode = this.capability?.raw?.sessionCapabilities?.systemPrompt
      const resolved = verdictFor(this.capability, 'session/new')
      if (!mode) throw new AcpError(ACP_ERROR.METHOD_UNSUPPORTED, this.target.id + ' does not support systemPrompt on session setup', { capability: 'sessionCapabilities.systemPrompt', source: 'declared' })
      params.systemPrompt = systemPrompt
    }
    const result = await this.#call('session/new', params, { signal })
    const record = this.#registerSession(result?.sessionId, { cwd, additionalDirectories, modes: result?.modes ?? null, configOptions: result?.configOptions ?? null })
    return { sessionId: record.sessionId, modes: record.modes, configOptions: record.configOptions }
  }

  /**
   * Replay an existing session's history.
   * @param {object} options - session id plus workspace.
   * @returns {Promise<object>}
   */
  async loadSession({ sessionId, cwd, additionalDirectories = [], systemPrompt, mcpServers = [], signal } = {}) {
    this.assertSupported('session/load')
    const params = { sessionId, cwd, additionalDirectories, mcpServers }
    if (systemPrompt) params.systemPrompt = systemPrompt
    const result = await this.#call('session/load', params, { signal })
    const record = this.#registerSession(sessionId, { cwd, additionalDirectories, modes: result?.modes ?? null, configOptions: result?.configOptions ?? null })
    this.transcript.registerRoot(sessionId, { cwd, additionalDirectories })
    return { sessionId: record.sessionId, modes: record.modes, configOptions: record.configOptions, replayed: true }
  }

  /**
   * Attach to an existing session without replaying history.
   * @param {object} options - session id plus workspace.
   * @returns {Promise<object>}
   */
  async resumeSession({ sessionId, cwd, additionalDirectories = [], systemPrompt, mcpServers = [], signal } = {}) {
    this.assertSupported('session/resume')
    const params = { sessionId, cwd, additionalDirectories, mcpServers }
    if (systemPrompt) params.systemPrompt = systemPrompt
    const result = await this.#call('session/resume', params, { signal })
    const record = this.#registerSession(sessionId, { cwd, additionalDirectories, modes: result?.modes ?? null, configOptions: result?.configOptions ?? null })
    this.transcript.registerRoot(sessionId, { cwd, additionalDirectories })
    return { sessionId: record.sessionId, modes: record.modes, configOptions: record.configOptions }
  }

  /** List sessions the agent knows for a workspace. */
  async listSessions({ cwd, cursor, signal } = {}) {
    this.assertSupported('session/list')
    const params = {}
    if (cwd !== undefined) params.cwd = cwd
    if (cursor !== undefined && cursor !== null) params.cursor = cursor
    return this.#call('session/list', params, { signal })
  }

  /** Delete a session from the agent's history. */
  async deleteSession({ sessionId, signal } = {}) {
    this.assertSupported('session/delete')
    await this.#call('session/delete', { sessionId }, { signal })
    this.sessions.delete(sessionId)
    this.transcript.forget(sessionId)
    return { sessionId, deleted: true }
  }

  /** Close an active session and free its runtime. */
  async closeSession({ sessionId, signal } = {}) {
    this.assertSupported('session/close')
    await this.#call('session/close', { sessionId }, { signal })
    this.#cancelPendingFor(sessionId, 'session closed')
    this.sessions.delete(sessionId)
    return { sessionId, closed: true }
  }

  /** Switch the session's operating mode. */
  async setMode({ sessionId, modeId, signal } = {}) {
    const record = this.#requireSession(sessionId)
    this.assertSupported('session/set_mode')
    const result = await this.#call('session/set_mode', { sessionId, modeId }, { signal })
    if (record.modes) record.modes.currentModeId = modeId
    return { sessionId, modeId, result: result ?? {} }
  }

  /**
   * Set a session configuration option (model, reasoning level, boolean toggles).
   * @param {object} options - session, option id and value.
   */
  async setConfigOption({ sessionId, configId, value, signal } = {}) {
    const record = this.#requireSession(sessionId)
    this.assertSupported('session/set_config_option')
    const option = (record.configOptions ?? []).find(item => item?.id === configId)
    const params = { sessionId, configId }
    if (option?.type === 'boolean' || typeof value === 'boolean') {
      params.type = 'boolean'
      params.value = Boolean(value)
    } else {
      params.value = String(value)
    }
    const result = await this.#call('session/set_config_option', params, { signal })
    if (Array.isArray(result?.configOptions)) record.configOptions = result.configOptions
    return { sessionId, configId, value: params.value, configOptions: record.configOptions }
  }

  /**
   * Send a prompt and wait for the turn to end.
   * @param {object} options - session, content blocks, timeout and cancellation.
   * @returns {Promise<{runId: string, stopReason: string|null}>}
   */
  async prompt({ sessionId, prompt, timeoutMs, signal } = {}) {
    const record = this.#requireSession(sessionId)
    this.#validatePromptBlocks(prompt)
    if (this.activeRuns.has(sessionId)) {
      throw new AcpError(ACP_ERROR.RUN_CONFLICT, 'session ' + sessionId + ' already has a prompt in flight (' + this.activeRuns.get(sessionId).runId + '); cancel it first', { sessionId })
    }
    this.runCounter += 1
    const runId = 'run-' + this.runCounter
    const run = {
      runId,
      sessionId,
      state: 'running',
      stopReason: null,
      startedAt: Date.now(),
      endedAt: null,
      firstSeq: this.transcript.session(sessionId)?.seq ?? 0,
      lastSeq: null,
      error: null,
      cancelledAt: null,
    }
    this.runs.set(runId, run)
    this.activeRuns.set(sessionId, run)
    if (this.runs.size > 200) {
      const oldest = [...this.runs.keys()][0]
      if (oldest !== runId) this.runs.delete(oldest)
    }
    // The wire request stays pending across a caller-side wait window, so a
    // late stop reason still settles the run instead of being dropped.
    const request = this.#call('session/prompt', { sessionId, prompt }, { timeoutMs: 0, signal })
    run.request = request
    request.then(result => {
      run.state = 'completed'
      run.stopReason = result?.stopReason ?? null
      run.endedAt = Date.now()
      run.lastSeq = this.transcript.session(sessionId)?.seq ?? run.firstSeq
      this.activeRuns.delete(sessionId)
      try { run.onSettled?.() } catch { /* a turn-scoped cleanup must not break settlement */ }
    }, error => {
      if (error instanceof RpcError && error.code === RPC_CODE.CANCELLED) {
        run.state = 'completed'
        run.stopReason = 'cancelled'
      } else {
        run.state = 'failed'
        run.error = toAcpError(error)
      }
      run.endedAt = Date.now()
      run.lastSeq = this.transcript.session(sessionId)?.seq ?? run.firstSeq
      this.activeRuns.delete(sessionId)
      try { run.onSettled?.() } catch { /* a turn-scoped cleanup must not break settlement */ }
    })
    const settlement = request.then(
      result => ({ kind: 'settled', stopReason: result?.stopReason ?? null }),
      error => ({ kind: 'failed', error }),
    )
    if (!timeoutMs || timeoutMs <= 0) {
      const outcome = await settlement
      if (outcome.kind === 'failed') throw outcome.error
      return { runId, stopReason: outcome.stopReason, state: run.state }
    }
    const timer = new Promise(resolve => {
      const handle = setTimeout(() => resolve({ kind: 'wait', }), timeoutMs)
      handle.unref?.()
    })
    const outcome = await Promise.race([settlement, timer])
    if (outcome.kind === 'wait') {
      return { runId, stopReason: null, state: 'running' }
    }
    if (outcome.kind === 'failed') {
      if (outcome.error instanceof AcpError && outcome.error.code === ACP_ERROR.RUN_TIMEOUT) throw outcome.error
      throw outcome.error
    }
    return { runId, stopReason: outcome.stopReason, state: run.state }
  }

  /** Ask the agent to cancel the session's foreground work. */
  cancel({ sessionId, runId } = {}) {
    const target = runId ? [...this.activeRuns.values()].find(run => run.runId === runId) : this.activeRuns.get(sessionId)
    const resolvedId = target?.sessionId ?? sessionId
    if (!resolvedId) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'cancel needs a sessionId or runId')
    this.#cancelPendingFor(resolvedId, 'cancelled by client')
    try { this.rpc.notify('session/cancel', { sessionId: resolvedId }) } catch (error) {
      throw toAcpError(error, ACP_ERROR.DISCONNECTED)
    }
    if (target) target.cancelledAt = Date.now()
    return { sessionId: resolvedId, runId: target?.runId ?? null, cancelled: true }
  }

  /** Answer one pending client-side request (permission or elicitation). */
  answer(requestId, payload) {
    const entry = this.pending.get(String(requestId))
    if (!entry) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'no pending request ' + String(requestId))
    this.pending.delete(String(requestId))
    if (entry.kind === 'permission') {
      const optionId = payload?.optionId ?? null
      entry.resolve(optionId === null ? null : String(optionId))
      return { requestId: entry.requestId, kind: entry.kind, answered: optionId === null ? 'cancelled' : 'selected', optionId }
    }
    const action = payload?.action === 'accept' || payload?.action === 'decline' ? payload.action : 'cancel'
    const response = { action, ...(action === 'accept' && payload?.content !== undefined ? { content: payload.content } : {}) }
    entry.resolve(response)
    return { requestId: entry.requestId, kind: entry.kind, answered: action }
  }

  /** Snapshot of sessions, runs, pending requests and capability verdicts. */
  status() {
    return {
      connectionId: this.id,
      target: this.target.id,
      alive: this.alive,
      exit: this.exitInfo,
      protocolVersion: this.capability?.protocolVersion ?? null,
      agentInfo: this.capability?.agentInfo ?? null,
      capabilities: this.capabilitySummary(),
      sessions: [...this.sessions.values()].map(record => ({
        sessionId: record.sessionId,
        cwd: record.cwd,
        additionalDirectories: record.additionalDirectories,
        modes: record.modes,
        configOptions: record.configOptions,
        run: this.activeRuns.get(record.sessionId)?.runId ?? null,
        seq: this.transcript.session(record.sessionId)?.seq ?? 0,
      })),
      runs: [...this.runs.values()].map(run => ({ ...run, error: run.error ? { code: run.error.code, message: run.error.message } : null })),
      pending: this.pendingList(),
      terminals: this.handlers.terminals(),
    }
  }

  /** Pending requests awaiting a client decision. */
  pendingList() {
    return [...this.pending.values()].map(entry => ({
      requestId: String(entry.requestId),
      kind: entry.kind,
      sessionId: entry.sessionId,
      createdAt: entry.createdAt,
      toolCall: entry.toolCall ?? null,
      options: entry.options ?? null,
    }))
  }

  /** Effective root set for a session, following child inheritance. */
  rootsFor(sessionId) {
    const id = String(sessionId)
    const record = this.sessions.get(id)
    if (record) return rootSetOf(record)
    let view = this.transcript.session(id)
    if (!view) return null
    for (let depth = 0; depth < 8 && view; depth += 1) {
      if (typeof view.cwd === 'string' && view.cwd.length > 0) {
        return rootSetOf({ cwd: view.cwd, additionalDirectories: view.additionalDirectories })
      }
      if (view.parentId === null || view.parentId === undefined) break
      view = this.transcript.session(view.parentId)
    }
    return null
  }

  /** Session record (throws when unknown). */
  session(sessionId) {
    return this.#requireSession(sessionId)
  }

  /** Has a session record on this connection. */
  hasSession(sessionId) {
    return this.sessions.has(String(sessionId))
  }

  /** Register a session this client created, loaded or resumed. */
  registerRemoteSession(sessionId, info = {}) {
    return this.#registerSession(sessionId, info)
  }

  /**
   * Stop immediately: settle pending requests, drop terminal children and kill
   * the process without asking the peer to close sessions first.
   */
  terminate() {
    if (this.closed) return { connectionId: this.id, closed: true, forced: true }
    this.closed = true
    this.#failPending('connection terminated by client')
    try { this.handlers.dispose() } catch { /* terminals are best-effort */ }
    this.rpc.dispose('connection terminated by client')
    try { this.transport.close() } catch { /* already gone */ }
    return { connectionId: this.id, closed: true, forced: true }
  }

  /** Terminate the connection and release its resources. */
  async close() {
    // Mark it dead before tearing down: the transport's exit settles a moment
    // later, and a caller that closes and then reconnects must not be handed
    // this half-closed connection as "still alive".
    this.closed = true
    for (const sessionId of this.sessions.keys()) this.#cancelPendingFor(sessionId, 'connection closing')
    this.#failPending('connection closed by client')
    try { this.handlers.dispose() } catch { /* terminals are best-effort */ }
    this.rpc.dispose('connection closed by client')
    this.transport.close()
    return { connectionId: this.id, closed: true }
  }

  #registerSession(sessionId, info) {
    const id = String(sessionId)
    const record = {
      sessionId: id,
      cwd: info.cwd ?? null,
      additionalDirectories: Array.isArray(info.additionalDirectories) ? info.additionalDirectories : [],
      modes: info.modes ?? null,
      configOptions: info.configOptions ?? null,
      createdAt: Date.now(),
    }
    this.sessions.set(id, record)
    this.transcript.registerRoot(id, { cwd: record.cwd, additionalDirectories: record.additionalDirectories })
    return record
  }

  #requireSession(sessionId) {
    const record = this.sessions.get(String(sessionId))
    if (!record) throw new AcpError(ACP_ERROR.SESSION_UNKNOWN, 'unknown session ' + String(sessionId) + ' on connection ' + this.id, { sessionId })
    return record
  }

  #validatePromptBlocks(prompt) {
    if (!Array.isArray(prompt) || prompt.length === 0) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'prompt must be a non-empty content block array')
    const caps = this.capability?.raw?.promptCapabilities ?? {}
    for (const block of prompt) {
      if (!block || typeof block.type !== 'string') throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'each prompt block needs a type')
      if (block.type === 'image' && !caps.image) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'agent does not declare image prompt support')
      if (block.type === 'audio' && !caps.audio) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'agent does not declare audio prompt support')
      if (block.type === 'resource' && !caps.embeddedContext) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'agent does not declare embedded context support')
    }
  }

  #ask(request) {
    return new Promise((resolve, reject) => {
      const key = String(request.requestId)
      if (this.pending.has(key)) { reject(new AcpError(ACP_ERROR.INVALID_REQUEST, 'duplicate inbound request id ' + key)); return }
      const timer = setTimeout(() => {
        if (!this.pending.has(key)) return
        // Answer in-band: a permission request expects an outcome object, and the
        // handler must not also emit an error response for the same id.
        this.pending.delete(key)
        resolve(request.kind === 'permission' ? null : { action: 'cancel' })
      }, this.config.requestTimeoutMs ?? 60000)
      timer.unref?.()
      this.pending.set(key, {
        ...request,
        kind: request.kind,
        createdAt: Date.now(),
        resolve: value => {
          clearTimeout(timer)
          resolve(value)
        },
      })
    })
  }

  #cancelPendingFor(sessionId, reason) {
    for (const [key, entry] of this.pending) {
      if (entry.sessionId !== String(sessionId)) continue
      this.pending.delete(key)
      try { this.rpc.respondError(entry.requestId, RPC_CODE.CANCELLED, reason) } catch { /* peer gone */ }
      if (entry.kind === 'permission') entry.resolve(null)
      else entry.resolve({ action: 'cancel' })
    }
  }

  #failPending(reason) {
    for (const [key, entry] of this.pending) {
      this.pending.delete(key)
      if (entry.kind === 'permission') entry.resolve(null)
      else entry.resolve({ action: 'cancel' })
      this.onDiagnostic({ connectionId: this.id, kind: 'pending-request-dropped', requestId: String(entry.requestId), reason })
    }
  }

  async #onRequest(method, params, meta) {
    if (this.closed) throw new RpcError(RPC_CODE.INTERNAL_ERROR, 'connection is closed')
    return this.handlers.handle(method, params, meta)
  }

  #onNotification(method, params) {
    if (method === 'session/update') {
      if (!params || typeof params.sessionId !== 'string' || typeof params.update !== 'object' || params.update === null) {
        this.onDiagnostic({ connectionId: this.id, kind: 'invalid-session-update', params: String(params) })
        return
      }
      this.transcript.append(params.sessionId, params.update)
      return
    }
    if (method === '$/cancel_request') {
      const id = params?.requestId
      const entry = this.pending.get(String(id))
      if (!entry) {
        this.onDiagnostic({ connectionId: this.id, kind: 'cancel-request-unknown', requestId: String(id) })
        return
      }
      this.pending.delete(String(id))
      try { this.rpc.respondError(entry.requestId, RPC_CODE.CANCELLED, 'agent cancelled the request') } catch { /* peer gone */ }
      if (entry.kind === 'permission') entry.resolve(null)
      else entry.resolve({ action: 'cancel' })
      return
    }
    this.onDiagnostic({ connectionId: this.id, kind: 'unknown-notification', method })
  }

  async #call(method, params, options = {}) {
    try {
      const result = await this.rpc.request(method, params, options)
      if (this.capability) noteCall(this.capability, method, { ok: true })
      return result
    } catch (error) {
      if (this.capability) {
        if (error instanceof RpcError) noteCall(this.capability, method, { ok: false, error })
        else if (error instanceof AcpError && error.code === ACP_ERROR.TIMEOUT) noteCall(this.capability, method, { ok: false, timedOut: true })
      }
      throw error
    }
  }
}

/** Human-readable process exit facts. */
function describeExit(info) {
  if (info?.error) return 'spawn error: ' + String(info.error?.message ?? info.error)
  return 'exit code ' + String(info?.code ?? 'null') + (info?.signal ? ', signal ' + info.signal : '')
}

/**
 * Build and initialize one connection from a transport plus a spawn adapter.
 * @param {object} options - see {@link Connection}; also `signal`.
 * @returns {Promise<Connection>}
 */
export async function openConnection({ id, target, transport, transcript, config, spawn, onDiagnostic, signal }) {
  const connection = new Connection({ id, target, transport, transcript, config, spawn, onDiagnostic })
  await connection.initialize({ signal })
  return connection
}