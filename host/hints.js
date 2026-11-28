/**
 * When an error may mean "the capability verdict is stale", say so at the end.
 *
 * The client's own knowledge the model relies on is a cache of what an
 * external build implemented at some past moment. A capability-shaped failure
 * is the one case where re-probing is the correct next action, so the message
 * ends with a concrete, copyable instruction rather than a vague hint.
 * @module dsh-acpet/hints
 */

/** Reasons a capability verdict may no longer describe the peer. */
export const PROBE_HINT_CODES = Object.freeze({
  ACP_METHOD_UNSUPPORTED: 'A method this client had rated unsupported was refused, and the peer build may have changed since that verdict was cached.',
  ACP_PROTOCOL_MISMATCH: 'The peer announced a protocol version this client does not accept, which usually means its build changed',
  ACP_UNAVAILABLE: 'No configured executable resolves right now, so the configured paths or the installed build changed.',
  ACP_SPAWN_FAILED: 'The resolved executable failed to start; a different candidate path may now be the right one.',
})

/**
 * Build the suffix appended to one capability-shaped error message.
 *
 * Returns null for every other error: re-probing cannot help a run conflict,
 * a missing session, or an argument mistake, and a hint there would train the
 * model to ignore hints.
 * @param {unknown} error - thrown failure.
 * @param {object} [options] - hint policy.
 * @param {string|null} [options.target] - target id to name in the instruction.
 * @param {boolean} [options.enabled] - false disables the hint.
 * @returns {string|null} suffix beginning with two newlines, or null.
 */
export function probeHint(error, { target = null, enabled = true } = {}) {
  if (enabled === false) return null
  if (!error || typeof error !== 'object') return null
  const code = error.code
  if (typeof code !== 'string' || !Object.hasOwn(PROBE_HINT_CODES, code)) return null
  if (error.details?.probeHinted === true) return null
  const call = target ? `{"target":"${String(target)}","depth":"shallow","refresh":true}` : '{"depth":"shallow","refresh":true}'
  return '\n\n' + PROBE_HINT_CODES[code]
    + '\nStrong recommendation: run acp_probe with ' + call + ' now to refresh this agent\'s probed capability facts before deciding anything else. '
    + 'Do not treat a method as permanently unavailable until that refresh completes.'
}

/** Mark one error as already carrying the hint. */
export function markHinted(error) {
  if (!error || typeof error !== 'object') return error
  error.details = { ...(error.details ?? {}), probeHinted: true }
  return error
}
