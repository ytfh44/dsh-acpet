/**
 * Kennel row: the agent paddock.
 *
 * This module is the second component of the `dsh-acpet` bundle. It loads as
 * its own Loader row (`dsh-acpet/kennel`), so it can be enabled and disabled
 * independently of the tool row. Being a subpath row it never becomes a Client
 * source; the board lives in the package's single `./client` bundle.
 * @module dsh-acpet/kennel
 */

import Schema from '@deepseek-ai/schemastery'
import { S, make, output, parameters, validateArgs } from './host/schema.js'
import { cfg } from './host/config.js'
import { AcpError, ACP_ERROR, toAcpError } from './host/errors.js'
import { composeName } from './host/kennel/names.js'
import { createKennelService } from './host/kennel/service.js'
import { createKennelStore, kennelFile, resolveDataDir } from './host/kennel/store.js'
import { createStreamHandlers, createTickets } from './host/kennel/stream.js'
import { createWalkerRegistry, WALKER_STATE } from './host/walker/registry.js'
import { normalizeScope, judgeToolCall } from './host/walker/scope.js'
import { describeSignals, evaluateSignals } from './host/walker/watch.js'
import { inspectEvidence } from './host/walker/evidence.js'
import { getShared, setShared } from './host/shared.js'

export const name = 'dsh-acpet-kennel'
export const inject = ['tools']

/** Kennel configuration; every running-time knob is live-editable. */
export const Config = Schema.object({
  maxRunningPerSession: Schema.number().default(8).volatile().description('Running dogs one session may own.'),
  maxRunningGlobal: Schema.number().default(16).volatile().description('Running dogs the whole host may hold.'),
  allowAdopt: Schema.boolean().default(true).volatile(),
  stopGraceMs: Schema.number().default(15000).volatile().description('Cancel-to-kill grace for one stop.'),
  boardRefreshMs: Schema.number().default(1500).volatile(),
  pruneStoppedOlderMs: Schema.number().default(0),
  walkIdleMinutes: Schema.number().default(60).volatile().description('Idle minutes before a walker treats a dog as stuck.'),
  walkStallRounds: Schema.number().default(5).volatile().description('Rounds without progress before a walker gives up.'),
  walkSoftCap: Schema.number().default(4).volatile().description('Walkers this component will run at once.'),
  walkModel: Schema.string().volatile().description('Optional model override for walkers.'),
})

const TICKET_PATH = '/acpet/kennel/ticket'
const STREAM_PATH = '/acpet/kennel/stream'
const HEEL_PATH = '/acpet/kennel/heel'

/** Read a small JSON body; anything larger is refused without buffering it. */
async function readJson(req, limit = 4096) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('body too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text.length > 0 ? JSON.parse(text) : {}
}

const KENNEL_SHAPE = {
  action: S.string(),
  dogs: S.array(S.openObject()),
  adoptable: S.array(S.openObject()),
  counts: S.openObject(),
  dog: S.nullable(S.openObject()),
  removed: S.array(S.string()),
  notice: S.nullable(S.string()),
  walker: S.nullable(S.openObject()),
  heel: S.nullable(S.boolean()),
  resumed: S.array(S.string()),
  evidence: S.nullable(S.openObject()),
}

/** The stable part of the prompt: rules that do not change between turns. */
function kennelPrompt() {
  return [
    'dsh-acpet kennel: you may keep named ACP agents ("dogs") and manage them with acp_kennel.',
    'Actions: list, start, stop, restart, adopt, rename, prune, forget, status.',
    'Names are lowercase kebab; the server appends _<timestamp> when starting or renaming, and reports the real name. Use the reported name afterwards.',
    'A stopped dog keeps its record and can be adopted by another session whose working directory is identical to yours, or restarted when the peer supports session/load or session/resume.',
    'Only what you can see may be touched: your own dogs, plus stopped dogs owned by other sessions in this same working directory.',
  ].join('\n')
}

/**
 * @param {object} ctx - harness context.
 * @param {object} [config] - Kennel configuration.
 */
export function apply(ctx, config = {}) {
  const get = name => (typeof ctx.get === 'function' ? ctx.get(name) : undefined)
  const settings = () => ({
    maxRunningPerSession: Number(cfg(config, 'maxRunningPerSession')) || 8,
    maxRunningGlobal: Number(cfg(config, 'maxRunningGlobal')) || 16,
    allowAdopt: cfg(config, 'allowAdopt') !== false,
    stopGraceMs: Number(cfg(config, 'stopGraceMs')) || 15000,
    boardRefreshMs: Number(cfg(config, 'boardRefreshMs')) || 1500,
    walkIdleMinutes: Number(cfg(config, 'walkIdleMinutes')) || 60,
    walkStallRounds: Number(cfg(config, 'walkStallRounds')) || 5,
    walkSoftCap: Number(cfg(config, 'walkSoftCap')) || 4,
    walkModel: cfg(config, 'walkModel') || null,
  })
  const diagnostics = []
  const onDiagnostic = diagnostic => {
    diagnostics.push({ at: Date.now(), ...diagnostic })
    if (diagnostics.length > 50) diagnostics.shift()
  }
  const core = () => getShared('acpetCore') ?? get('acpetCore') ?? null
  const profile = () => get('profileContext')?.name ?? 'default'
  const store = createKennelStore({
    file: kennelFile(resolveDataDir(cfg(core()?.config, 'dataDir')), profile()),
    onDiagnostic,
  })
  const service = createKennelService({ ctx, config, core, settings, store, onDiagnostic })

  /** One-shot notes per session, delivered with the next kennel tool result. */
  const notices = new Map()
  const noticeFor = sessionId => {
    const value = notices.get(String(sessionId))
    if (value === undefined) return null
    notices.delete(String(sessionId))
    return value
  }

  ctx.provide('acpetKennel', service)
  const releaseShared = setShared('kennel', service)

  // Walker composition: one child agent per dog, composed at creation time by
  // injecting three prompt sections and a tool allowlist (never a preset).
  const walkers = createWalkerRegistry({
    ctx,
    settings: () => ({ idleMinutes: settings().walkIdleMinutes, stallRounds: settings().walkStallRounds }),
    onDiagnostic,
  })
  const teamEnabledFor = agent => {
    try {
      const teams = get('agentTeams')
      return typeof teams?.isEnabled === 'function' ? teams.isEnabled(agent) === true : false
    } catch { return false }
  }
  const heelKeyFor = agent => {
    const header = agent?.session?.header
    const id = header?.parentSession ?? agent?.session?.id
    return typeof id === 'string' ? id : ''
  }
  // `agent/created` carries `{ agent, source, signal }` and is emitted by the
  // agent loop's own scope, so this row must listen globally to see it.
  const attachWalker = payload => {
    const agent = payload?.agent ?? payload
    try {
      walkers.attach(agent, {
        heelEnabled: service.heelEnabled(heelKeyFor(agent)),
        teamEnabled: teamEnabledFor(agent),
      })
    } catch (error) {
      onDiagnostic({ kind: 'walker-attach-failed', error: String(error?.message ?? error) })
    }
  }
  ctx.effect(() => {
    if (typeof ctx.on !== 'function') return () => {}
    const off = ctx.on('agent/created', attachWalker, { global: true })
    diagnostics.push({ kind: 'walker-listener', target: 'ctx.on', ok: true, at: Date.now() })
    return () => { try { off?.() } catch { /* already disposed */ } }
  })

  const tool = buildTool(service, walkers, noticeFor, settings, () => diagnostics.slice(-6))
  const unregister = typeof ctx.tools?.register === 'function' ? ctx.tools.register(tool) : null

  const systemPrompt = get('systemPrompt')
  if (systemPrompt?.section) {
    ctx.effect(() => systemPrompt.section({ name: 'dshAcpetKennel', order: 30, text: kennelPrompt() }))
  }

  // The board sees the walker relationship without a second subscription.
  const decorateDog = dog => ({ ...dog, walker: walkers.forDog(dog.name) ?? null })

  // A settled child means its turn is over: per the same-life-and-death rule the
  // dog it was walking stops too (the record survives, restart stays manual).
  const walkerActivity = new Map()
  const superviseWalkers = async () => {
    const limits = settings()
    for (const record of walkers.list()) {
      if (record.state !== WALKER_STATE.WALKING && record.state !== WALKER_STATE.STARTING) continue
      const poll = await service.pollActivity(record.dog).catch(() => null)
      if (poll === null) continue
      const state = walkerActivity.get(record.dog) ?? { lastEventAt: 0, stalledRounds: 0, lastSignalledAt: 0 }
      if (poll.lastEventAt > 0) state.lastEventAt = poll.lastEventAt
      state.stalledRounds = poll.toolCalls > 0 ? 0 : (state.stalledRounds ?? 0) + 1
      const violation = Array.isArray(poll.events)
        ? poll.events.filter(event => event.kind === 'tool_call').map(event => judgeToolCall(event.payload ?? {}, record.scope ?? { paths: [], allowCommands: null })).find(item => item.outside)
        : null
      const runs = await service.dogRuns(record.dog).catch(() => [])
      const evidenceAt = record.verdict?.at ?? 0
      const unmetRun = runs.find(run =>
        run.state === 'completed'
        && run.stopReason !== 'cancelled'
        && run.endedAt !== null
        && run.endedAt > evidenceAt
        && Date.now() - run.endedAt > 120000)
      const verdict = evaluateSignals({
        now: Date.now(),
        lastEventAt: state.lastEventAt || record.startedAt,
        idleMinutes: limits.walkIdleMinutes,
        turnEnded: Boolean(unmetRun),
        evidenceOk: record.verdict?.ok === true,
        outOfScope: Boolean(violation),
        stalledRounds: state.stalledRounds,
        stallRounds: limits.walkStallRounds,
      })
      walkerActivity.set(record.dog, state)
      if (verdict.fire.length === 0) continue
      if (Date.now() - state.lastSignalledAt < 60000) continue
      state.lastSignalledAt = Date.now()
      const facts = describeSignals(verdict.fire, verdict.reasons) + (violation ? '\n越界证据：' + violation.reason + ' — ' + violation.detail : '')
      const sent = await walkers.notify(record.childId, facts)
      if (!sent) onDiagnostic({ kind: 'walker-unreachable', dog: record.dog, childId: record.childId })
    }
  }

  // Crash fallback only: a walker that vanished and produced nothing for ten
  // minutes must not leave an unsupervised dog running, but this must never
  // interrupt a turn that is still working.
  const reapSettledWalkers = async () => {
    const agents = get('agents')
    if (typeof agents?.get !== 'function') return
    for (const record of walkers.list()) {
      if (record.state !== WALKER_STATE.WALKING && record.state !== WALKER_STATE.STARTING) continue
      if (Date.now() - record.startedAt < 600000) continue
      let live = null
      try { live = agents.get(record.childId) ?? null } catch { live = null }
      if (live !== null) continue
      const activity = walkerActivity.get(record.dog) ?? null
      if (activity !== null && Date.now() - (activity.lastEventAt || record.startedAt) < 600000) continue
      walkers.setState(record.childId, WALKER_STATE.FINISHED)
      if (record.dog !== null) {
        service.undesignateWalker(record.dog)
        onDiagnostic({ kind: 'walker-reaped', dog: record.dog, childId: record.childId })
        await service.stopForSystem(record.dog, 'walker-vanished').catch(() => null)
      }
      walkers.release(record.childId)
      walkerActivity.delete(record.dog)
    }
  }

  ctx.effect(() => {
    const timer = setInterval(() => {
      void superviseWalkers()
      void reapSettledWalkers()
    }, 8000)
    timer.unref?.()
    return () => clearInterval(timer)
  })

  // The board's stream: same origin, no ambient credential, so every request
  // passes the front door and then a single-use ticket bound to one session.
  const webServer = get('webServer')
  if (webServer?.register) {
    const tickets = createTickets()
    const handlers = createStreamHandlers({
      service,
      tickets,
      decorate: decorateDog,
      authorize: req => {
        const connection = get('connection')
        if (!connection?.requestRejection) return undefined
        return connection.requestRejection(req) ?? undefined
      },
      viewerFor: sessionId => {
        const session = get('sessions')?.get?.(sessionId)
        const cwd = session?.header?.cwd
        return typeof cwd === 'string' && cwd.length > 0 ? { sessionId: String(sessionId), cwd } : null
      },
    })
    ctx.effect(() => webServer.register({ kind: 'exact', path: TICKET_PATH, handler: (req, res) => void handlers.ticket(req, res) }))
    ctx.effect(() => webServer.register({ kind: 'exact', path: STREAM_PATH, handler: (req, res) => void handlers.stream(req, res) }))

    // The human's heel switch. Same-origin + the front door's rejection check,
    // because plugin routes are otherwise unauthenticated.
    const heelRoute = async (req, res) => {
      const respond = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'POST' && req.method !== 'GET') {
        res.setHeader?.('allow', 'GET, POST')
        respond(405, { error: 'method not allowed' })
        return
      }
      try {
        const connection = get('connection')
        const rejection = connection?.requestRejection?.(req)
        if (rejection) {
          respond(rejection.status ?? 403, { error: rejection.message ?? 'forbidden' })
          return
        }
        if (req.method === 'GET') {
          const url = new URL(req.url ?? '/', 'http://localhost')
          const sessionId = url.searchParams.get('session')
          if (!sessionId) {
            respond(400, { error: 'session is required' })
            return
          }
          respond(200, { sessionId, heel: service.heelEnabled(sessionId) })
          return
        }
        const body = await readJson(req)
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.length > 0 ? body.sessionId : null
        if (sessionId === null) {
          respond(400, { error: 'sessionId is required' })
          return
        }
        const heel = await service.setHeel(sessionId, body.enabled === true)
        respond(200, { sessionId, heel })
      } catch (error) {
        respond(400, { error: String(error?.message ?? error) })
      }
    }
    ctx.effect(() => webServer.register({ kind: 'exact', path: HEEL_PATH, handler: (req, res) => void heelRoute(req, res) }))
    ctx.effect(() => () => handlers.dispose())
  }

  // A finished stop is worth telling the owner about, once.
  const unsubscribe = service.subscribe(async () => {
    try {
      const snapshot = await service.snapshotFor({ sessionId: '', cwd: '' }).catch(() => null)
      if (!snapshot) return
      for (const dog of snapshot.own ?? []) {
        if (dog.state === 'stopped' && !notices.has(dog.ownerSessionId)) {
          notices.set(dog.ownerSessionId, dog.name + ' is stopped; restart or forget it when convenient.')
        }
      }
    } catch { /* notices are best-effort */ }
  })

  ctx.effect(() => () => {
    unsubscribe?.()
    releaseShared()
    handlersDispose(unregister)
    void service.dispose().catch(() => {})
  })
}

function handlersDispose(unregister) {
  try { unregister?.() } catch { /* already gone */ }
}

/**
 * Build the single control tool; actions mirror the pack's verbs.
 * @param {object} service - pack service.
 * @param {(sessionId: string) => string|null} noticeFor - one-shot note reader.
 * @returns {object} tool definition.
 */
function buildTool(service, walkers, noticeFor, settings, diagnosticsOf = () => []) {
  const ACTIONS = ['list', 'start', 'stop', 'restart', 'adopt', 'rename', 'prune', 'forget', 'status', 'walk', 'heel', 'report']
  const PROPERTIES = {
    action: { type: 'string', enum: ACTIONS },
    dog: { type: 'string', maxLength: 128, allowEmpty: false },
    target: { type: 'string', maxLength: 64, allowEmpty: false },
    name: { type: 'string', maxLength: 96, allowEmpty: false },
    cwd: { type: 'string', maxLength: 1024 },
    state: { type: 'string', enum: ['stopped', 'dead_session'] },
    olderThanMs: { type: 'integer', min: 0 },
    objective: { type: 'string', maxLength: 16384 },
    resumeFrom: { type: 'string', maxLength: 128, allowEmpty: false },
    enabled: { type: 'boolean' },
    evidence: {
      oneOf: [
        { type: 'string', maxLength: 65536 },
        {
          type: 'object',
          properties: {
            sessionId: { type: 'string', maxLength: 256 },
            seq: { type: 'integer', min: 1 },
          },
          required: ['sessionId', 'seq'],
          additionalProperties: false,
        },
      ],
    },
    done: { type: 'boolean' },
    scope: {
      type: 'object',
      properties: {
        paths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1024 } },
        allowCommands: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 512 } },
      },
      additionalProperties: false,
    },
  }
  const withWalker = dog => ({ ...dog, walker: walkers.forDog(dog.name) ?? null })
  return {
    name: 'acp_kennel',
    description: 'Manage the pack of named ACP agents ("dogs"): list what you can see, start a dog, stop it (the record survives), restart a stopped dog when the peer can restore sessions, adopt a stopped dog left by another session in the same working directory, rename it (the server appends a fresh timestamp), prune or forget records, and walk a dog with a dedicated subagent (walk) under the session-level heel mode. Only visible dogs can be touched.',
    parameters: parameters(PROPERTIES, ['action']),
    output: output(KENNEL_SHAPE),
    async execute(args, exec) {
      validateArgs({
        type: 'object',
        properties: PROPERTIES,
        required: ['action'],
        additionalProperties: false,
      }, args ?? {})
      const action = String(args.action)
      const agent = exec?.agent
      const notice = agent?.session?.id ? noticeFor(agent.session.id) : null
      const result = { action, notice, dogs: [], adoptable: [], counts: {}, dog: null, removed: [], walker: null, heel: null, resumed: [], evidence: null }
      try {
        switch (action) {
          case 'list': {
            const listed = await service.list(agent)
            result.dogs = listed.own.map(withWalker)
            result.adoptable = listed.adoptable.map(withWalker)
            result.counts = listed.counts
            result.walker = { status: walkers.status(), active: walkers.list(), diagnostics: diagnosticsOf() }
            break
          }
          case 'status': {
            const snapshot = await service.snapshot(agent)
            result.dogs = snapshot.own.map(withWalker)
            result.adoptable = snapshot.adoptable.map(withWalker)
            result.counts = snapshot.counts
            break
          }
          case 'start': {
            const dog = await service.start(agent, { target: args.target, name: args.name, cwd: args.cwd })
            result.dog = dog
            result.counts = (await service.list(agent)).counts
            break
          }
          case 'stop': {
            result.dog = await service.stop(agent, requireDog(args, 'stop'))
            const walkerId = walkers.childForDog(result.dog.name)
            if (walkerId !== null) {
              walkers.setState(walkerId, WALKER_STATE.FINISHED)
              walkers.release(walkerId)
            }
            service.undesignateWalker(result.dog.name)
            break
          }
          case 'restart': {
            result.dog = await service.restart(agent, requireDog(args, 'restart'))
            break
          }
          case 'adopt': {
            result.dog = await service.adopt(agent, requireDog(args, 'adopt'))
            break
          }
          case 'rename': {
            if (typeof args.name !== 'string' || args.name.length === 0) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'name (the new base) is required for rename')
            result.dog = await service.rename(agent, requireDog(args, 'rename'), args.name)
            break
          }
          case 'prune': {
            result.removed = await service.prune(agent, {
              state: args.state ?? 'dead_session',
              olderThanMs: args.olderThanMs ?? 0,
            })
            break
          }
          case 'forget': {
            result.dog = await service.forget(agent, requireDog(args, 'forget'))
            const walkerId = walkers.childForDog(result.dog.name)
            if (walkerId !== null) walkers.release(walkerId)
            service.undesignateWalker(result.dog.name)
            break
          }
          case 'walk': {
            const objective = typeof args.objective === 'string' ? args.objective.trim() : ''
            if (objective.length === 0) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'objective is required for walk')
            const sources = [args.dog, args.resumeFrom].filter(value => typeof value === 'string' && value.length > 0)
            if (sources.length > 1) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'dog and resumeFrom are mutually exclusive')
            const softCap = settings().walkSoftCap
            if (walkers.list().length >= softCap) {
              const busy = walkers.list().map(item => item.dog).filter(Boolean)
              throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'walker limit reached (' + softCap + ')', { candidates: busy })
            }
            let dog
            if (typeof args.dog === 'string' && args.dog.length > 0) {
              dog = await service.resolve(agent, args.dog)
              if (walkers.childForDog(dog.name)) {
                throw new AcpError(ACP_ERROR.INVALID_REQUEST, dog.name + ' is already being walked')
              }
            } else {
              dog = await service.start(agent, { target: args.target, name: args.name, cwd: args.cwd })
              if (typeof args.resumeFrom === 'string' && args.resumeFrom.length > 0) {
                const old = await service.resolve(agent, args.resumeFrom)
                result.resumed = await service.resumeSessions(agent, dog.name, old.acpSessionIds ?? [])
              }
            }
            const scope = normalizeScope(args.scope, dog.cwd)
            result.dog = dog
            result.walker = await walkers.spawn({
              parent: agent,
              dog,
              objective,
              scope,
              name: args.name ? 'walker-' + String(args.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-') : undefined,
              model: settings().walkModel ?? undefined,
              cwd: dog.cwd,
              signal: exec?.signal,
              onMinted: childId => service.designateWalker(dog.name, childId),
            })
            break
          }
          case 'heel': {
            const key = heelKey(agent)
            if (!key) throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'this session has no id to hold heel state')
            result.heel = await service.setHeel(key, args.enabled === true)
            break
          }
          case 'report': {
            const dogName = requireDog(args, 'report')
            const childId = walkers.childForDog(dogName)
            if (childId === null) throw new AcpError(ACP_ERROR.INVALID_REQUEST, dogName + ' has no walker to report for')
            const raw = args.evidence
            let verdict
            if (raw !== null && typeof raw === 'object') {
              // A reference is checked against the dog's own transcript, so a
              // walker cannot satisfy the gate by formatting text.
              const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : null
              const seq = Number(raw.seq)
              const found = sessionId !== null && Number.isFinite(seq) && seq > 0
                ? await service.dogEvent(dogName, sessionId, seq)
                : { found: false, kind: null }
              verdict = { ok: found.found, kinds: found.found ? ['ref:' + (found.kind ?? 'event')] : [], matched: [] }
            } else {
              verdict = inspectEvidence(raw)
            }
            if (args.done === true && !verdict.ok) {
              throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'no reproducible evidence: pass a transcript reference { sessionId, seq } or textual command/test/diff output before done', { kinds: verdict.kinds })
            }
            walkers.setVerdict(childId, { ok: verdict.ok, kinds: verdict.kinds, done: args.done === true })
            result.evidence = { ok: verdict.ok, kinds: verdict.kinds, done: args.done === true }
            break
          }
          default:
            throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'unknown kennel action ' + action)
        }
      } catch (error) {
        throw toAcpError(error, ACP_ERROR.FAILED)
      }
      return make(KENNEL_SHAPE, result)
    },
  }
}

function requireDog(args, action) {
  if (typeof args.dog !== 'string' || args.dog.length === 0) {
    throw new AcpError(ACP_ERROR.INVALID_REQUEST, 'dog is required for ' + action)
  }
  return args.dog
}

/** The session whose heel switch governs this agent (root, when it has a parent). */
function heelKey(agent) {
  const header = agent?.session?.header
  const id = header?.parentSession ?? agent?.session?.id ?? header?.id
  return typeof id === 'string' && id.length > 0 ? id : null
}

export { composeName }
