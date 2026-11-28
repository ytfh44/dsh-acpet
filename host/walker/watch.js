/**
 * The supervision loop's arithmetic: which signals fire, and when a dog counts
 * as stalled. Pure functions so the thresholds can be tested without an agent.
 * @module dsh-acpet/walker/watch
 */

/** The three facts that make a walker intervene. */
export const SIGNAL = Object.freeze({
  IDLE: 'idle',
  UNMET: 'unmet',
  OUT_OF_SCOPE: 'out-of-scope',
  STALLED: 'stalled',
})

/**
 * Evaluate the rule layer for one tick.
 * @param {object} state - what the runtime knows right now.
 * @param {number} state.now - epoch ms.
 * @param {number} state.lastEventAt - epoch ms of the last dog event.
 * @param {number} state.idleMinutes - idle threshold in minutes.
 * @param {boolean} [state.turnEnded] - the dog's last turn finished.
 * @param {boolean} [state.evidenceOk] - the result carried usable evidence.
 * @param {number} [state.stalledRounds] - consecutive no-progress rounds.
 * @param {number} [state.stallRounds] - stall threshold.
 * @param {boolean} [state.outOfScope] - a tool call was already judged outside.
 * @returns {{fire: string[], reasons: object}} signals to hand to the walker.
 */
export function evaluateSignals(state) {
  const fire = []
  const reasons = {}
  const now = Number(state.now) || Date.now()
  const lastEventAt = Number(state.lastEventAt) || now
  const idleMs = Math.max(1, Number(state.idleMinutes) || 60) * 60000
  if (now - lastEventAt >= idleMs) {
    fire.push(SIGNAL.IDLE)
    reasons.idle = Math.round((now - lastEventAt) / 60000) + ' minutes without events'
  }
  if (state.turnEnded === true && state.evidenceOk !== true) {
    fire.push(SIGNAL.UNMET)
    reasons.unmet = 'turn ended without usable evidence'
  }
  if (state.outOfScope === true) {
    fire.push(SIGNAL.OUT_OF_SCOPE)
    reasons.outOfScope = 'a tool call fell outside scope'
  }
  const stalledRounds = Number(state.stalledRounds) || 0
  const stallRounds = Number(state.stallRounds) || 5
  if (stalledRounds >= stallRounds) {
    fire.push(SIGNAL.STALLED)
    reasons.stalled = stalledRounds + ' rounds without progress'
  }
  return { fire, reasons }
}

/**
 * Update the no-progress counter for one round.
 * @param {number} stalledRounds - current count.
 * @param {boolean} progressed - the round produced a tool call or moved the objective.
 * @returns {number} the next count.
 */
export function nextStall(stalledRounds, progressed) {
  const current = Number.isFinite(stalledRounds) && stalledRounds > 0 ? stalledRounds : 0
  return progressed === true ? 0 : current + 1
}

/**
 * Render the facts for the walker's prompt (never the conclusion).
 * @param {string[]} fire - signals from {@link evaluateSignals}.
 * @param {object} reasons - reasons from the same call.
 * @returns {string} one short paragraph.
 */
export function describeSignals(fire, reasons) {
  if (!Array.isArray(fire) || fire.length === 0) return '当前没有需要干预的信号。'
  const parts = fire.map(signal => signal + ': ' + (reasons?.[signal] ?? 'fired'))
  return '需要你判断的信号：\n' + parts.map(part => '- ' + part).join('\n')
}
