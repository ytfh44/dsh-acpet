import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKennelService } from '../../host/kennel/service.js'
import { createKennelStore, kennelFile } from '../../host/kennel/store.js'
import { createWalkerRegistry } from '../../host/walker/registry.js'

const CWD = 'E:\\repo'

/** A service whose one connection exposes a scripted transcript. */
async function harness() {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-walker-supervision-'))
  const pages = new Map()
  const transcript = {
    events(sessionId, { since = 0 } = {}) {
      const all = pages.get(sessionId) ?? []
      const events = all.filter(event => event.seq > since)
      return { events, nextSeq: events.length > 0 ? events.at(-1).seq : since, truncated: false }
    },
  }
  const connection = {
    id: 'conn-1',
    target: { id: 'mock' },
    transcript,
    alive: true,
    async close() { this.alive = false },
    async cancel() {},
  }
  const registry = {
    connections: [connection],
    async connect() { return { connection } },
    async disconnect() {},
    async disposeAll() {},
    diagnose() {},
  }
  const core = {
    createRegistry: () => registry,
    defaultTargetId: () => 'mock',
    async probeCapability() { return { supported: ['session/load'], evidence: { at: 1 } } },
  }
  const store = createKennelStore({ file: kennelFile(workspace, 'test') })
  const service = createKennelService({
    ctx: {},
    config: {},
    core,
    settings: () => ({ maxRunningPerSession: 4, maxRunningGlobal: 8, allowAdopt: true, stopGraceMs: 1000 }),
    store,
    now: () => 1_700_000_000_000,
  })
  await service.init()
  const agent = { session: { id: 'session-owner', header: { cwd: CWD } } }
  return { service, pages, agent, registry, cleanup: async () => { await service.dispose(); await rm(workspace, { recursive: true, force: true }) } }
}

test('heel is per session and survives a reload', async () => {
  const a = await harness()
  assert.equal(a.service.heelEnabled('session-1'), false)
  assert.equal(await a.service.setHeel('session-1', true), true)
  assert.equal(a.service.heelEnabled('session-1'), true)
  assert.deepEqual(a.service.heelSessions(), ['session-1'])
  assert.equal(await a.service.setHeel('session-1', false), false)
  a.service.dispose?.()
  await a.cleanup()

  const workspace = await mkdtemp(join(tmpdir(), 'acpet-walker-heel-'))
  const store = createKennelStore({ file: kennelFile(workspace, 'test') })
  const service = createKennelService({
    ctx: {}, config: {}, core: { createRegistry: () => ({ connect: async () => ({ connection: { close: async () => {} } }), disconnect: async () => {}, disposeAll: async () => {} }) },
    settings: () => ({ maxRunningPerSession: 2, maxRunningGlobal: 4, allowAdopt: true, stopGraceMs: 100 }),
    store,
  })
  await service.init()
  await service.setHeel('session-2', true)
  const reloaded = createKennelService({
    ctx: {}, config: {}, core: { createRegistry: () => ({ connect: async () => ({ connection: { close: async () => {} } }), disconnect: async () => {}, disposeAll: async () => {} }) },
    settings: () => ({ maxRunningPerSession: 2, maxRunningGlobal: 4, allowAdopt: true, stopGraceMs: 100 }),
    store,
  })
  await reloaded.init()
  assert.equal(reloaded.heelEnabled('session-2'), true, 'heel is durable')
  await rm(workspace, { recursive: true, force: true })
})

test('pollActivity reads each dog event once and counts tool calls', async () => {
  const h = await harness()
  const dog = await h.service.start(h.agent, { target: 'mock', name: 'alpha' })
  await h.service.noteSession(dog.name, 'sess-1')
  h.pages.set('sess-1', [
    { seq: 1, kind: 'agent_message_chunk', payload: { text: 'hi' } },
    { seq: 2, kind: 'tool_call', payload: { kind: 'edit', locations: [{ path: CWD + '\\a.ts' }] } },
  ])
  const first = await h.service.pollActivity(dog.name)
  assert.equal(first.events.length, 2)
  assert.equal(first.toolCalls, 1)
  assert.ok(first.lastEventAt > 0, 'fresh events move the activity clock')

  h.pages.set('sess-1', [
    { seq: 1, kind: 'agent_message_chunk', payload: { text: 'hi' } },
    { seq: 2, kind: 'tool_call', payload: {} },
    { seq: 3, kind: 'agent_message_chunk', payload: { text: 'again' } },
  ])
  const second = await h.service.pollActivity(dog.name)
  assert.deepEqual(second.events.map(event => event.seq), [3], 'cursors prevent re-reading')
  assert.equal(second.toolCalls, 0)
  await h.cleanup()
})

test('pollActivity ignores stopped dogs and missing connections', async () => {
  const h = await harness()
  const dog = await h.service.start(h.agent, { target: 'mock', name: 'beta' })
  await h.service.stop(h.agent, dog.name)
  assert.equal(await h.service.pollActivity(dog.name), null)
  assert.equal(await h.service.pollActivity('nope'), null)
  await h.cleanup()
})

test('a walker can be notified only while it is live', async () => {
  const calls = []
  let live = { followup: async content => { calls.push(content) } }
  const ctx = {
    get(name) {
      if (name === 'agents') return { get: () => live }
      if (name === 'subagents') return { startActivation: async spec => ({ childId: spec.childId }), sendMessage: async () => {} }
      return undefined
    },
  }
  const walkers = createWalkerRegistry({ ctx, settings: () => ({ idleMinutes: 60, stallRounds: 5 }) })
  assert.equal(await walkers.notify('session-walker-1', 'idle: 61 minutes'), true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [{ type: 'text', text: 'idle: 61 minutes' }])
  live = null
  assert.equal(await walkers.notify('session-walker-1', 'again'), false)
})

test('a transcript reference is verified instead of trusted', async () => {
  const h = await harness()
  const dog = await h.service.start(h.agent, { target: 'mock', name: 'refdog' })
  await h.service.noteSession(dog.name, 'sess-1')
  h.pages.set('sess-1', [{ seq: 5, kind: 'agent_message_chunk', payload: { text: 'OK' } }])
  assert.deepEqual(await h.service.dogEvent(dog.name, 'sess-1', 5), { found: true, kind: 'agent_message_chunk' })
  assert.deepEqual(await h.service.dogEvent(dog.name, 'sess-1', 6), { found: false, kind: null })
  assert.deepEqual(await h.service.dogEvent('nope', 'sess-1', 5), { found: false, kind: null })
  await h.cleanup()
})

test('dogRuns exposes completed turns for the unmet signal', async () => {
  const h = await harness()
  const dog = await h.service.start(h.agent, { target: 'mock', name: 'runner' })
  await h.service.noteSession(dog.name, 'sess-1')
  h.registry.connections[0].runs = new Map([
    ['run-1', { runId: 'run-1', sessionId: 'sess-1', state: 'completed', stopReason: 'end_turn', endedAt: 1_700_000_000_000 }],
    ['run-2', { runId: 'run-2', sessionId: 'other', state: 'completed', stopReason: 'end_turn', endedAt: 1 }],
  ])
  const listed = await h.service.dogRuns(dog.name)
  assert.deepEqual(listed.map(run => run.runId), ['run-1'], "only this dog's sessions count")
  assert.equal(listed[0].stopReason, 'end_turn')
  await h.cleanup()
})
