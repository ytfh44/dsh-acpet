/**
 * The pack: dogs, their processes, and the transitions between states.
 *
 * The Kennel row owns this service and provides it as `acpetKennel`. The tool
 * row reads it through `ctx.get` when it is present; the pack itself borrows
 * the tool row's resolved targets through `acpetCore` so both halves always
 * agree on what a target is.
 * @module dsh-acpet/kennel/service
 */

import { AcpError, ACP_ERROR } from '../errors.js'
import { composeName, isValidBase, toBase } from './names.js'
import {
  DOG_STATE, checkCapacity, countsOf, createDog, markDeadSession, markRunning, markStopped,
  publicDog, splitFor, visibilityOf,
} from './state.js'

/** Verbs the pack accepts for one dog. */
export class KennelError extends AcpError {}

/**
 * @param {object} options - collaborators.
 * @returns {object} the pack service.
 */
export function createKennelService({ ctx, config, core, settings, store, now = () => Date.now(), onDiagnostic }) {
  /** name → record */
  const dogs = new Map()
  /** name → { connection, registry } */
  const live = new Map()
  /** root session id → heel enabled */
  const heel = new Map()
  /** dog name → the walker session allowed to drive it (memory only) */
  const walkerOf = new Map()
  /** dog name → { lastEventAt, cursors: Map<sessionId, seq> } */
  const activity = new Map()
  let seq = 0
  let loaded = false
  let disposed = false
  const listeners = new Set()

  const emit = () => {
    seq += 1
    for (const listener of listeners) {
      try { listener(seq) } catch { /* a broken subscriber must not break the pack */ }
    }
  }

  const persist = async () => {
    try {
      await store.save([...dogs.values()], seq, Object.fromEntries(heel))
    } catch (error) {
      onDiagnostic?.({ kind: 'kennel-store-write-failed', error: String(error?.message ?? error) })
    }
  }

  const ensureLoaded = async () => {
    if (loaded) return
    const document = await store.load()
    seq = Math.max(seq, Number(document.seq) || 0)
    for (const record of document.dogs) {
      // A record that was running when the host exited is stopped now.
      if (record.state === DOG_STATE.RUNNING) record.state = DOG_STATE.STOPPED
      dogs.set(record.name, record)
    }
    for (const [sessionId, enabled] of Object.entries(document.heel ?? {})) {
      if (enabled === true) heel.set(sessionId, true)
    }
    loaded = true
  }

  const viewerOf = agent => {
    const session = agent?.session
    const cwd = session?.header?.cwd
    const sessionId = session?.id ?? session?.header?.id
    if (typeof cwd !== 'string' || cwd.length === 0) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'this session has no working directory; kennel needs one')
    return { sessionId: String(sessionId ?? 'unknown'), cwd }
  }

  const byName = (viewer, name) => {
    const dog = dogs.get(String(name ?? ''))
    if (!dog) throw new KennelError(ACP_ERROR.SESSION_UNKNOWN, 'no dog named ' + String(name))
    const visibility = visibilityOf(dog, viewer, walkerOf.get(dog.name) ?? null)
    if (!visibility) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'dog ' + dog.name + ' is not visible to this session')
    return dog
  }

  const currentCore = () => (typeof core === 'function' ? core() : core)
  const requireCore = () => {
    const value = currentCore()
    if (!value || typeof value.createRegistry !== 'function') {
      throw new KennelError(ACP_ERROR.METHOD_UNSUPPORTED, 'the dsh-acpet tool row is disabled; enable it to run dogs')
    }
    return value
  }

  /** Registry + connection for one dog, created on first use. */
  const runtimeOf = dog => {
    const existing = live.get(dog.name)
    if (existing) return existing
    const runtime = requireCore()
    const registry = runtime.createRegistry()
    const entry = { registry, connection: null }
    live.set(dog.name, entry)
    return entry
  }

  const connectDog = async dog => {
    const entry = runtimeOf(dog)
    if (entry.connection?.alive) return entry.connection
    const opened = await entry.registry.connect({ target: dog.target, cwd: dog.cwd })
    entry.connection = opened.connection
    return opened.connection
  }

  const limits = () => ({
    maxPerSession: Number(settings().maxRunningPerSession) || 8,
    maxGlobal: Number(settings().maxRunningGlobal) || 16,
  })

  const graceMs = () => Number(settings().stopGraceMs) || 15000

  /** Graceful stop: cancel each session, close them, then terminate. */
  const stopDog = async (dog, { force = false } = {}) => {
    const entry = live.get(dog.name)
    if (!entry) {
      markStopped(dog, now())
      return { cancelled: [] }
    }
    const cancelled = []
    if (!force && entry.connection?.alive) {
      for (const sessionId of dog.acpSessionIds) {
        try { entry.registry.diagnose?.({ kind: 'kennel-cancel', dog: dog.name, sessionId }) } catch { /* diagnostics are best-effort */ }
        try { await entry.connection.cancel({ sessionId }) } catch { /* the peer may already be gone */ }
        cancelled.push(sessionId)
      }
    }
    try { await entry.registry.disconnect(entry.connection?.id ?? '', { force }) } catch { /* already gone */ }
    try { await entry.registry.disposeAll() } catch { /* already gone */ }
    live.delete(dog.name)
    markStopped(dog, now())
    return { cancelled }
  }

  /** Project the pack for an explicit viewer (the stream has no agent). */
  const listedFor = async viewer => {
    await ensureLoaded()
    const split = splitFor(dogs.values(), viewer, name => walkerOf.get(name) ?? null)
    return {
      own: split.own.map(dog => publicDog(dog, now())),
      adoptable: split.adoptable.map(dog => publicDog(dog, now(), { adoptable: true })),
      counts: countsOf(split),
    }
  }

  return {
    get ready() { return true },
    get seq() { return seq },

    /** Load persisted records once; the tool row calls this before anything else. */
    async init() { await ensureLoaded() },

    /** All records for a viewer, split by visibility. */
    async list(agent) {
      return listedFor(viewerOf(agent))
    },

    /** Same projection for a caller that only has a session id and its cwd. */
    async listFor(viewer) {
      return listedFor(viewer)
    },

    /** Snapshot used by the stream and by `status`. */
    async snapshot(agent) {
      return { seq, ...(await listedFor(viewerOf(agent))) }
    },

    /** Snapshot for an explicit viewer. */
    async snapshotFor(viewer) {
      return { seq, ...(await listedFor(viewer)) }
    },

    /** Resolve a dog the viewer may act on. */
    async resolve(agent, name) {
      await ensureLoaded()
      return byName(viewerOf(agent), name)
    },

    /** The viewer's default dog, created on first use when allowed. */
    async ensureDefault(agent, { target, cwd } = {}) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const own = [...dogs.values()].filter(dog => dog.ownerSessionId === viewer.sessionId)
      const running = own.find(dog => dog.state === DOG_STATE.RUNNING)
      if (running) return running
      if (own.length > 0) return own[0]
      const runtime = requireCore()
      const chosen = target ?? runtime.defaultTargetId?.()
      if (!chosen) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'no ACP target is configured')
      const name = composeName(toBase(chosen), candidate => dogs.has(candidate), now())
      const dog = createDog({ name, target: chosen, cwd: cwd ?? viewer.cwd, ownerSessionId: viewer.sessionId, ownerCwd: viewer.cwd, now: now() })
      dogs.set(name, dog)
      emit()
      await persist()
      return dog
    },

    /** Start a new dog. */
    async start(agent, { target, name, cwd } = {}) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const runtime = requireCore()
      const chosen = target ?? runtime.defaultTargetId?.()
      if (!chosen) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'target is required')
      const capacity = checkCapacity(dogs.values(), viewer, limits())
      if (!capacity.ok) throw new KennelError(ACP_ERROR.INVALID_REQUEST, capacity.reason, { candidates: capacity.candidates })
      const base = name === undefined || name === null || name === '' ? toBase(chosen) : String(name)
      if (!isValidBase(base)) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'invalid dog name: ' + base + ' (lowercase kebab only)')
      const finalName = composeName(base, candidate => dogs.has(candidate), now())
      const dog = createDog({
        name: finalName,
        target: String(chosen),
        cwd: cwd === undefined || cwd === null || cwd === '' ? viewer.cwd : String(cwd),
        ownerSessionId: viewer.sessionId,
        ownerCwd: viewer.cwd,
        now: now(),
      })
      dogs.set(dog.name, dog)
      try {
        await connectDog(dog)
        markRunning(dog)
      } catch (error) {
        dogs.delete(dog.name)
        throw error
      }
      emit()
      await persist()
      return dog
    },

    /** Stop a dog; the record survives as `stopped`. */
    async stop(agent, name, { force = false } = {}) {
      await ensureLoaded()
      const dog = byName(viewerOf(agent), name)
      await stopDog(dog, { force })
      emit()
      await persist()
      return dog
    },

    /**
     * Register the walker session that may drive a dog. The dog's owner stays
     * the caller: the walker is a child session and only gains access.
     */
    designateWalker(name, sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      walkerOf.set(String(name), sessionId)
      return sessionId
    },

    /** Drop a walker designation (walker ended). */
    undesignateWalker(name) {
      return walkerOf.delete(String(name))
    },

    /** The walker session designated for a dog, if any. */
    walkerOf(name) {
      return walkerOf.get(String(name)) ?? null
    },

    /**
     * Look up one transcript event for a dog (used to verify evidence refs).
     * @param {string} name - dog name.
     * @param {string} sessionId - ACP session id.
     * @param {number} seq - event sequence.
     * @returns {{found: boolean, kind: string|null}} whether the event exists.
     */
    async dogEvent(name, sessionId, seq) {
      await ensureLoaded()
      const dog = dogs.get(String(name)) ?? null
      if (dog === null) return { found: false, kind: null }
      const transcript = live.get(dog.name)?.connection?.transcript ?? null
      if (transcript === null || dog.state !== DOG_STATE.RUNNING) return { found: false, kind: null }
      try {
        const page = transcript.events(String(sessionId), { since: Math.max(0, Number(seq) - 1), limit: 1 })
        const event = page.events?.[0] ?? null
        return event && Number(event.seq) === Number(seq)
          ? { found: true, kind: typeof event.kind === 'string' ? event.kind : null }
          : { found: false, kind: null }
      } catch {
        return { found: false, kind: null }
      }
    },

    /**
     * Runs the dog's connection has seen (for the "turn ended, nothing shown"
     * signal). ACP reports turn completion only as the prompt response, so this
     * is the one place that fact exists.
     * @param {string} name - dog name.
     * @returns {Promise<Array<{runId: string, sessionId: string, state: string, stopReason: string|null, endedAt: number|null}>>}
     */
    async dogRuns(name) {
      await ensureLoaded()
      const dog = dogs.get(String(name)) ?? null
      if (dog === null) return []
      const connection = live.get(dog.name)?.connection ?? null
      const runs = connection?.runs
      if (!runs || typeof runs.values !== 'function') return []
      return [...runs.values()]
        .filter(run => dog.acpSessionIds.includes(run.sessionId))
        .map(run => ({
          runId: run.runId,
          sessionId: run.sessionId,
          state: run.state,
          stopReason: run.stopReason ?? null,
          endedAt: run.endedAt ?? null,
        }))
    },

    /** Stop a dog on the component's own authority (walker ended, no caller). */
    async stopForSystem(name, reason = 'walker-ended') {
      await ensureLoaded()
      const dog = dogs.get(String(name)) ?? null
      if (dog === null || dog.state !== DOG_STATE.RUNNING) return null
      const wasStoppedByUs = true
      await stopDog(dog, { force: false })
      onDiagnostic?.({ kind: 'kennel-system-stop', dog: dog.name, reason, by: 'kennel', wasStoppedByUs })
      emit()
      await persist()
      return dog
    },

    /**
     * Drain new ACP events for a running dog and report activity facts.
     * Uses the transcript cursors so repeated polls never re-read an event.
     * @param {string} name - dog name.
     * @returns {Promise<{events: object[], lastEventAt: number, toolCalls: number} | null>}
     */
    async pollActivity(name) {
      await ensureLoaded()
      const dog = dogs.get(String(name)) ?? null
      if (dog === null || dog.state !== DOG_STATE.RUNNING) return null
      const liveConnection = live.get(dog.name)?.connection ?? null
      const transcript = liveConnection?.transcript ?? null
      if (transcript === null) return { events: [], lastEventAt: activity.get(dog.name)?.lastEventAt ?? 0, toolCalls: 0 }
      const state = activity.get(dog.name) ?? { lastEventAt: 0, cursors: new Map() }
      const fresh = []
      for (const sessionId of dog.acpSessionIds) {
        const since = state.cursors.get(sessionId) ?? 0
        try {
          const page = transcript.events(sessionId, { since, limit: 200 })
          for (const event of page.events ?? []) {
            fresh.push(event)
            if (event.seq > since) state.cursors.set(sessionId, event.seq)
          }
        } catch (error) {
          onDiagnostic?.({ kind: 'kennel-activity-failed', dog: dog.name, sessionId, error: String(error?.message ?? error) })
        }
      }
      const toolCalls = fresh.filter(event => event.kind === 'tool_call' || event.kind === 'tool_call_update').length
      if (fresh.length > 0) state.lastEventAt = now()
      activity.set(dog.name, state)
      return { events: fresh, lastEventAt: state.lastEventAt, toolCalls }
    },

    /** Restart a stopped dog, restoring its ACP sessions only on evidence. */
    async restart(agent, name) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const dog = byName(viewer, name)
      const runtime = requireCore()
      const probe = await runtime.probeCapability(dog.target)
      const loadable = probe?.supported?.includes('session/load') || probe?.supported?.includes('session/resume')
      if (!loadable) {
        dog.restartable = false
        dog.lastProbe = probe?.evidence ?? dog.lastProbe
        emit()
        await persist()
        throw new KennelError(ACP_ERROR.METHOD_UNSUPPORTED, 'peer does not support session/load or session/resume; ' + dog.name + ' cannot be restarted', {
          evidence: probe?.evidence ?? null,
        })
      }
      const capacity = checkCapacity(dogs.values().filter(item => item.name !== dog.name), viewer, limits())
      if (!capacity.ok) throw new KennelError(ACP_ERROR.INVALID_REQUEST, capacity.reason, { candidates: capacity.candidates })
      const connection = await connectDog(dog)
      const restored = []
      for (const sessionId of dog.acpSessionIds) {
        try {
          if (probe.supported.includes('session/load')) await connection.loadSession({ sessionId, cwd: dog.cwd, additionalDirectories: [] })
          else await connection.resumeSession({ sessionId, cwd: dog.cwd, additionalDirectories: [] })
          restored.push(sessionId)
        } catch (error) {
          onDiagnostic?.({ kind: 'kennel-restart-session-failed', dog: dog.name, sessionId, error: String(error?.message ?? error) })
        }
      }
      if (dog.acpSessionIds.length > 0 && restored.length === 0) {
        markDeadSession(dog, now())
        emit()
        await persist()
        throw new KennelError(ACP_ERROR.SESSION_UNKNOWN, 'none of ' + dog.name + "'s sessions could be restored; it is marked dead_session", { evidence: probe?.evidence ?? null })
      }
      markRunning(dog, restored.length > 0 ? restored : dog.acpSessionIds)
      dog.restartable = true
      dog.lastProbe = probe?.evidence ?? dog.lastProbe
      emit()
      await persist()
      return dog
    },

    /** Take over a stopped dog left by another session in this workspace. */
    async adopt(agent, name) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const dog = byName(viewer, name)
      if (dog.ownerSessionId === viewer.sessionId) return dog
      if (settings().allowAdopt === false) throw new KennelError(ACP_ERROR.METHOD_UNSUPPORTED, 'adoption is disabled by configuration')
      dog.ownerSessionId = viewer.sessionId
      dog.ownerCwd = viewer.cwd
      emit()
      await persist()
      return dog
    },

    /** Rename a dog; the timestamp is recomputed, the base is caller-supplied. */
    async rename(agent, name, base) {
      await ensureLoaded()
      const dog = byName(viewerOf(agent), name)
      if (!isValidBase(String(base ?? ''))) throw new KennelError(ACP_ERROR.INVALID_REQUEST, 'invalid dog base: ' + String(base) + ' (lowercase kebab only)')
      const previous = dog.name
      const next = composeName(String(base), candidate => dogs.has(candidate) && candidate !== previous, now())
      dogs.delete(previous)
      dog.name = next
      dogs.set(next, dog)
      const entry = live.get(previous)
      if (entry) {
        live.delete(previous)
        live.set(next, entry)
      }
      emit()
      await persist()
      return dog
    },

    /** Delete records; ordinary stopped dogs need an explicit state filter. */
    async prune(agent, { olderThanMs = 0, state = 'dead_session', owner } = {}) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const threshold = now() - Number(olderThanMs || 0)
      const removed = []
      for (const dog of [...dogs.values()]) {
        if (dog.ownerSessionId !== viewer.sessionId) continue
        if (state !== null && state !== undefined && dog.state !== state) continue
        if (owner !== undefined && dog.ownerSessionId !== owner) continue
        if (olderThanMs && (dog.stoppedAt ?? dog.createdAt) > threshold) continue
        dogs.delete(dog.name)
        live.delete(dog.name)
        removed.push(dog.name)
      }
      if (removed.length > 0) { emit(); await persist() }
      return removed
    },

    /** Drop one record, stopping its process first when it still runs. */
    async forget(agent, name) {
      await ensureLoaded()
      const dog = byName(viewerOf(agent), name)
      if (dog.state === DOG_STATE.RUNNING) await stopDog(dog, { force: true })
      dogs.delete(dog.name)
      live.delete(dog.name)
      emit()
      await persist()
      return dog
    },

    /** Live connection for one dog (the tool row prompts through this). */
    async connection(agent, name) {
      await ensureLoaded()
      const dog = byName(viewerOf(agent), name)
      if (dog.state !== DOG_STATE.RUNNING) throw new KennelError(ACP_ERROR.INVALID_REQUEST, dog.name + ' is ' + dog.state + '; start or restart it first')
      const connection = await connectDog(dog)
      return { dog, connection, registry: live.get(dog.name).registry }
    },

    /** Record a session id the tool row created for a dog. */
    async noteSession(name, sessionId) {
      const dog = dogs.get(String(name))
      if (!dog) return
      if (!dog.acpSessionIds.includes(sessionId)) dog.acpSessionIds = [...dog.acpSessionIds, sessionId]
      markRunning(dog, dog.acpSessionIds)
      emit()
      await persist()
    },

    /** Whether heel mode is on for one root session. */
    heelEnabled(sessionId) {
      return heel.get(String(sessionId)) === true
    },

    /** Turn heel mode on or off for one root session (durable). */
    async setHeel(sessionId, enabled) {
      const key = String(sessionId)
      if (enabled === true) heel.set(key, true)
      else heel.delete(key)
      emit()
      await persist()
      return this.heelEnabled(key)
    },

    /** Every session with heel enabled (diagnostics and the board). */
    heelSessions() {
      return [...heel.keys()]
    },

    /**
     * Restore ACP sessions of an old dog onto a fresh dog, on evidence only.
     * @param {object} agent - calling agent.
     * @param {string} dogName - the new dog (must be running).
     * @param {string[]} sessionIds - sessions to load/resume.
     * @returns {Promise<string[]>} the sessions actually restored.
     */
    async resumeSessions(agent, dogName, sessionIds) {
      await ensureLoaded()
      const viewer = viewerOf(agent)
      const dog = byName(viewer, dogName)
      if (dog.state !== DOG_STATE.RUNNING) throw new KennelError(ACP_ERROR.INVALID_REQUEST, dog.name + ' is ' + dog.state + '; start it first')
      if (!Array.isArray(sessionIds) || sessionIds.length === 0) return []
      const runtime = requireCore()
      const probe = await runtime.probeCapability(dog.target)
      const supported = probe?.supported ?? []
      const load = supported.includes('session/load')
      const resume = supported.includes('session/resume')
      if (!load && !resume) {
        throw new KennelError(ACP_ERROR.METHOD_UNSUPPORTED, 'peer does not support session/load or session/resume; cannot reuse old sessions', { evidence: probe?.evidence ?? null })
      }
      const connection = await connectDog(dog)
      const restored = []
      for (const sessionId of sessionIds) {
        try {
          if (load) await connection.loadSession({ sessionId, cwd: dog.cwd, additionalDirectories: [], mcpServers: [] })
          else await connection.resumeSession({ sessionId, cwd: dog.cwd, additionalDirectories: [], mcpServers: [] })
          restored.push(String(sessionId))
        } catch (error) {
          onDiagnostic?.({ kind: 'kennel-resume-failed', dog: dog.name, sessionId, error: String(error?.message ?? error) })
        }
      }
      if (restored.length > 0) {
        dog.acpSessionIds = restored
        markRunning(dog, restored)
        dog.lastProbe = probe?.evidence ?? dog.lastProbe
        emit()
        await persist()
      }
      return restored
    },

    /** Record the newest probe verdict on the dog for the board. */
    async noteProbe(name, evidence) {
      const dog = dogs.get(String(name))
      if (!dog) return
      dog.lastProbe = evidence
      emit()
    },

    /** Subscribe to pack changes; returns the disposer. */
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /** Reap everything: the Kennel component is being disabled. */
    async dispose() {
      if (disposed) return
      disposed = true
      const budget = 20000
      const started = now()
      const running = [...dogs.values()].filter(dog => dog.state === DOG_STATE.RUNNING)
      for (const dog of running) {
        if (now() - started > budget) {
          await stopDog(dog, { force: true })
          continue
        }
        const remaining = Math.max(0, budget - (now() - started))
        await Promise.race([
          stopDog(dog, { force: false }),
          new Promise(resolve => setTimeout(resolve, Math.min(remaining, graceMs())).unref?.()),
        ])
        if (dogs.get(dog.name)?.state === DOG_STATE.RUNNING) await stopDog(dog, { force: true })
      }
      for (const entry of live.values()) {
        try { await entry.registry.disposeAll() } catch { /* already gone */ }
      }
      live.clear()
      if (running.length > 0) { emit(); await persist() }
      listeners.clear()
    },
  }
}
