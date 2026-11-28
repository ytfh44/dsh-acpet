import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptStore } from '../../host/transcript.js'
import { createRegistry } from '../../host/registry.js'
import { createProber } from '../../host/prober.js'
import { createAutoProbe } from '../../host/autoprobe.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { MOCK_AGENT } from '../helpers/mock-connection.mjs'

/** A registry/prober pair whose process spawns are counted. */
async function harness({ command = process.execPath, autoProbe = true, delayMs = 1 } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-auto-'))
  const transcript = createTranscriptStore({ maxEvents: 500, maxEventBytes: 65536 })
  const adapter = createNodeSpawnAdapter()
  let spawns = 0
  const spawn = spec => { spawns += 1; return adapter(spec) }
  const ctx = {
    workingDirectory: { defaultDirectory: workspace, get: () => workspace },
    subprocess: { resolveExecutable: async name => { if (name === 'missing-binary') throw new Error('no such executable: ' + name); return name } },
  }
  const config = {
    targets: [{ id: 'mock', command, args: [MOCK_AGENT], title: 'mock', env: { MOCK_PROFILE: 'full', MOCK_SCENARIO: 'default', MOCK_CWD: workspace } }],
    defaultTarget: 'mock',
    connectTimeoutMs: 10000,
    requestTimeoutMs: 5000,
    dataDir: join(workspace, 'dsh-acpet-data'),
    probe: { defaultDepth: 'shallow', autoProbe, autoProbeDepth: 'shallow', autoProbeDelayMs: delayMs, staleAfterMs: 3600000, deepTimeoutMs: 30000, hintOnError: true },
    policy: { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: false }, terminal: { enabled: true, maxSessions: 2 } },
    limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 500, maxEventBytes: 65536, maxTranscriptBytes: 262144 },
  }
  const diagnostics = []
  const registry = createRegistry({ ctx, config, transcript, spawn })
  const prober = createProber({ registry, transcript, config })
  const autoProbe2 = createAutoProbe({ config, registry, prober, onDiagnostic: diagnostic => diagnostics.push(diagnostic) })
  return {
    registry, prober, autoProbe: autoProbe2, transcript, workspace, config, diagnostics,
    get spawns() { return spawns },
    cleanup: async () => {
      autoProbe2.dispose()
      await registry.disposeAll()
      await new Promise(resolve => setTimeout(resolve, 80))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

test('a startup run probes every target once and records the outcome', async () => {
  const h = await harness()
  try {
    await h.autoProbe.run('startup')
    const state = h.autoProbe.stateOf('mock')
    assert.equal(state.state, 'done')
    assert.equal(state.trigger, 'startup')
    assert.equal(state.cached, false)
    assert.equal(state.depth, 'shallow')
    assert.equal(state.mismatchCount, 0)
    assert.equal(state.quirkCount, 0)
    assert.equal(h.spawns > 0, true)
    assert.equal(h.diagnostics.length, 0)
  } finally { await h.cleanup() }
})

test('a later run is served from the capability cache without spawning', async () => {
  const h = await harness()
  try {
    await h.autoProbe.run('startup')
    const before = h.spawns
    await h.autoProbe.run('targets-changed')
    const state = h.autoProbe.stateOf('mock')
    assert.equal(state.state, 'done')
    assert.equal(state.cached, true)
    assert.equal(state.trigger, 'targets-changed')
    assert.equal(h.spawns, before)
  } finally { await h.cleanup() }
})

test('an unavailable target fails without spawning', async () => {
  const h = await harness({ command: 'missing-binary' })
  try {
    await h.autoProbe.run('startup')
    const state = h.autoProbe.stateOf('mock')
    assert.equal(state.state, 'failed')
    assert.match(state.error, /no such executable/)
    assert.equal(h.spawns, 0)
    assert.equal(h.diagnostics.some(item => item.kind === 'auto-probe-unavailable'), true)
  } finally { await h.cleanup() }
})

test('autoProbe false never schedules a run', async () => {
  const h = await harness({ autoProbe: false })
  try {
    h.autoProbe.schedule('startup')
    await wait(40)
    assert.equal(h.spawns, 0)
    assert.equal(h.autoProbe.stateOf('mock'), null)
  } finally { await h.cleanup() }
})

test('a cancelled schedule never runs', async () => {
  const h = await harness({ delayMs: 1000 })
  try {
    h.autoProbe.schedule('startup')
    h.autoProbe.cancel()
    await wait(40)
    assert.equal(h.spawns, 0)
    assert.equal(h.autoProbe.stateOf('mock'), null)
  } finally { await h.cleanup() }
})

test('a disposed controller refuses further runs', async () => {
  const h = await harness()
  try {
    h.autoProbe.dispose()
    await h.autoProbe.run('startup')
    assert.equal(h.spawns, 0)
    assert.equal(h.autoProbe.stateOf('mock'), null)
  } finally { await h.cleanup() }
})

test('a manual refresh records fresh facts in the same state map', async () => {
  const h = await harness()
  try {
    h.autoProbe.recordManual('mock', { depth: 'full', cached: false, probe: { durationMs: 12 }, capability: { mismatches: [{}], quirks: [{}] } })
    const state = h.autoProbe.stateOf('mock')
    assert.equal(state.state, 'done')
    assert.equal(state.trigger, 'manual')
    assert.equal(state.depth, 'full')
    assert.equal(state.durationMs, 12)
    assert.equal(state.mismatchCount, 1)
    assert.equal(state.quirkCount, 1)
    assert.deepEqual(Object.keys(h.autoProbe.snapshot()), ['mock'])
  } finally { await h.cleanup() }
})
