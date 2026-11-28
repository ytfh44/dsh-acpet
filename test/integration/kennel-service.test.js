import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKennelService } from '../../host/kennel/service.js'
import { createKennelStore, kennelFile } from '../../host/kennel/store.js'

const CWD = 'E:\\repo'

function fakeRegistryFactory() {
  const created = []
  const factory = () => {
    const connections = []
    const registry = {
      connections,
      diagnose() {},
      async connect({ target, cwd }) {
        const connection = {
          id: 'conn-' + created.length + '-' + connections.length,
          target: { id: target },
          cwd,
          alive: true,
          cancelled: [],
          loaded: [],
          async cancel(params) { this.cancelled.push(params.sessionId) },
          async loadSession(params) { this.loaded.push(params.sessionId) },
          async resumeSession(params) { this.loaded.push(params.sessionId) },
          async close() { this.alive = false },
        }
        connections.push(connection)
        return { connection }
      },
      async disconnect(id) {
        const connection = connections.find(item => item.id === id)
        if (connection) { connection.alive = false; await connection.close() }
      },
      async disposeAll() {
        for (const connection of connections) { connection.alive = false }
      },
    }
    created.push(registry)
    return registry
  }
  return { factory, created }
}

async function harness({ supported = ['session/load', 'session/resume'], settings = {}, dataDir } = {}) {
  const workspace = dataDir ?? await mkdtemp(join(tmpdir(), 'acpet-kennel-'))
  const { factory } = fakeRegistryFactory()
  const probes = []
  const core = {
    createRegistry: factory,
    defaultTargetId: () => 'mock',
    async probeCapability(target) {
      probes.push(target)
      return { supported, evidence: { at: Date.now(), version: '9.9.9', mismatches: 0, quirks: 0, depth: 'shallow' } }
    },
  }
  const store = createKennelStore({ file: kennelFile(workspace, 'test') })
  const service = createKennelService({
    ctx: {},
    config: {},
    core,
    settings: () => ({ maxRunningPerSession: 2, maxRunningGlobal: 3, allowAdopt: true, stopGraceMs: 5000, ...settings }),
    store,
    now: () => 1_700_000_000_000,
  })
  await service.init()
  const agent = cwd => ({ session: { id: 'session-' + cwd.length, header: { cwd } } })
  return { service, store, workspace, agent, probes, cleanup: async () => { await service.dispose(); await rm(workspace, { recursive: true, force: true }).catch(() => {}) } }
}

test('start creates a running dog with a timestamped name and persists it', async () => {
  const h = await harness()
  try {
    const dog = await h.service.start(h.agent(CWD), { target: 'mock' })
    assert.match(dog.name, /^mock_[0-9a-z]+$/)
    assert.equal(dog.state, 'running')
    assert.equal(dog.cwd, CWD)
    const document = JSON.parse(await readFile(kennelFile(h.workspace, 'test'), 'utf8'))
    assert.equal(document.dogs.length, 1)
    assert.equal(document.dogs[0].name, dog.name)
    assert.equal(document.dogs[0].state, 'running')
  } finally { await h.cleanup() }
})

test('stop keeps the record and marks it stopped', async () => {
  const h = await harness()
  try {
    const dog = await h.service.start(h.agent(CWD), { target: 'mock' })
    await h.service.noteSession(dog.name, 'acp-1')
    const stopped = await h.service.stop(h.agent(CWD), dog.name)
    assert.equal(stopped.state, 'stopped')
    const listed = await h.service.list(h.agent(CWD))
    assert.deepEqual(listed.own.map(item => item.state), ['stopped'])
    assert.equal(listed.counts.stopped, 1)
  } finally { await h.cleanup() }
})

test('visibility follows the owner working directory, not the dog cwd', async () => {
  const h = await harness()
  try {
    const dog = await h.service.start(h.agent(CWD), { target: 'mock', cwd: 'E:\\elsewhere' })
    await h.service.stop(h.agent(CWD), dog.name)
    const other = { session: { id: 'session-other', header: { cwd: CWD } } }
    const listed = await h.service.list(other)
    assert.deepEqual(listed.adoptable.map(item => item.name), [dog.name])
    assert.equal(listed.counts.own, 0)
    const elsewhere = { session: { id: 'session-x', header: { cwd: 'E:\\other' } } }
    assert.deepEqual((await h.service.list(elsewhere)).adoptable, [])
    assert.deepEqual((await h.service.list(elsewhere)).own, [])
  } finally { await h.cleanup() }
})

test('adopt transfers ownership and keeps the name and cwd', async () => {
  const h = await harness()
  try {
    const dog = await h.service.start(h.agent(CWD), { target: 'mock' })
    await h.service.stop(h.agent(CWD), dog.name)
    const other = { session: { id: 'session-other', header: { cwd: CWD } } }
    const adopted = await h.service.adopt(other, dog.name)
    assert.equal(adopted.ownerSessionId, 'session-other')
    assert.equal(adopted.name, dog.name)
    assert.equal(adopted.cwd, CWD)
    assert.deepEqual((await h.service.list(other)).own.map(item => item.name), [dog.name])
  } finally { await h.cleanup() }
})

test('rename recomputes the timestamp and keeps the record', async () => {
  const h = await harness()
  try {
    const dog = await h.service.start(h.agent(CWD), { target: 'mock' })
    const before = dog.name
    const renamed = await h.service.rename(h.agent(CWD), before, 'reviewer')
    assert.match(renamed.name, /^reviewer_[0-9a-z]+$/)
    assert.notEqual(renamed.name, before)
    const listed = await h.service.list(h.agent(CWD))
    assert.deepEqual(listed.own.map(item => item.name), [renamed.name])
    await assert.rejects(h.service.resolve(h.agent(CWD), before), /no dog named/)
  } finally { await h.cleanup() }
})

test('restart refuses without evidence and restores sessions with it', async () => {
  const refused = await harness({ supported: [] })
  try {
    const dog = await refused.service.start(refused.agent(CWD), { target: 'mock' })
    await refused.service.stop(refused.agent(CWD), dog.name)
    await assert.rejects(refused.service.restart(refused.agent(CWD), dog.name), /cannot be restarted/)
  } finally { await refused.cleanup() }

  const ok = await harness()
  try {
    const dog = await ok.service.start(ok.agent(CWD), { target: 'mock' })
    await ok.service.noteSession(dog.name, 'acp-session-1')
    await ok.service.stop(ok.agent(CWD), dog.name)
    const restarted = await ok.service.restart(ok.agent(CWD), dog.name)
    assert.equal(restarted.state, 'running')
    assert.deepEqual(restarted.acpSessionIds, ['acp-session-1'])
    assert.equal(ok.probes.at(-1), 'mock')
  } finally { await ok.cleanup() }
})

test('capacity is enforced and reported with candidates', async () => {
  const h = await harness({ settings: { maxRunningPerSession: 1 } })
  try {
    const first = await h.service.start(h.agent(CWD), { target: 'mock' })
    await assert.rejects(h.service.start(h.agent(CWD), { target: 'mock' }), error => {
      assert.match(error.message, /session limit/)
      assert.deepEqual(error.details?.candidates, [first.name])
      return true
    })
  } finally { await h.cleanup() }
})

test('a persisted running dog reloads as stopped', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-kennel-crash-'))
  const file = kennelFile(workspace, 'test')
  // Simulate a host that died mid-run: the document still says running.
  await writeFile(file, JSON.stringify({
    version: 1,
    seq: 4,
    dogs: [{
      name: 'mock_abc', target: 'mock', cwd: CWD, ownerSessionId: 'session-a', ownerCwd: CWD,
      state: 'running', acpSessionIds: ['acp-1'], createdAt: 1, stoppedAt: null, lastProbe: null, restartable: null,
    }],
  }), 'utf8')
  const h = await harness({ dataDir: workspace })
  try {
    const listed = await h.service.list(h.agent(CWD))
    assert.deepEqual(listed.own, [], 'the record belongs to another session')
    assert.equal(listed.adoptable[0].name, 'mock_abc')
    assert.equal(listed.adoptable[0].state, 'stopped', 'a dog cannot survive the host as running')
    assert.deepEqual(listed.adoptable[0].acpSessionIds, ['acp-1'])
  } finally { await h.cleanup() }
})

test('prune only removes records that match its filter; forget drops one', async () => {
  const h = await harness()
  try {
    const a = await h.service.start(h.agent(CWD), { target: 'mock' })
    const b = await h.service.start(h.agent(CWD), { target: 'mock' })
    await h.service.stop(h.agent(CWD), a.name)
    const removed = await h.service.prune(h.agent(CWD), { state: 'dead_session' })
    assert.deepEqual(removed, [], 'ordinary stopped dogs are kept by default')
    await h.service.forget(h.agent(CWD), b.name)
    const listed = await h.service.list(h.agent(CWD))
    assert.deepEqual(listed.own.map(item => item.name), [a.name])
  } finally { await h.cleanup() }
})

test('ensureDefault creates exactly one dog per session', async () => {
  const h = await harness()
  try {
    const first = await h.service.ensureDefault(h.agent(CWD), {})
    const second = await h.service.ensureDefault(h.agent(CWD), {})
    assert.equal(first.name, second.name)
    const listed = await h.service.list(h.agent(CWD))
    assert.equal(listed.own.length, 1)
  } finally { await h.cleanup() }
})

test('resumeFrom restores an old dog session onto a new dog on evidence', async () => {
  const h = await harness()
  try {
    const old = await h.service.start(h.agent(CWD), { target: 'mock', name: 'old' })
    await h.service.noteSession(old.name, 'acp-old-1')
    await h.service.stop(h.agent(CWD), old.name)

    const fresh = await h.service.start(h.agent(CWD), { target: 'mock', name: 'fresh' })
    const restored = await h.service.resumeSessions(h.agent(CWD), fresh.name, ['acp-old-1'])
    assert.deepEqual(restored, ['acp-old-1'])
    const listed = await h.service.list(h.agent(CWD))
    const record = listed.own.find(item => item.name === fresh.name)
    assert.equal(record.state, 'running')
    assert.deepEqual(record.acpSessionIds, ['acp-old-1'])
  } finally { await h.cleanup() }
})

test('resumeFrom refuses when the peer cannot load or resume', async () => {
  const h = await harness({ supported: [] })
  try {
    const fresh = await h.service.start(h.agent(CWD), { target: 'mock', name: 'fresh2' })
    await assert.rejects(
      h.service.resumeSessions(h.agent(CWD), fresh.name, ['nope']),
      /does not support session\/load or session\/resume/,
    )
  } finally { await h.cleanup() }
})
