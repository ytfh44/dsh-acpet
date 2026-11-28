/**
 * Walkers: who is walking which dog, and how a child becomes one.
 *
 * A walker is an ordinary local subagent that was composed at creation time by
 * this registry (three prompt sections + a tool allowlist), so it keeps the
 * runtime's limits and result delivery. Nothing here touches agent presets.
 * @module dsh-acpet/walker/registry
 */

import { WALKER_PREFIX, walkerSections, WALKER_TOOLS } from './prompt.js'
import { checkAgentCtx, checkServices, refusalOf } from './selfcheck.js'

/** Walker states shown to the owner. */
export const WALKER_STATE = Object.freeze({
  STARTING: 'starting',
  WALKING: 'walking',
  IDLE: 'idle',
  SETTLED: 'settled',
  FINISHED: 'finished',
  FAILED: 'failed',
  ABANDONED: 'abandoned',
})

/** Mint a child id that the `agent/created` listener can recognise. */
export function mintWalkerId(uuid) {
  return WALKER_PREFIX + uuid
}

/**
 * @param {object} options - collaborators.
 * @returns {object} walker registry API.
 */
export function createWalkerRegistry({ ctx, settings, onDiagnostic, now = () => Date.now(), mint }) {
  /** childId → record */
  const walkers = new Map()
  /** dogName → childId */
  const byDog = new Map()
  /** childId → pending binding set before startActivation resolves */
  const pending = new Map()
  let support = null
  let unsupported = null

  const get = name => (typeof ctx?.get === 'function' ? ctx.get(name) : undefined)

  /** Check the seams once; a failure disables Walker loudly for this process. */
  const canWalk = () => {
    if (unsupported) return { ok: false, missing: unsupported }
    if (support) return support
    const verdict = checkServices(ctx)
    if (!verdict.ok) {
      unsupported = verdict.missing
      onDiagnostic?.({ kind: 'walker-disabled', missing: verdict.missing })
      return { ok: false, missing: verdict.missing }
    }
    support = verdict
    return support
  }

  const newId = mint ?? (() => Math.random().toString(36).slice(2) + Date.now().toString(36))

  const isForced = () => {
    const teams = get('agentTeams')
    return typeof teams?.isEnabled === 'function'
  }

  return {
    /** Verdict for tools and the board. */
    status() {
      const verdict = canWalk()
      return verdict.ok
        ? { enabled: true }
        : { enabled: false, reason: refusalOf(verdict) ?? 'walker unavailable', missing: verdict.missing }
    },

    /**
     * Compose a freshly created child as a walker when it matches.
     * Called from `agent/created`; returns a record when it composed one.
     */
    attach(agent, { heelEnabled, teamEnabled } = {}) {
      const agentCtx = agent?.ctx
      const id = String(agent?.session?.id ?? agent?.id ?? '')
      const binding = pending.get(id) ?? null
      // An explicit `walk` always composes (the caller asked for it by name);
      // an unrelated child only when heel and team are both on.
      const forced = binding === null && heelEnabled === true && teamEnabled === true
      onDiagnostic?.({
        kind: 'walker-attach-seen',
        id,
        hasSession: Boolean(agent?.session),
        hasCtx: Boolean(agentCtx),
        pending: binding !== null,
        forced,
        heelEnabled: heelEnabled === true,
        teamEnabled: teamEnabled === true,
      })
      if (binding === null && !forced) return null
      const verdict = checkAgentCtx(agentCtx)
      if (!verdict.ok) {
        unsupported = verdict.missing
        pending.delete(id)
        onDiagnostic?.({ kind: 'walker-disabled', missing: verdict.missing, childId: id })
        return null
      }
      const dog = binding?.dog ?? null
      const objective = binding?.objective ?? '你的任务描述即 objective。'
      const sections = walkerSections({
        dog: dog ?? { name: '(未绑定)', target: '(未绑定)', cwd: String(agent?.session?.header?.cwd ?? '') },
        objective,
        scope: binding?.scope ?? { paths: [], allowCommands: null },
        limits: settings(),
        walkerName: id.slice(0, 18),
      })
      for (const section of sections) {
        try { agentCtx.systemPrompt.section({ name: section.name, order: section.order, text: section.text }) } catch (error) {
          onDiagnostic?.({ kind: 'walker-inject-failed', section: section.name, error: String(error?.message ?? error) })
        }
      }
      // `tools.restrict` refuses unknown names, and team tools are optional
      // plugins: keep only the allowlist entries this build actually exposes.
      const toolsService = get('tools')
      const known = typeof toolsService?.list === 'function'
        ? new Set((toolsService.list() ?? []).map(tool => tool?.name).filter(Boolean))
        : null
      const allow = known === null
        ? WALKER_TOOLS.filter(name => !name.startsWith('team_task_'))
        : WALKER_TOOLS.filter(name => known.has(name))
      try { agentCtx.tools.restrict({ allow }) } catch (error) {
        onDiagnostic?.({ kind: 'walker-restrict-failed', error: String(error?.message ?? error) })
      }
      const record = {
        childId: id,
        walkerName: binding?.name ?? null,
        dog: dog?.name ?? null,
        objective: binding?.objective ?? null,
        scope: binding?.scope ?? null,
        state: WALKER_STATE.WALKING,
        forced,
        selfBind: forced,
        startedAt: now(),
      }
      walkers.set(id, record)
      if (record.dog) byDog.set(record.dog, id)
      pending.delete(id)
      return record
    },

    /**
     * Spawn one walker for one dog.
     * @returns {Promise<{childId: string, name: string|null}>}
     */
    async spawn({ parent, dog, objective, scope, name, model, cwd, signal, onMinted }) {
      const verdict = canWalk()
      if (!verdict.ok) throw new Error(refusalOf(verdict) ?? 'walker unavailable')
      const subagents = get('subagents')
      if (typeof subagents?.startActivation !== 'function') throw new Error('walker unavailable: subagents service missing')
      const childId = mintWalkerId(newId())
      pending.set(childId, { dog, objective, scope, name })
      try {
        // The caller may need this id before the child runs (the dog's owner
        // designates it as trustee), so announce it before starting the turn.
        onMinted?.(childId)
        await subagents.startActivation({
          provider: 'spawn',
          label: 'walker ' + dog.name,
          ...(name ? { name } : {}),
          childId,
          prompt: [{ type: 'text', text: '开始遛狗：' + String(objective) }],
          parent,
          delivery: 'parent',
          ...(signal ? { signal } : {}),
          ...(cwd ? { cwd } : {}),
          ...(model ? { agentOptions: { model } } : {}),
        })
      } catch (error) {
        pending.delete(childId)
        throw error
      }
      // `agent/created` may already have composed this child (attach runs inside
      // startActivation). Keep that record and only fill in what spawn knows;
      // never downgrade a composed walker back to starting.
      const composed = walkers.get(childId) ?? null
      if (composed !== null) {
        composed.dog = dog.name
        composed.objective = objective
        composed.scope = scope
        composed.walkerName = name ?? composed.walkerName ?? null
      } else {
        walkers.set(childId, {
          childId,
          walkerName: name ?? null,
          dog: dog.name,
          objective,
          scope,
          state: WALKER_STATE.STARTING,
          forced: false,
          selfBind: false,
          startedAt: now(),
        })
      }
      byDog.set(dog.name, childId)
      return { childId, name: name ?? null }
    },

    /** Walker info for one dog, for the board and `list`. */
    forDog(dogName) {
      const childId = byDog.get(String(dogName))
      const record = childId ? walkers.get(childId) : null
      if (!record) return null
      return {
        state: record.state,
        objective: record.objective,
        startedAt: record.startedAt,
        forced: record.forced,
        childId: record.childId,
        verdict: record.verdict ?? null,
      }
    },

    /** Every walker, for diagnostics. */
    list() {
      return [...walkers.values()].map(record => ({ ...record }))
    },

    /** Record the walker's evidence verdict for the board and the owner. */
    setVerdict(childId, verdict) {
      const record = walkers.get(String(childId))
      if (!record) return null
      record.verdict = verdict === null ? null : { ...verdict, at: now() }
      return record
    },

    /** Mark a walker's observable state. */
    setState(childId, state) {
      const record = walkers.get(String(childId))
      if (!record) return null
      record.state = state
      return record
    },

    /** Find the walker of a dog, if any. */
    childForDog(dogName) {
      return byDog.get(String(dogName)) ?? null
    },

    /**
     * Send a message to a live walker. The rules layer reports facts; the walker
     * decides what to do, so this never cancels or stops anything itself.
     * @returns {boolean} whether a live child accepted the message.
     */
    async notify(childId, text) {
      const agents = get('agents')
      const agent = typeof agents?.get === 'function' ? agents.get(String(childId)) : null
      if (!agent || typeof agent.followup !== 'function') return false
      try {
        await agent.followup([{ type: 'text', text: String(text) }])
        return true
      } catch (error) {
        onDiagnostic?.({ kind: 'walker-notify-failed', childId: String(childId), error: String(error?.message ?? error) })
        return false
      }
    },

    /** Drop a walker record (dog stopped, walker settled, or owner forgot it). */
    release(childId) {
      const record = walkers.get(String(childId))
      if (!record) return null
      walkers.delete(record.childId)
      if (record.dog !== null && byDog.get(record.dog) === record.childId) byDog.delete(record.dog)
      pending.delete(record.childId)
      return record
    },

    /** Whether team mode currently exposes a way to observe itself. */
    teamObservable() {
      return isForced()
    },
  }
}
