/**
 * Startup capability probing.
 *
 * The plugin probes every configured target once after activation so a session
 * starts with evidence instead of guesses. The probe runs off the activation
 * path, sequentially (one peer process at a time), respects the cache, never
 * spends a model prompt, and can be aborted when the plugin unloads.
 * @module dsh-acpet/autoprobe
 */

import { cfg } from './config.js'
import { toAcpError } from './errors.js'

/** One probe's observed facts, kept for `acp_agents`/`acp_status`. */
function pick(result) {
  return {
    depth: result?.depth ?? null,
    cached: result?.cached === true,
    durationMs: result?.probe?.durationMs ?? 0,
    fingerprint: result?.fingerprint ?? null,
    mismatchCount: Array.isArray(result?.capability?.mismatches) ? result.capability.mismatches.length : 0,
    quirkCount: Array.isArray(result?.capability?.quirks) ? result.capability.quirks.length : 0,
  }
}

/**
 * @param {object} options - config, registry, prober and an optional diagnostic sink.
 * @returns {object} controller for scheduling, running and reading probe state.
 */
export function createAutoProbe({ config, registry, prober, onDiagnostic }) {
  const states = new Map()
  let timer = null
  let running = null
  let controller = null
  let disposed = false

  const stateOf = targetId => states.get(String(targetId)) ?? null
  const snapshot = () => Object.fromEntries([...states].map(([targetId, state]) => [targetId, { ...state }]))

  /**
   * Probe every target once, sequentially.
   * @param {'startup'|'targets-changed'|'manual'} trigger - why this run happened.
   * @returns {Promise<void>|undefined} the in-flight run when one exists.
   */
  function run(trigger = 'startup') {
    if (disposed) return undefined
    if (running) return running
    controller = new AbortController()
    const signal = controller.signal
    running = (async () => {
      for (const target of registry.targets) {
        if (signal.aborted) break
        states.set(target.id, { state: 'running', trigger, at: Date.now(), depth: null, cached: false })
        let availability
        try {
          availability = await registry.availability(target)
        } catch (error) {
          availability = { available: false, error: toAcpError(error).message }
        }
        if (!availability.available) {
          states.set(target.id, { state: 'failed', trigger, at: Date.now(), depth: null, cached: false, error: availability.error ?? 'no candidate executable resolved' })
          onDiagnostic?.({ kind: 'auto-probe-unavailable', target: target.id, error: availability.error ?? null })
          continue
        }
        const depth = cfg(config, 'probe', 'autoProbeDepth') ?? cfg(config, 'probe', 'defaultDepth') ?? 'shallow'
        try {
          const result = await prober.probe({ target: target.id, depth, deep: false, refresh: false, signal })
          if (signal.aborted) {
            states.set(target.id, { state: 'aborted', trigger, at: Date.now(), depth, cached: false })
            break
          }
          states.set(target.id, { state: 'done', trigger, at: Date.now(), ...pick(result) })
        } catch (error) {
          const failure = toAcpError(error)
          const aborted = signal.aborted
          states.set(target.id, { state: aborted ? 'aborted' : 'failed', trigger, at: Date.now(), depth, cached: false, error: failure.message })
          if (!aborted) onDiagnostic?.({ kind: 'auto-probe-failed', target: target.id, error: failure.message })
          if (aborted) break
        }
      }
    })().catch(error => {
      onDiagnostic?.({ kind: 'auto-probe-crashed', error: String(error?.message ?? error) })
    }).finally(() => {
      running = null
      controller = null
    })
    return running
  }

  /** Replace any pending schedule with one run after the configured delay. */
  function schedule(trigger = 'startup') {
    if (disposed) return
    clear()
    if (cfg(config, 'probe', 'autoProbe') === false) return
    const delay = Math.max(0, cfg(config, 'probe', 'autoProbeDelayMs') ?? 4000)
    timer = setTimeout(() => {
      timer = null
      void run(trigger)
    }, delay)
    timer.unref?.()
  }

  function clear() {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  /** Drop the pending run and abort the in-flight one. */
  function cancel() {
    clear()
    if (controller) {
      controller.abort()
      controller = null
    }
  }

  function dispose() {
    disposed = true
    cancel()
  }

  /** Record a manual `acp_probe` so the page and tools show the newest facts. */
  function recordManual(targetId, result) {
    states.set(String(targetId), { state: 'done', trigger: 'manual', at: Date.now(), confidence: 'fresh', ...pick(result) })
  }

  return { states, stateOf, snapshot, run, schedule, cancel, dispose, recordManual }
}
