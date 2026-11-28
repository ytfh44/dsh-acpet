/**
 * Target registry: configured ACP servers, executable resolution, build
 * fingerprints, live connections and the profile-scoped capability cache.
 *
 * Connections are keyed by target and reused while alive, so "connect" is
 * idempotent and one agent process serves many sessions — matching ACP's model
 * of one connection with several concurrent sessions.
 *
 * Targets are read through `cfg()` because `targets` is a volatile config
 * field: the plugin page may rewrite the list while this registry is live.
 * @module dsh-acpet/registry
 */

import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { AcpError, ACP_ERROR, toAcpError } from './errors.js'
import { createProcessTransport } from './transport.js'
import { Connection } from './connection.js'
import { createCapabilityStore } from './capability-store.js'
import { fingerprintOf } from './capability.js'
import { cfg, configuredTargets } from './config.js'
import { normalizeTargets } from './targets.js'

/** Material identity of a target: what a live connection must be rebuilt for. */
function identityOf(target) {
  return JSON.stringify([target.command, target.args, target.candidates, target.env])
}

/**
 * @param {object} options - harness context, config and collaborators.
 * @returns {object} registry API.
 */
export function createRegistry({ ctx, config, transcript, spawn, onDiagnostic }) {
  let targets = normalizeTargets(configuredTargets(config))
  const connections = new Map()
  let store = null
  let counter = 0
  const diagnostics = []
  const diagnose = diagnostic => {
    diagnostics.push({ at: Date.now(), ...diagnostic })
    if (diagnostics.length > 100) diagnostics.shift()
    onDiagnostic?.(diagnostic)
  }

  /**
   * Target used when a call names none. A configured id that no longer exists
   * falls back to the first target so a stale default cannot break every call.
   */
  const defaultTargetId = () => {
    const wanted = cfg(config, 'defaultTarget')
    if (wanted !== undefined && wanted !== null && wanted !== '' && targets.some(item => item.id === String(wanted))) return String(wanted)
    return targets[0]?.id ?? null
  }

  const targetOf = targetId => {
    const wanted = String(targetId ?? defaultTargetId() ?? '')
    const target = targets.find(item => item.id === wanted)
    if (!target) throw new AcpError(ACP_ERROR.TARGET_NOT_FOUND, 'unknown ACP target ' + String(targetId ?? wanted), { targets: targets.map(item => item.id) })
    return target
  }

  const workspaceOf = agent => {
    const cwd = agent?.session?.header?.cwd
      ?? (typeof agent?.session?.cwd === 'string' ? agent.session.cwd : undefined)
      ?? ctx.workingDirectory?.defaultDirectory
      ?? ctx.workingDirectory?.get?.()
      ?? process.cwd()
    return String(cwd)
  }

  const resolveExecutable = async (command, env = {}) => {
    const runtime = ctx.subprocess
    if (runtime && typeof runtime.resolveExecutable === 'function') {
      return await runtime.resolveExecutable(command, env)
    }
    return command
  }

  /**
   * One capability cache for the profile. Findings describe a build, not a
   * workspace, so startup probing can inform every session.
   * @returns {object} capability store.
   */
  const storeOf = () => {
    if (store) return store
    const dataDir = cfg(config, 'dataDir') ?? 'dsh-acpet-data'
    const dir = isAbsolute(dataDir) ? String(dataDir) : join(resolveDshHome(), String(dataDir))
    store = createCapabilityStore({ dir, staleAfterMs: cfg(config, 'probe', 'staleAfterMs') ?? 604800000 })
    return store
  }

  return {
    get targets() { return [...targets] },
    defaultTargetId,
    targetOf,
    workspaceOf,
    resolveExecutable,
    diagnose,
    diagnostics() {
      return [...diagnostics]
    },
    /** The profile-scoped capability cache. */
    store() { return storeOf() },
    /** Backward-compatible alias: the cache is no longer per workspace. */
    storeFor() { return storeOf() },
    /**
     * Recompute the target list from the live config refs.
     * @returns {{removed: object[], changed: object[]}} material differences.
     */
    refreshTargets() {
      const raw = cfg(config, 'targets')
      const next = normalizeTargets(configuredTargets(config))
      if (Array.isArray(raw) && raw.length > 0 && next.length !== raw.length) {
        diagnose({ kind: 'targets-ignored', configured: raw.length, kept: next.length })
      }
      const previous = new Map(targets.map(target => [target.id, target]))
      const removed = targets.filter(target => !next.some(item => item.id === target.id))
      const changed = next.filter(target => previous.has(target.id) && identityOf(previous.get(target.id)) !== identityOf(target))
      targets = next
      const wanted = cfg(config, 'defaultTarget')
      if (wanted !== undefined && wanted !== null && wanted !== '' && !next.some(item => item.id === String(wanted))) {
        diagnose({ kind: 'default-target-missing', target: String(wanted) })
      }
      return { removed, changed }
    },
    /**
     * Close live connections whose target definition changed or disappeared.
     * A title-only edit does not reach here.
     * @param {{removed?: object[], changed?: object[]}} change - refresh result.
     * @returns {Promise<string[]>} closed target ids.
     */
    async applyTargetChange(change = {}) {
      const affected = [...(change.removed ?? []), ...(change.changed ?? [])]
      const closed = []
      for (const target of affected) {
        diagnose({
          kind: 'target-config-changed',
          target: target.id,
          reason: (change.removed ?? []).some(item => item.id === target.id) ? 'removed from config' : 'command, args, candidates or env changed',
        })
        const connection = connections.get(target.id)
        if (!connection) continue
        connections.delete(target.id)
        closed.push(target.id)
        try {
          await connection.close()
        } catch (error) {
          diagnose({ kind: 'target-close-failed', target: target.id, error: String(error?.message ?? error) })
        }
      }
      return closed
    },
    /** Build identity for one target, computed without spawning it. */
    async fingerprintFor(target) {
      let resolved = target.command
      try { resolved = await resolveExecutable(target.command, target.env) } catch { /* fall back to the configured name */ }
      let info = null
      try { info = await stat(resolved) } catch { /* bare PATH names have no stat identity */ }
      return {
        resolved,
        fingerprint: fingerprintOf({ command: resolved, args: target.args, mtimeMs: info?.mtimeMs ?? null, size: info?.size ?? null }),
      }
    },
    /**
     * Cheap availability check used by acp_agents (no process is started).
     * The first resolvable candidate wins; later candidates stay listed so a
     * connect-time fallback is still possible.
     */
    async availability(target) {
      const attempts = []
      for (const candidate of candidatesOf(target)) {
        try {
          // Resolution proves the candidate exists here; a name that does not
          // resolve cannot start, so the fallback moves on without spawning.
          const resolvedName = await resolveExecutable(candidate, target.env)
          const { resolved, fingerprint } = await this.fingerprintFor({ ...target, command: resolvedName })
          attempts.push({ command: candidate, resolved, available: true })
          return { available: true, resolved, fingerprint, error: null, candidates: attempts }
        } catch (error) {
          attempts.push({ command: candidate, resolved: null, available: false, error: toAcpError(error, ACP_ERROR.UNAVAILABLE).message })
        }
      }
      const reasons = attempts.map(attempt => attempt.command + ': ' + attempt.error).join('; ')
      return { available: false, resolved: null, fingerprint: null, error: reasons || 'no candidate executable resolved', candidates: attempts }
    },
    /** Live connection for a target, if any. */
    connectionFor(targetId) {
      return connections.get(String(targetId)) ?? null
    },
    get(connectionId) {
      const direct = connections.get(connectionId)
      const byId = direct ?? [...connections.values()].find(item => item.id === connectionId)
      if (!byId) throw new AcpError(ACP_ERROR.CONNECTION_UNKNOWN, 'unknown connection ' + String(connectionId), { connectionId })
      return byId
    },
    list() {
      return [...connections.values()].map(connection => ({
        connectionId: connection.id,
        target: connection.target.id,
        alive: connection.alive,
        protocolVersion: connection.capability?.protocolVersion ?? null,
      }))
    },
    /**
     * Start (or reuse) one ACP connection to a target.
     * @param {object} options - target, workspace and cancellation.
     * @returns {Promise<{connection: object, reused: boolean, resolved: string, fingerprint: string}>}
     */
    async connect({ target: targetId, cwd, signal } = {}) {
      const target = targetOf(targetId)
      const existing = connections.get(target.id)
      if (existing?.alive) return { connection: existing, reused: true, resolved: existing.resolved, fingerprint: existing.fingerprint, attempts: existing.candidateAttempts ?? [] }
      const workingDirectory = cwd ? String(cwd) : workspaceOf(undefined)
      const attempts = []
      let lastError = null
      for (const candidate of candidatesOf(target)) {
        let connection = null
        let transport = null
        const inbox = []
        let resolved = candidate
        let fingerprint = null
        try {
          const identity = await this.fingerprintFor({ ...target, command: candidate })
          resolved = identity.resolved
          fingerprint = identity.fingerprint
          transport = createProcessTransport({
            spawn,
            command: resolved,
            args: target.args,
            cwd: workingDirectory,
            env: { ...target.env },
            graceMs: 2000,
            onLine: line => { if (connection) connection.rpc.receive(line); else inbox.push(line) },
            onStderr: text => diagnose({ kind: 'stderr', target: target.id, text: String(text).slice(0, 2048) }),
            onExit: outcome => diagnose({ kind: 'process-exit', target: target.id, outcome }),
          })
          counter += 1
          connection = new Connection({
            id: 'conn-' + counter,
            target,
            transport,
            transcript,
            config,
            spawn,
            fingerprint,
            onDiagnostic: diagnostic => diagnose({ target: target.id, ...diagnostic }),
          })
          connection.resolved = resolved
          for (const line of inbox.splice(0)) connection.rpc.receive(line)
          await connection.initialize({ signal })
          connection.candidateAttempts = attempts
          connections.set(target.id, connection)
          return { connection, reused: false, resolved, fingerprint, attempts }
        } catch (error) {
          const failure = toAcpError(error, ACP_ERROR.SPAWN_FAILED)
          lastError = failure
          attempts.push({ command: candidate, resolved, error: failure.code + ': ' + failure.message })
          try { connection?.close() } catch { /* already gone */ }
          try { transport?.close() } catch { /* already gone */ }
          const recoverable = [ACP_ERROR.SPAWN_FAILED, ACP_ERROR.UNAVAILABLE, ACP_ERROR.DISCONNECTED].includes(failure.code)
          if (!recoverable) throw failure
        }
      }
      const reason = lastError === null ? '' : ' (' + lastError.code + ': ' + lastError.message + ')'
      throw new AcpError(ACP_ERROR.UNAVAILABLE, 'no candidate executable for ' + target.id + ' could be started' + reason, {
        target: target.id,
        attempts,
        lastError: lastError ? { code: lastError.code, message: lastError.message } : null,
      })
    },
    /** Terminate one connection. */
    async disconnect(connectionId) {
      const connection = this.get(connectionId)
      await connection.close()
      for (const [targetId, candidate] of connections) {
        if (candidate === connection) connections.delete(targetId)
      }
      return { connectionId, target: connection.target.id, closed: true }
    },
    /** Forget one connection record (the caller already stopped the process). */
    drop(connectionId) {
      const connection = this.get(connectionId)
      for (const [targetId, candidate] of connections) {
        if (candidate === connection) connections.delete(targetId)
      }
      return { connectionId, target: connection.target.id, dropped: true }
    },
    /** Terminate every connection (plugin disposal). */
    async disposeAll() {
      for (const [targetId, connection] of [...connections]) {
        try { await connection.close() } catch (error) { diagnose({ kind: 'close-failed', target: targetId, error: String(error) }) }
        connections.delete(targetId)
      }
    },
    async mkdirp(path) {
      await mkdir(path, { recursive: true })
    },
  }
}

/** Ordered candidate executables for one target, de-duplicated. */
function candidatesOf(target) {
  return [target.command, ...(target.candidates ?? [])]
    .filter((candidate, index, list) => typeof candidate === 'string' && candidate.length > 0 && list.indexOf(candidate) === index)
}

/**
 * Resolve the harness home the way the harness does, without importing a
 * shipped package: an explicit $DSH_HOME wins, then ~/.dsh. Blank values are
 * treated as unset so a stray empty variable cannot point data at the cwd.
 * @returns {string} absolute home directory.
 */
function resolveDshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured.length > 0 ? configured : join(homedir(), '.dsh')
}
