/**
 * Dynamic capability probing: what does this ACP server actually implement?
 *
 * Declaration is the cheapest signal and the weakest. A shallow probe therefore
 * exercises every cheap optional method on throwaway sessions the client owns,
 * and only `deep` spends a model call to observe the update kinds and whether
 * the agent exposes subagents. Every probe is reversible: the client creates the
 * sessions it touches, closes them, and never writes outside a scratch directory.
 * @module dsh-acpet/prober
 */

import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AcpError, ACP_ERROR, toAcpError } from './errors.js'
import { classifyOutcome, noteProbe, summarize, VERDICT } from './capability.js'

const DEPTHS = ['declare', 'shallow', 'full']
const DEEP_PROMPT = 'Reply with exactly: OK'

/**
 * @param {object} options - registry, transcript and config.
 * @returns {{probe: Function, depths: string[]}}
 */
export function createProber({ registry, transcript, config, onDiagnostic }) {
  const now = () => Date.now()
  const deepTimeoutMs = config.probe?.deepTimeoutMs ?? 90000

  const record = (steps, state, method, outcome, detail = {}) => {
    const classified = classifyOutcome(outcome, method)
    const recorded = noteProbe(state, method, outcome)
    const entry = {
      method,
      verdict: classified.verdict,
      evidence: classified.evidence,
      at: now(),
      ...detail,
    }
    // Non-standard codes are real divergences worth reporting: ACP reserves -32601
    // for "not implemented" and -32002 for "no such session".
    const code = classified.evidence?.code
    const text = String(classified.evidence?.message ?? '') + ' ' + JSON.stringify(classified.evidence?.data ?? '')
    if (code === -32603) {
      if (classified.verdict === VERDICT.UNSUPPORTED) entry.quirk = 'answered an unknown method with -32603 instead of -32601'
      else if (/session not found|resource not found|no such session|unknown session/i.test(text)) entry.quirk = 'answered an unknown session with -32603 instead of -32002'
    }
    if (code === -32602 && /session not found|no such session|resource not found/i.test(text)) {
      entry.quirk = 'answered an unknown session with -32602 instead of -32002'
    }
    if (entry.quirk) recorded.quirk = entry.quirk
    steps.push(entry)
    return classified.verdict
  }

  const call = async (connection, steps, state, method, params, { signal, timeoutMs } = {}) => {
    try {
      const result = await connection.rpc.request(method, params, { timeoutMs: timeoutMs ?? config.requestTimeoutMs, signal })
      record(steps, state, method, { ok: true })
      return { ok: true, result }
    } catch (error) {
      const timedOut = error?.code === ACP_ERROR.TIMEOUT
      record(steps, state, method, { ok: false, error, timedOut }, timedOut ? { timedOut: true } : {})
      return { ok: false, error, timedOut }
    }
  }

  const scratchDirectory = async cwd => {
    if (cwd) {
      await mkdir(cwd, { recursive: true })
      return String(cwd)
    }
    const dir = join(tmpdir(), 'dsh-acpet-probe', 'run-' + now())
    await mkdir(dir, { recursive: true })
    return dir
  }

  let tail = Promise.resolve()

  /**
   * Queue one probe behind every earlier probe.
   *
   * Two probes that overlap would share the registry's one connection per
   * target and close it under each other; startup self-probing makes that a
   * normal case rather than a rare one.
   * @param {() => Promise<object>} task - probe to run.
   * @returns {Promise<object>} the probe's result.
   */
  const serial = task => {
    const run = tail.then(task, task)
    tail = run.then(() => {}, () => {})
    return run
  }

  return {
    depths: DEPTHS,
    /**
     * Probe one target and persist what was learned.
     * @param {object} options - target, depth and flags.
     * @returns {Promise<object>} capability report.
     */
    probe(options = {}) {
      return serial(() => probeImpl(options))
    },
  }

  async function probeImpl({ target: targetId, depth = 'shallow', deep = false, refresh = false, cwd, signal, agent } = {}) {
      const wantedDepth = DEPTHS.includes(depth) ? depth : 'shallow'
      const target = registry.targetOf(targetId)
      const store = registry.storeFor(agent)
      const { resolved, fingerprint } = await registry.fingerprintFor(target)

      if (!refresh) {
        const cached = await store.get(target.id, fingerprint)
        if (cached.entry && !cached.stale) {
          return {
            target: target.id,
            depth: wantedDepth,
            deep,
            cached: true,
            cacheAt: cached.entry.at,
            fingerprint,
            resolved,
            capability: summarize(cached.entry.state),
            probe: {
              steps: [],
              updateKinds: cached.entry.state?.lastProbe?.updateKinds ?? [],
              subagentsExposed: cached.entry.state?.lastProbe?.subagentsExposed ?? false,
              notes: ['served from cache; pass refresh: true to re-probe'],
              cachedDepth: cached.entry.state?.lastProbe?.depth ?? null,
            },
          }
        }
        if (cached.stale) onDiagnostic?.({ kind: 'probe-cache-stale', target: target.id })
      }

      const started = now()
      const steps = []
      const notes = []
      const updateKinds = new Set()
      let connection
      let ownsConnection = false
      /**
       * Close a connection this probe opened and drop its registry record, so
       * a finished probe leaves no "connected but dead" entry behind.
       */
      const releaseOwned = async () => {
        if (!ownsConnection || !connection) return
        try { await connection.close() } catch { /* already gone */ }
        try { registry.drop?.(connection.id) } catch { /* already dropped */ }
      }
      const sessionIds = []
      try {
        const opened = await registry.connect({ target: target.id, cwd: cwd ? String(cwd) : undefined, signal })
        connection = opened.connection
        // Only a connection this probe started may be terminated here; a
        // reused one belongs to whoever connected first.
        ownsConnection = !opened.reused
        const state = connection.capability
        state.fingerprint = fingerprint
        if (opened.reused) notes.push('reused an existing connection; probe sessions share this process')

        const watch = () => {
          for (const view of transcript.all()) {
            const page = transcript.events(view.sessionId, { since: 0, limit: 4000 })
            for (const event of page.events) {
              updateKinds.add(event.kind)
              if (event.kind === 'subagent_update') notes.push('agent exposed a subagent session')
            }
          }
        }

        const report = async () => {
          watch()
          // Record the probe before summarizing it, so the returned capability
          // already carries the observation it was derived from.
          state.lastProbe = {
            at: now(),
            depth: wantedDepth,
            deep,
            updateKinds: [...updateKinds].sort(),
            subagentsExposed: [...updateKinds].includes('subagent_update'),
            quirkCount: steps.filter(item => item.quirk).length,
          }
          const summary = summarize(state)
          const result = {
            target: target.id,
            depth: wantedDepth,
            deep,
            cached: false,
            fingerprint,
            resolved,
            protocolVersion: state.protocolVersion,
            agentInfo: state.agentInfo,
            authMethods: state.authMethods,
            capability: summary,
            probe: {
              steps,
              updateKinds: [...updateKinds].sort(),
              subagentsExposed: [...updateKinds].includes('subagent_update'),
              notes,
              durationMs: now() - started,
            },
          }
          try {
            // A shallower probe must not erase deeper findings from the same
            // build: keep the cached state when its probe was more thorough.
            const existing = await store.get(target.id, fingerprint)
            const ranks = { declare: 0, shallow: 1, full: 2 }
            const previous = ranks[existing.entry?.state?.lastProbe?.depth]
            if (previous !== undefined && previous > ranks[wantedDepth]) {
              notes.push('capability cache kept: existing findings are deeper (' + existing.entry.state.lastProbe.depth + ')')
            } else {
              await store.put(target.id, state)
            }
          } catch (error) {
            notes.push('capability cache not persisted: ' + String(error?.message ?? error))
          }
          return result
        }

        if (wantedDepth === 'declare') {
          await releaseOwned()
          const reportValue = await report()
          return reportValue
        }

        const scratch = await scratchDirectory(cwd)
        const created = await call(connection, steps, state, 'session/new', { cwd: scratch, additionalDirectories: [], mcpServers: [] }, { signal })
        const sessionId = created.ok ? created.result?.sessionId : undefined
        if (!created.ok || sessionId === undefined) {
          const failed = created.ok ? 'session/new returned no sessionId' : 'session/new failed'
          notes.push(failed + '; optional methods cannot be probed without a session')
          await releaseOwned()
          return await report()
        }
        sessionIds.push(String(sessionId))
        connection.registerRemoteSession(sessionId, { cwd: scratch, additionalDirectories: [] })
        transcript.registerRoot(sessionId, { cwd: scratch })

        // Cheap read-only method.
        await call(connection, steps, state, 'session/list', { cwd: scratch }, { signal })

        // Session-scoped options, only when the agent actually offered values.
        const modes = created.result?.modes?.availableModes ?? []
        if (Array.isArray(modes) && modes.length > 0) {
          const modeId = created.result.modes.currentModeId ?? modes[0].id
          if (modeId !== undefined) await call(connection, steps, state, 'session/set_mode', { sessionId, modeId }, { signal })
        } else {
          steps.push({ method: 'session/set_mode', verdict: VERDICT.NOT_APPLICABLE, evidence: { reason: 'no modes offered by session/new' }, at: now() })
        }
        const options = created.result?.configOptions ?? []
        const option = options.find(item => item?.type === 'boolean') ?? options.find(item => item?.type === 'select')
        if (option) {
          const params = option.type === 'boolean'
            ? { sessionId, configId: option.id, type: 'boolean', value: Boolean(option.currentValue) }
            : { sessionId, configId: option.id, value: option.currentValue ?? firstOptionValue(option) }
          if (params.value !== undefined) await call(connection, steps, state, 'session/set_config_option', params, { signal })
        } else {
          steps.push({ method: 'session/set_config_option', verdict: VERDICT.NOT_APPLICABLE, evidence: { reason: 'no config options offered by session/new' }, at: now() })
        }

        if (deep) {
          const prompted = await call(connection, steps, state, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: DEEP_PROMPT }] }, { signal, timeoutMs: deepTimeoutMs })
          watch()
          notes.push('deep probe sent one model prompt; update kinds above are what the agent emitted')
          if (prompted.timedOut) {
            // Do not leave work running behind a closed process: cancel first.
            try { connection.rpc.notify('session/cancel', { sessionId }) } catch { /* process already gone */ }
            notes.push('the deep prompt did not finish within ' + deepTimeoutMs + 'ms; it was cancelled (a slow turn, not a missing capability)')
          }
          if (![...updateKinds].includes('subagent_update')) {
            notes.push('no subagent session was announced during this probe; that is not proof the agent never delegates')
          }
        }

        // A second throwaway session lets close and delete be probed independently.
        const second = await call(connection, steps, state, 'session/new', { cwd: scratch, additionalDirectories: [], mcpServers: [] }, { signal })
        const secondId = second.ok ? second.result?.sessionId : undefined
        if (secondId !== undefined) {
          sessionIds.push(String(secondId))
          connection.registerRemoteSession(secondId, { cwd: scratch, additionalDirectories: [] })
          const closed = await call(connection, steps, state, 'session/close', { sessionId: secondId }, { signal })
          if (!closed.ok) await call(connection, steps, state, 'session/delete', { sessionId: secondId }, { signal })
        }

        const deleted = await call(connection, steps, state, 'session/delete', { sessionId }, { signal })
        if (deleted.ok) transcript.forget(sessionId)

        if (wantedDepth === 'full') {
          // A missing session is the cheapest honest load/resume probe.
          await call(connection, steps, state, 'session/load', { sessionId, cwd: scratch, additionalDirectories: [], mcpServers: [] }, { signal })
          await call(connection, steps, state, 'session/resume', { sessionId: 'acpet-probe-missing', cwd: scratch, additionalDirectories: [], mcpServers: [] }, { signal })
        }

        await releaseOwned()
        return await report()
      } catch (error) {
        const failure = toAcpError(error, ACP_ERROR.PROBE_FAILED)
        notes.push('probe aborted: ' + failure.message)
        await releaseOwned()
        throw new AcpError(ACP_ERROR.PROBE_FAILED, 'capability probe failed for ' + target.id + ': ' + failure.message, {
          target: target.id,
          notes,
          steps,
        })
      } finally {
        await releaseOwned()
      }
  }
}

/** First usable value of a select option, group shape included. */
function firstOptionValue(option) {
  const options = option?.options
  if (!Array.isArray(options)) return undefined
  for (const entry of options) {
    if (entry?.value !== undefined) return entry.value
    if (Array.isArray(entry?.options)) {
      const nested = entry.options.find(item => item?.value !== undefined)
      if (nested) return nested.value
    }
  }
  return undefined
}
