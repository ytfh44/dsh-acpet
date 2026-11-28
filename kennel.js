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
})

const TICKET_PATH = '/acpet/kennel/ticket'
const STREAM_PATH = '/acpet/kennel/stream'

const KENNEL_SHAPE = {
  action: S.string(),
  dogs: S.array(S.openObject()),
  adoptable: S.array(S.openObject()),
  counts: S.openObject(),
  dog: S.nullable(S.openObject()),
  removed: S.array(S.string()),
  notice: S.nullable(S.string()),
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
  const tool = buildTool(service, noticeFor)
  const unregister = typeof ctx.tools?.register === 'function' ? ctx.tools.register(tool) : null

  const systemPrompt = get('systemPrompt')
  if (systemPrompt?.section) {
    ctx.effect(() => systemPrompt.section({ name: 'dshAcpetKennel', order: 30, text: kennelPrompt() }))
  }

  // The board's stream: same origin, no ambient credential, so every request
  // passes the front door and then a single-use ticket bound to one session.
  const webServer = get('webServer')
  if (webServer?.register) {
    const tickets = createTickets()
    const handlers = createStreamHandlers({
      service,
      tickets,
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
function buildTool(service, noticeFor) {
  const ACTIONS = ['list', 'start', 'stop', 'restart', 'adopt', 'rename', 'prune', 'forget', 'status']
  const PROPERTIES = {
    action: { type: 'string', enum: ACTIONS },
    dog: { type: 'string', maxLength: 128, allowEmpty: false },
    target: { type: 'string', maxLength: 64, allowEmpty: false },
    name: { type: 'string', maxLength: 96, allowEmpty: false },
    cwd: { type: 'string', maxLength: 1024 },
    state: { type: 'string', enum: ['stopped', 'dead_session'] },
    olderThanMs: { type: 'integer', min: 0 },
  }
  return {
    name: 'acp_kennel',
    description: 'Manage the pack of named ACP agents ("dogs"): list what you can see, start a dog, stop it (the record survives), restart a stopped dog when the peer can restore sessions, adopt a stopped dog left by another session in the same working directory, rename it (the server appends a fresh timestamp), and prune or forget records. Only visible dogs can be touched.',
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
      const result = { action, notice, dogs: [], adoptable: [], counts: {}, dog: null, removed: [] }
      try {
        switch (action) {
          case 'list': {
            const listed = await service.list(agent)
            result.dogs = listed.own
            result.adoptable = listed.adoptable
            result.counts = listed.counts
            break
          }
          case 'status': {
            const snapshot = await service.snapshot(agent)
            result.dogs = snapshot.own
            result.adoptable = snapshot.adoptable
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

export { composeName }
