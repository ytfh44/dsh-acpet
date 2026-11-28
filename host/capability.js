/**
 * The ACP capability model: what a target declares, what probing observed, and
 * what live calls actually did.
 *
 * Declared capabilities alone are not enough — implementations under-declare,
 * over-declare, and drift between versions. So every optional method carries
 * evidence with a source and a timestamp, newest evidence winning, and declared
 * versus observed conflicts stay visible as mismatches instead of being silently
 * resolved.
 * @module dsh-acpet/capability
 */

import { createHash } from 'node:crypto'
import { RpcError, verdictOfError, RPC_CODE } from './errors.js'

/** Methods this client can call, and how each is gated. */
export const METHODS = [
  'initialize', 'authenticate', 'logout',
  'session/new', 'session/load', 'session/resume', 'session/list', 'session/delete', 'session/close',
  'session/set_mode', 'session/set_config_option', 'session/prompt', 'session/cancel',
  'fs/read_text_file', 'fs/write_text_file',
  'terminal/create', 'terminal/output', 'terminal/wait_for_exit', 'terminal/kill', 'terminal/release',
  'session/request_permission', 'elicitation/create',
]

/** Verdict vocabulary shared by probe outcomes and everyday call results. */
export const VERDICT = {
  SUPPORTED: 'supported',
  UNSUPPORTED: 'unsupported',
  NOT_APPLICABLE: 'not_applicable',
  AUTH_REQUIRED: 'auth_required',
  ERROR: 'error',
  TIMEOUT: 'timeout',
  UNKNOWN: 'unknown',
}

/** Stable identity for a target build, so cached findings cannot leak across versions. */
export function fingerprintOf({ command, args = [], mtimeMs = null, size = null }) {
  // Build identity only: the binary's path, argv and on-disk identity. Agent
  // version strings are recorded as observations, not part of the key, so a
  // cache hit can be decided without spawning the peer.
  const material = JSON.stringify({ command, args, mtimeMs, size })
  return 'sha256:' + createHash('sha256').update(material).digest('hex').slice(0, 32)
}

/** One evidence record: what we saw, from where, and when. */
function evidence(verdict, source, detail = {}, at = Date.now()) {
  return { verdict, source, at, ...detail }
}

/**
 * Derive the declared capability table from an initialize result.
 * @param {object} initializeResult - the agent's initialize response.
 * @returns {{declared: Record<string, object>, protocolVersion: number|null, agentInfo: object|null, authMethods: unknown[]}}
 */
export function declaredState(initializeResult) {
  const result = initializeResult ?? {}
  const capabilities = result.agentCapabilities ?? {}
  const session = capabilities.sessionCapabilities ?? {}
  const at = Date.now()
  const declared = {}
  const set = (method, verdict, detail) => { declared[method] = evidence(verdict, 'declared', detail, at) }

  set('initialize', VERDICT.SUPPORTED, {})
  set('authenticate', (result.authMethods ?? []).length > 0 ? VERDICT.UNKNOWN : VERDICT.NOT_APPLICABLE, { authMethods: result.authMethods ?? [] })
  set('logout', capabilities.auth?.logout ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, {})
  set('session/new', VERDICT.SUPPORTED, {})
  set('session/prompt', VERDICT.SUPPORTED, {})
  set('session/cancel', VERDICT.SUPPORTED, {})
  set('session/load', capabilities.loadSession === true ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, { loadSession: capabilities.loadSession === true })
  set('session/resume', session.resume ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, {})
  set('session/list', session.list ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, {})
  set('session/delete', session.delete ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, {})
  set('session/close', session.close ? VERDICT.SUPPORTED : VERDICT.UNSUPPORTED, {})
  set('session/set_mode', VERDICT.UNKNOWN, { sessionScoped: true })
  set('session/set_config_option', VERDICT.UNKNOWN, { sessionScoped: true })

  return {
    declared,
    protocolVersion: typeof result.protocolVersion === 'number' ? result.protocolVersion : null,
    agentInfo: result.agentInfo ?? null,
    authMethods: result.authMethods ?? [],
  }
}

/**
 * Classify one call outcome into a verdict plus its evidence.
 * @param {{ok: boolean, error?: Error, timedOut?: boolean}} outcome - result or failure.
 * @returns {{verdict: string, evidence: object}}
 */
export function classifyOutcome(outcome, method) {
  if (outcome?.ok) return { verdict: VERDICT.SUPPORTED, evidence: {} }
  if (outcome?.timedOut) return { verdict: VERDICT.TIMEOUT, evidence: {} }
  const error = outcome?.error
  if (error instanceof RpcError) {
    const verdict = verdictOfError(error)
    // A prompt turn that ran and failed is still an existing method: the agent
    // answered the call (quota, provider, or model errors are turn outcomes,
    // not capability evidence). Only "method not found" disproves it.
    if (method === 'session/prompt' && verdict !== VERDICT.UNSUPPORTED) {
      return { verdict: VERDICT.SUPPORTED, evidence: { code: error.code, message: error.message, data: error.data, turnFailed: true } }
    }
    return { verdict, evidence: { code: error.code, message: error.message, data: error.data } }
  }
  return { verdict: VERDICT.ERROR, evidence: { message: error instanceof Error ? error.message : String(error) } }
}

/**
 * Record a live-call outcome on the capability state. Runtime evidence is the
 * strongest signal: it is what the implementation actually did, just now.
 * @param {object} state - capability state to mutate.
 * @param {string} method - ACP method that was attempted.
 * @param {object} outcome - classifyOutcome input.
 * @param {number} [at] - event time.
 * @returns {object} the recorded evidence.
 */
export function noteCall(state, method, outcome, at = Date.now()) {
  const { verdict, evidence: detail } = classifyOutcome(outcome, method)
  const record = evidence(verdict, 'runtime', detail, at)
  if (!state.runtime) state.runtime = {}
  state.runtime[method] = record
  return record
}

/**
 * Record a probe observation (always stronger than a declared claim, weaker than
 * a live call made during real work).
 * @param {object} state - capability state to mutate.
 * @param {string} method - ACP method that was attempted.
 * @param {object} outcome - classifyOutcome input.
 * @param {number} [at] - event time.
 */
export function noteProbe(state, method, outcome, at = Date.now()) {
  const { verdict, evidence: detail } = classifyOutcome(outcome, method)
  const record = evidence(verdict, 'probe', detail, at)
  if (!state.observed) state.observed = {}
  state.observed[method] = record
  return record
}

/**
 * Resolve the effective verdict for one method, preferring live evidence over
 * probing over declaration.
 * @param {object} state - capability state.
 * @param {string} method - ACP method.
 * @returns {{verdict: string, source: string, at: number|null, evidence: object}}
 */
export function verdictFor(state, method) {
  const layers = [state?.runtime, state?.observed, state?.declared]
  for (const layer of layers) {
    const record = layer?.[method]
    if (record) return { verdict: record.verdict, source: record.source, at: record.at ?? null, evidence: record }
  }
  return { verdict: VERDICT.UNKNOWN, source: 'none', at: null, evidence: {} }
}

/**
 * List declared-versus-observed conflicts. These are the findings that make
 * probing worth doing: an implementation that claims a method it rejects, or
 * implements one it never advertised.
 * @param {object} state - capability state.
 * @returns {object[]}
 */
export function mismatchesOf(state) {
  const found = []
  const declared = state?.declared ?? {}
  const observed = state?.observed ?? {}
  for (const method of Object.keys(observed)) {
    const claim = declared[method]
    const fact = observed[method]
    if (!claim) {
      if (fact.verdict === VERDICT.SUPPORTED) found.push({ method, kind: 'unadvertised-support', declared: null, observed: fact.verdict, evidence: fact })
      continue
    }
    // A timeout is not evidence about capability: a slow turn still proves the
    // method exists. Keep the verdict but never report it as a mismatch.
    if (fact.verdict === VERDICT.TIMEOUT) continue
    if (claim.verdict !== fact.verdict && claim.verdict !== VERDICT.UNKNOWN && fact.verdict !== VERDICT.UNKNOWN && fact.verdict !== VERDICT.NOT_APPLICABLE) {
      found.push({ method, kind: 'declared-observed-conflict', declared: claim.verdict, observed: fact.verdict, evidence: fact })
    }
  }
  return found
}

/**
 * Build a full capability state from an initialize result.
 * @param {object} initializeResult - agent initialize response.
 * @param {object} identity - command, args and fingerprint inputs.
 * @returns {object} capability state.
 */
export function createCapabilityState(initializeResult, identity, fingerprint) {
  const declared = declaredState(initializeResult)
  return {
    protocolVersion: declared.protocolVersion,
    agentInfo: declared.agentInfo,
    authMethods: declared.authMethods,
    fingerprint: fingerprint ?? fingerprintOf(identity),
    declared: declared.declared,
    observed: {},
    runtime: {},
    createdAt: Date.now(),
  }
}

/**
 * Summarize a capability state for tool output.
 * @param {object} state - capability state.
 * @returns {object}
 */
export function summarize(state) {
  const verdicts = METHODS.filter(method => state?.declared?.[method] || state?.observed?.[method] || state?.runtime?.[method])
    .map(method => {
      const resolved = verdictFor(state, method)
      return { method, verdict: resolved.verdict, source: resolved.source, at: resolved.at }
    })
  const quirks = METHODS.filter(method => state?.observed?.[method]?.quirk || state?.runtime?.[method]?.quirk)
    .map(method => ({ method, quirk: (state.observed?.[method] ?? state.runtime?.[method]).quirk }))
  return {
    fingerprint: state?.fingerprint ?? null,
    protocolVersion: state?.protocolVersion ?? null,
    agentInfo: state?.agentInfo ?? null,
    authMethods: state?.authMethods ?? [],
    verdicts,
    declared: state?.declared ?? {},
    observed: state?.observed ?? {},
    runtime: state?.runtime ?? {},
    mismatches: mismatchesOf(state),
    quirks,
    lastProbe: state?.lastProbe ?? null,
    createdAt: state?.createdAt ?? null,
  }
}

/** True when an error means the peer does not implement the method at all. */
export function isMethodNotFound(error) {
  return error instanceof RpcError && error.code === RPC_CODE.METHOD_NOT_FOUND
}
