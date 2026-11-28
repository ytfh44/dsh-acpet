/**
 * Orchestration between model-facing operations and the ACP machinery.
 *
 * This module owns the judgement calls the protocol leaves to the client:
 * which connection a call means, whether a prompt waits or becomes a background
 * job, what a "running" answer looks like when the wait window closes, and how a
 * subagent tree is read back. Tools stay thin so their schemas and this logic
 * never drift apart.
 * @module dsh-acpet/service
 */

import { AcpError, ACP_ERROR, toAcpError } from './errors.js'
import { summarize } from './capability.js'
import { PERMISSION_MODE } from './policy.js'
import { cfg } from './config.js'
import { getShared } from './shared.js'

/** Build the prompt content blocks a caller asked for. */
export function promptBlocks(prompt) {
  if (typeof prompt === 'string') return [{ type: 'text', text: prompt }]
  if (Array.isArray(prompt)) return prompt
  return null
}

/**
 * @param {object} options - collaborators.
 * @returns {object} service API consumed by tool definitions.
 */
export function createService({ ctx, config, transcript, registry, prober, autoProbe }) {
  const workspace = agent => registry.workspaceOf(agent)
  const defaultTargetId = () => registry.defaultTargetId?.() ?? cfg(config, 'defaultTarget') ?? registry.targets[0]?.id ?? null

  const lookupConnection = ({ connectionId, target } = {}) => {
    if (connectionId) return registry.get(String(connectionId))
    const targetId = target ?? defaultTargetId()
    return registry.connectionFor(targetId)
  }

  const kennelOf = () => getShared('kennel') ?? (typeof ctx.get === 'function' ? ctx.get('acpetKennel') : null)
  const kennelActive = () => {
    const kennel = kennelOf()
    return kennel && kennel.ready === true ? kennel : null
  }

  /**
   * Resolve the connection a call means, plus the dog that owns it when the
   * pack is enabled. The pack is soft: without it every call keeps today's
   * single-agent behaviour.
   */
  const resolveConnection = async (agent, { connectionId, target, dog } = {}) => {
    if (connectionId) return { connection: registry.get(String(connectionId)), dog: null }
    const kennel = kennelActive()
    if (kennel) {
      const record = dog ? await kennel.resolve(agent, dog) : await kennel.ensureDefault(agent, {})
      const bound = await kennel.connection(agent, record.name)
      return { connection: bound.connection, dog: record.name }
    }
    if (dog) {
      throw new AcpError(ACP_ERROR.METHOD_UNSUPPORTED, 'Kennel is not enabled; enable the dsh-acpet-kennel row to use named dogs')
    }
    const targetId = target ?? defaultTargetId()
    const existing = registry.connectionFor(targetId)
    if (existing?.alive) return { connection: existing, dog: null }
    const opened = await registry.connect({ target: targetId, cwd: workspace(agent) })
    return { connection: opened.connection, dog: null }
  }

  /** The connection alone, for callers that do not care who owns it. */
  const connectionOf = async (agent, args) => (await resolveConnection(agent, args)).connection

  /** Record a session the tool row just created on a dog. */
  const noteKennelSession = async (dogName, sessionId) => {
    const kennel = kennelActive()
    if (!kennel || !dogName || !sessionId) return
    try { await kennel.noteSession(dogName, sessionId) } catch { /* bookkeeping is best-effort */ }
  }

  const sessionSummary = (connection, sessionId) => {
    const view = transcript.session(sessionId)
    if (!view) return null
    const lastAgent = view.messages.filter(message => message.role === 'agent').at(-1)
    return {
      sessionId: view.sessionId,
      title: view.title,
      seq: view.seq,
      truncated: view.truncated,
      usage: view.usage,
      lastAgentText: lastAgent?.text ?? null,
      messageCount: view.messages.length,
      toolCallCount: view.toolCalls.length,
      planCount: view.plan.length,
      children: view.children.length,
    }
  }

  const runSummary = (connection, runId) => {
    const run = [...connection.runs.values()].find(item => item.runId === runId) ?? null
    if (!run) return null
    return {
      runId: run.runId,
      sessionId: run.sessionId,
      state: run.state,
      stopReason: run.stopReason,
      error: run.error ? { code: run.error.code, message: run.error.message } : null,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
    }
  }

  return {
    /** Target id used when a call names none; also names the hint's refresh. */
    defaultTargetId,

    /** Configured targets with availability and cached capability findings. */
    async agents(agent) {
      const store = registry.store()
      const targets = []
      for (const target of registry.targets) {
        const availability = await registry.availability(target)
        const connection = registry.connectionFor(target.id)
        let cache = null
        if (availability.fingerprint) {
          const cached = await store.get(target.id, availability.fingerprint)
          if (cached.entry) cache = { ...summarize(cached.entry.state), stale: cached.stale, at: cached.entry.at }
        }
        targets.push({
          id: target.id,
          title: target.title,
          command: target.command,
          args: target.args,
          available: availability.available,
          resolved: availability.resolved,
          error: availability.error,
          fingerprint: availability.fingerprint,
          candidates: availability.candidates ?? [],
          connected: Boolean(connection?.alive),
          connectionId: connection?.id ?? null,
          capability: cache,
          autoProbe: autoProbe?.stateOf(target.id) ?? { state: 'idle' },
        })
      }
      return {
        defaultTarget: defaultTargetId(),
        workspace: workspace(agent),
        targets,
        cache: await store.list().catch(() => []),
      }
    },

    /** Dynamic capability probe. */
    async probe(agent, args) {
      const target = args.target ?? defaultTargetId()
      const depth = args.depth ?? cfg(config, 'probe', 'defaultDepth') ?? 'shallow'
      const result = await prober.probe({
        target,
        depth,
        deep: args.deep === true,
        refresh: args.refresh === true,
        cwd: args.cwd,
        agent,
      })
      if (target) autoProbe?.recordManual(target, result)
      return result
    },

    /** Open (or reuse) a connection, optionally creating a session immediately. */
    async connect(agent, args) {
      const kennel = kennelActive()
      if (kennel && !args.connectionId) {
        const record = args.dog
          ? await kennel.resolve(agent, args.dog)
          : await kennel.ensureDefault(agent, { target: args.target, cwd: args.cwd })
        const bound = await kennel.connection(agent, record.name)
        const connection = bound.connection
        const result = {
          connectionId: connection.id,
          target: connection.target.id,
          reused: true,
          resolved: connection.resolved ?? null,
          fingerprint: connection.capability?.fingerprint ?? null,
          attempts: [],
          protocolVersion: connection.capability?.protocolVersion ?? null,
          agentInfo: connection.capability?.agentInfo ?? null,
          authMethods: connection.capability?.authMethods ?? [],
          capabilities: connection.capabilitySummary?.() ?? null,
          session: null,
          dog: record.name,
        }
        if (args.session) {
          const options = args.session === true ? {} : args.session
          const created = await connection.newSession({
            cwd: options.cwd ?? record.cwd,
            additionalDirectories: options.additionalDirectories ?? [],
            systemPrompt: options.systemPrompt,
            mcpServers: options.mcpServers ?? [],
          })
          result.session = created
          await noteKennelSession(record.name, created?.sessionId)
        }
        return result
      }
      const targetId = args.target ?? defaultTargetId()
      const cwd = args.cwd ?? workspace(agent)
      const opened = await registry.connect({ target: targetId, cwd })
      const connection = opened.connection
      const result = {
        connectionId: connection.id,
        target: connection.target.id,
        reused: opened.reused,
        resolved: connection.resolved ?? opened.resolved,
        fingerprint: connection.capability?.fingerprint ?? opened.fingerprint,
        attempts: opened.attempts ?? [],
        protocolVersion: connection.capability?.protocolVersion ?? null,
        agentInfo: connection.capability?.agentInfo ?? null,
        authMethods: connection.capability?.authMethods ?? [],
        capabilities: connection.capabilitySummary(),
        session: null,
      }
      if (args.session) {
        const options = args.session === true ? {} : args.session
        const sessionCwd = options.cwd ?? cwd
        const created = await connection.newSession({
          cwd: sessionCwd,
          additionalDirectories: options.additionalDirectories ?? [],
          systemPrompt: options.systemPrompt,
          mcpServers: options.mcpServers ?? [],
        })
        result.session = created
      }
      return result
    },

    /** Session lifecycle: one action per ACP method. */
    async session(agent, args) {
      const { connection, dog } = await resolveConnection(agent, args)
      const action = args.action
      switch (action) {
        case 'new': {
          const created = await connection.newSession({
            cwd: args.cwd ?? workspace(agent),
            additionalDirectories: args.additionalDirectories ?? [],
            systemPrompt: args.systemPrompt,
            mcpServers: args.mcpServers ?? [],
          })
          await noteKennelSession(dog, created?.sessionId)
          return { connectionId: connection.id, action, ...created }
        }
        case 'load': {
          const cwd = args.cwd ?? workspace(agent)
          return { connectionId: connection.id, action, ...(await connection.loadSession({ sessionId: args.sessionId, cwd, additionalDirectories: args.additionalDirectories ?? [] })) }
        }
        case 'resume': {
          const cwd = args.cwd ?? workspace(agent)
          return { connectionId: connection.id, action, ...(await connection.resumeSession({ sessionId: args.sessionId, cwd, additionalDirectories: args.additionalDirectories ?? [] })) }
        }
        case 'list': {
          const result = await connection.listSessions({ cwd: args.cwd ?? workspace(agent), cursor: args.cursor })
          return { connectionId: connection.id, action, sessions: result?.sessions ?? [], nextCursor: result?.nextCursor ?? null }
        }
        case 'close':
          return { connectionId: connection.id, action, ...(await connection.closeSession({ sessionId: args.sessionId })) }
        case 'delete':
          return { connectionId: connection.id, action, ...(await connection.deleteSession({ sessionId: args.sessionId })) }
        case 'set_mode':
          return { connectionId: connection.id, action, ...(await connection.setMode({ sessionId: args.sessionId, modeId: args.modeId })) }
        case 'set_config_option':
          return { connectionId: connection.id, action, ...(await connection.setConfigOption({ sessionId: args.sessionId, configId: args.configId, value: args.value })) }
        default:
          throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'unknown session action ' + String(action))
      }
    },

    /** Send a prompt, either waiting for the turn or handing it to a background job. */
    async prompt(agent, exec, args) {
      const { connection, dog } = await resolveConnection(agent, args)
      const prompt = promptBlocks(args.prompt)
      if (!prompt) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'prompt must be a string or a content block array')
      let sessionId = args.sessionId
      if (!sessionId) {
        const created = await connection.newSession({ cwd: args.cwd ?? workspace(agent), additionalDirectories: args.additionalDirectories ?? [], mcpServers: [] })
        sessionId = created.sessionId
        await noteKennelSession(dog, sessionId)
      }
      if (args.model) {
        const record = connection.sessions.get(String(sessionId))
        const hasModelOption = (record?.configOptions ?? []).some(option => option?.id === 'model')
        if (!hasModelOption) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'this session offers no model config option')
        await connection.setConfigOption({ sessionId, configId: 'model', value: args.model })
      }
      const override = args.policy
      const previous = connection.policy?.permissions
      if (override && Object.values(PERMISSION_MODE).includes(override)) connection.policy.permissions = override
      const restore = () => { if (override) connection.policy.permissions = previous }

      const describe = async () => {
        const summary = sessionSummary(connection, sessionId)
        const run = runSummary(connection, currentRunId)
        return { ...(summary ?? {}), run }
      }

      let currentRunId = null
      if (args.background === true) {
        const jobs = ctx.get('jobs')
        if (!jobs || typeof jobs.start !== 'function') {
          restore()
          throw new AcpError(ACP_ERROR.METHOD_UNSUPPORTED, 'background prompts need the harness jobs service, which this composition does not provide')
        }
        const label = 'ACP ' + connection.target.id + ' prompt on ' + sessionId
        const owner = exec?.agent?.session?.id
        let jobId
        try {
          jobId = jobs.start({
            kind: 'acp-run',
            label,
            owner,
            run: handle => {
              let cancelled = false
              const promptPromise = connection.prompt({ sessionId, prompt, timeoutMs: 0 })
              currentRunId = null
              handle.updateProgress('running')
              const pump = setInterval(() => {
                const view = transcript.session(sessionId)
                if (!view) return
                handle.updateProgress('running · ' + view.messages.length + ' messages · ' + view.toolCalls.length + ' tools')
              }, 1000)
              pump.unref?.()
              const done = promptPromise.then(async result => {
                clearInterval(pump)
                restore()
                const summary = await describe()
                const text = summary?.lastAgentText ?? ''
                if (text) handle.append(text.trim() + (text.endsWith('\n') ? '' : '\n'))
                return { status: 'completed', detail: 'stopReason: ' + String(result?.stopReason ?? 'unknown'), result: JSON.stringify({ sessionId, ...summary, ...result }) }
              }, error => {
                clearInterval(pump)
                restore()
                const failure = toAcpError(error)
                handle.append('[acp] prompt failed: ' + failure.message + '\n')
                return { status: cancelled ? 'killed' : 'failed', detail: failure.code + ': ' + failure.message }
              })
              return {
                cancel: () => {
                  cancelled = true
                  try { connection.cancel({ sessionId }) } catch { /* the peer may be gone */ }
                },
                done,
              }
            },
          })
        } catch (error) {
          restore()
          throw toAcpError(error, ACP_ERROR.FAILED)
        }
        return {
          connectionId: connection.id,
          sessionId,
          jobId,
          runId: null,
          state: 'background',
          stopReason: null,
          jobHint: 'read progress with the jobs tool; the job settles when the turn ends',
        }
      }

      const waitMs = clamp(args.waitMs ?? cfg(config, 'promptWaitMs') ?? 120000, 0, cfg(config, 'maxPromptWaitMs') ?? 1800000)
      let restoreDeferred = false
      try {
        const result = await connection.prompt({ sessionId, prompt, timeoutMs: waitMs, signal: exec?.signal })
        currentRunId = result.runId
        if (result.state === 'running' && override) {
          // The wait window closed but the turn is still running: keep the turn's
          // permission policy until it settles, or the rest of the turn silently
          // reverts to the connection default.
          const run = [...connection.runs.values()].find(item => item.runId === result.runId)
          if (run) { run.onSettled = restore; restoreDeferred = true } else restore()
        }
        const summary = await describe()
        return {
          connectionId: connection.id,
          sessionId,
          runId: result.runId,
          jobId: null,
          state: result.state,
          stopReason: result.stopReason,
          summary,
        }
      } catch (error) {
        const failure = toAcpError(error, ACP_ERROR.FAILED)
        const extra = failure.code === ACP_ERROR.RUN_TIMEOUT ? { state: 'running', hint: 'the turn is still running; poll acp_status or cancel it' } : {}
        throw new AcpError(failure.code, failure.message, { sessionId, connectionId: connection.id, target: connection.target.id, ...extra })
      } finally {
        if (!restoreDeferred) restore()
      }
    },

    /** Cancel a run, a session's turn, or one subagent's work. */
    async cancel(agent, args) {
      const connection = await connectionOf(agent, args)
      if (args.childId) {
        const view = transcript.session(args.childId)
        if (!view) throw new AcpError(ACP_ERROR.SESSION_UNKNOWN, 'unknown subagent session ' + String(args.childId))
        const cap = transcript.children(args.sessionId ?? view.parentId ?? '')?.find(child => child.sessionId === String(args.childId))
        if (!cap?.capabilities || cap.capabilities.cancel === undefined || cap.capabilities.cancel === null) {
          throw new AcpError(ACP_ERROR.METHOD_UNSUPPORTED, 'subagent ' + args.childId + ' did not advertise cancel support')
        }
        connection.rpc.notify('session/cancel', { sessionId: String(args.childId) })
        return { connectionId: connection.id, childId: String(args.childId), cancelled: true }
      }
      const result = connection.cancel({ sessionId: args.sessionId, runId: args.runId })
      return { connectionId: connection.id, ...result }
    },

    /** Connection, session, run, pending-request and subagent snapshot. */
    async status(agent, args) {
      const connections = []
      const ids = []
      if (args.connectionId) ids.push(String(args.connectionId))
      else if (args.target) {
        const connection = registry.connectionFor(args.target)
        if (connection) ids.push(connection.id)
      } else {
        for (const item of registry.list()) ids.push(item.connectionId)
      }
      for (const id of ids) {
        const connection = registry.get(id)
        const status = connection.status()
        if (args.sessionId) {
          status.session = sessionSummary(connection, args.sessionId)
          status.children = transcript.children(args.sessionId)
          status.events = transcript.events(args.sessionId, { since: 0, limit: 1 })
        }
        connections.push(status)
      }
      return {
        workspace: workspace(agent),
        connections,
        autoProbe: autoProbe?.snapshot() ?? {},
        sessions: transcript.all().map(view => ({
          sessionId: view.sessionId,
          parentId: view.parentId,
          unannounced: view.unannounced,
          title: view.title,
          seq: view.seq,
          usage: view.usage,
          messages: view.messages.length,
          toolCalls: view.toolCalls.length,
          children: view.children.length,
        })),
        diagnostics: [...transcript.diagnostics(), ...registry.diagnostics()],
        probeCache: await registry.store().list().catch(() => []),
      }
    },

    /** Incremental transcript page. */
    async updates(agent, args) {
      // Read-only views never spawn an agent just to show history.
      let connection = null
      try { connection = lookupConnection(args) } catch { connection = null }
      const page = transcript.events(args.sessionId, { since: args.since ?? 0, limit: args.limit ?? 100, types: args.types })
      if (!connection && !transcript.session(args.sessionId)) throw new AcpError(ACP_ERROR.SESSION_UNKNOWN, 'unknown session ' + String(args.sessionId))
      return {
        connectionId: connection?.id ?? null,
        sessionId: args.sessionId,
        since: args.since ?? 0,
        nextSeq: page.nextSeq,
        truncated: page.truncated,
        events: page.events,
        session: connection ? sessionSummary(connection, args.sessionId) : transcript.session(args.sessionId),
      }
    },

    /** Inspect the subagents an agent exposed as child sessions. */
    async subagents(agent, args) {
      let connection = null
      try { connection = lookupConnection(args) } catch { connection = null }
      if (!connection && !transcript.session(args.sessionId)) throw new AcpError(ACP_ERROR.SESSION_UNKNOWN, 'unknown session ' + String(args.sessionId))
      const children = transcript.children(args.sessionId)
      if (args.action === 'get') {
        const child = children.find(item => item.sessionId === String(args.childId))
        if (!child) throw new AcpError(ACP_ERROR.SESSION_UNKNOWN, 'session ' + args.sessionId + ' has no subagent ' + String(args.childId))
        return { connectionId: connection?.id ?? null, action: 'get', child }
      }
      return {
        connectionId: connection?.id ?? null,
        action: 'list',
        sessionId: args.sessionId,
        count: children.length,
        subagentsExposed: children.length > 0,
        children,
      }
    },

    /** Answer a pending permission or elicitation request. */
    async answer(agent, args) {
      const connections = args.connectionId
        ? [registry.get(String(args.connectionId))]
        : [...registry.list()].map(item => registry.get(item.connectionId))
      // Request ids are per connection, so the same id may exist on two peers.
      // Guessing there would answer the wrong agent; refuse and name the candidates.
      if (!args.connectionId && args.requestId) {
        const holders = connections.filter(connection => connection.pendingList().some(item => item.requestId === String(args.requestId)))
        if (holders.length > 1) {
          throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'request id ' + String(args.requestId) + ' is pending on several connections; pass connectionId', {
            candidates: holders.map(connection => ({ connectionId: connection.id, target: connection.target.id, kind: connection.pendingList().find(item => item.requestId === String(args.requestId))?.kind })),
          })
        }
      }
      for (const connection of connections) {
        const pending = connection.pendingList()
        const hit = args.requestId ? pending.find(item => item.requestId === String(args.requestId)) : pending[0]
        if (!hit) continue
        if (args.autoPolicy) {
          connection.policy.permissions = args.autoPolicy
          return { connectionId: connection.id, autoPolicy: args.autoPolicy, pending: connection.pendingList() }
        }
        const answer = args.answer ?? {}
        if (hit.kind === 'permission') {
          const optionId = answer.optionId === undefined ? null : answer.optionId
          const result = connection.answer(hit.requestId, { optionId })
          return { connectionId: connection.id, ...result, pending: connection.pendingList() }
        }
        const result = connection.answer(hit.requestId, { action: answer.action ?? 'cancel', content: answer.content })
        return { connectionId: connection.id, ...result, pending: connection.pendingList() }
      }
      throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'no pending request matches' + (args.requestId ? ' ' + String(args.requestId) : ''))
    },

    /** Close sessions and terminate one connection. */
    async disconnect(agent, args) {
      const kennel = kennelActive()
      if (kennel && !args.connectionId) {
        const record = args.dog
          ? await kennel.resolve(agent, args.dog)
          : await kennel.ensureDefault(agent, {})
        const stopped = await kennel.stop(agent, record.name, { force: args.force === true })
        return {
          connectionId: '',
          target: record.target,
          closed: true,
          forced: args.force === true,
          closedSessions: [...(record.acpSessionIds ?? [])],
          dog: record.name,
          state: stopped?.state ?? 'stopped',
        }
      }
      const connection = await connectionOf(agent, args)
      const closed = []
      if (args.closeSessions !== false) {
        for (const record of [...connection.sessions.values()]) {
          try {
            await connection.closeSession({ sessionId: record.sessionId })
            closed.push(record.sessionId)
          } catch {
            // The session may already be gone or close unsupported; the process
            // teardown below still releases it.
          }
        }
      }
      if (args.force === true) {
        connection.terminate()
        registry.drop(connection.id)
        return { connectionId: connection.id, target: connection.target.id, closedSessions: closed, forced: true }
      }
      const result = await registry.disconnect(connection.id)
      return { ...result, closedSessions: closed }
    },
  }
}

/** Clamp a numeric option into an inclusive range. */
function clamp(value, min, max) {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : min
  return Math.min(Math.max(number, min), max)
}
