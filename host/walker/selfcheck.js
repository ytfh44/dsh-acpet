/**
 * Walker capability self-check.
 *
 * Walker composes a child agent by reaching through documented-but-internal
 * seams (`agent/created`, `agent.ctx.systemPrompt.section`, `agent.ctx.tools
 * .restrict`). If any seam is missing the feature must say so instead of
 * silently composing nothing — a guardrail that does not apply is worse than
 * no guardrail.
 * @module dsh-acpet/walker/selfcheck
 */

/**
 * Check the services Walker needs before anything is spawned.
 * @param {object} ctx - host context.
 * @returns {{ok: boolean, missing: string[], detail: object}} verdict.
 */
export function checkServices(ctx) {
  const missing = []
  const detail = {}
  const get = name => (typeof ctx?.get === 'function' ? ctx.get(name) : undefined)
  if (typeof ctx?.on !== 'function') missing.push('events')
  const subagents = get('subagents')
  if (typeof subagents?.startActivation !== 'function') missing.push('subagents.startActivation')
  if (typeof subagents?.sendMessage !== 'function') missing.push('subagents.sendMessage')
  const agents = get('agents')
  if (typeof agents?.get !== 'function') missing.push('agents.get')
  detail.subagents = subagents !== undefined && subagents !== null
  detail.agents = agents !== undefined && agents !== null
  return { ok: missing.length === 0, missing, detail }
}

/**
 * Check the seams a newly created child exposes. Run from the `agent/created`
 * listener: a failure disables Walker for the rest of the process.
 * @param {object} agentCtx - the child agent's own context.
 * @returns {{ok: boolean, missing: string[]}} verdict.
 */
export function checkAgentCtx(agentCtx) {
  const missing = []
  if (typeof agentCtx?.systemPrompt?.section !== 'function') missing.push('agent.ctx.systemPrompt.section')
  if (typeof agentCtx?.tools?.restrict !== 'function') missing.push('agent.ctx.tools.restrict')
  return { ok: missing.length === 0, missing }
}

/**
 * Turn a verdict into the message a tool returns.
 * @param {{ok: boolean, missing: string[]}} verdict - check result.
 * @returns {string|null} the refusal text, or null when the check passed.
 */
export function refusalOf(verdict) {
  if (verdict?.ok === true) return null
  const list = (verdict?.missing ?? []).join(', ')
  return 'Walker is unavailable in this DSH build: missing ' + (list || 'required seams') + '. The guardrail is disabled rather than silently skipped.'
}
