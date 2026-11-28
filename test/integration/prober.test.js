import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptStore } from '../../host/transcript.js'
import { createRegistry } from '../../host/registry.js'
import { createProber } from '../../host/prober.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { MOCK_AGENT } from '../helpers/mock-connection.mjs'

async function harness({ profile = 'full', scenario = 'default' } = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-probe-'))
  const transcript = createTranscriptStore({ maxEvents: 500, maxEventBytes: 65536 })
  const spawn = createNodeSpawnAdapter()
  const ctx = { workingDirectory: { defaultDirectory: workspace, get: () => workspace } }
  const config = {
    targets: [{ id: 'mock', command: process.execPath, args: [MOCK_AGENT], title: 'mock', env: { MOCK_PROFILE: profile, MOCK_SCENARIO: scenario, MOCK_CWD: workspace } }],
    defaultTarget: 'mock',
    connectTimeoutMs: 10000,
    requestTimeoutMs: 5000,
    dataDir: join(workspace, 'dsh-acpet-data'),
    probe: { defaultDepth: 'shallow', staleAfterMs: 3600000, deepTimeoutMs: 30000 },
    policy: { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: false }, terminal: { enabled: true, maxSessions: 2 } },
    limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 500, maxEventBytes: 65536, maxTranscriptBytes: 262144 },
  }
  const registry = createRegistry({ ctx, config, transcript, spawn })
  const prober = createProber({ registry, transcript, config })
  return {
    registry, prober, transcript, workspace,
    cleanup: async () => {
      await registry.disposeAll()
      await new Promise(resolve => setTimeout(resolve, 80))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

const step = (result, method) => result.probe.steps.find(item => item.method === method)

test('shallow probing exercises the cheap optional methods on scratch sessions', async () => {
  const h = await harness({ profile: 'full' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    assert.equal(result.cached, false)
    assert.equal(step(result, 'session/new').verdict, 'supported')
    assert.equal(step(result, 'session/list').verdict, 'supported')
    assert.equal(step(result, 'session/set_mode').verdict, 'supported')
    assert.equal(step(result, 'session/set_config_option').verdict, 'supported')
    assert.equal(step(result, 'session/close').verdict, 'supported')
    assert.equal(step(result, 'session/delete').verdict, 'supported')
    assert.equal(result.capability.mismatches.length, 0)
    assert.equal(result.probe.subagentsExposed, false)
    assert.equal(h.registry.list().length, 0, 'a finished probe must not leave a dead connection record')
  } finally { await h.cleanup() }
})

test('a declared-but-rejected method surfaces as a mismatch', async () => {
  const h = await harness({ profile: 'lying-declared' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    const deleted = step(result, 'session/delete')
    assert.equal(deleted.verdict, 'unsupported')
    assert.equal(deleted.evidence.code, -32601)
    const mismatch = result.capability.mismatches.find(item => item.method === 'session/delete')
    assert.equal(mismatch.declared, 'supported')
    assert.equal(mismatch.observed, 'unsupported')
  } finally { await h.cleanup() }
})

test('an implemented-but-undeclared method is discovered', async () => {
  const h = await harness({ profile: 'silent-impl' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    assert.equal(step(result, 'session/delete').verdict, 'supported')
    const mismatch = result.capability.mismatches.find(item => item.method === 'session/delete')
    assert.equal(mismatch.declared, 'unsupported')
    assert.equal(mismatch.observed, 'supported')
  } finally { await h.cleanup() }
})

test('a minimal server reports unsupported methods without inventing support', async () => {
  const h = await harness({ profile: 'minimal' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'full' })
    for (const method of ['session/list', 'session/close', 'session/resume', 'session/load']) {
      assert.equal(step(result, method).verdict, 'unsupported', method)
    }
  } finally { await h.cleanup() }
})

test('declare depth never creates a session or spends a prompt', async () => {
  const h = await harness({ profile: 'full' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'declare' })
    assert.equal(result.depth, 'declare')
    assert.equal(result.probe.steps.length, 0)
    assert.equal(h.transcript.all().length, 0)
  } finally { await h.cleanup() }
})

test('a fresh cache hit answers without spawning or probing', async () => {
  const h = await harness({ profile: 'full' })
  try {
    const first = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    const second = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    assert.equal(second.cached, true)
    assert.equal(second.probe.steps.length, 0)
    assert.equal(second.fingerprint, first.fingerprint)
    assert.equal(second.capability.verdicts.length, first.capability.verdicts.length)
    const refreshed = await h.prober.probe({ target: 'mock', depth: 'shallow', refresh: true })
    assert.equal(refreshed.cached, false)
    assert.equal(refreshed.probe.steps.length > 0, true)
  } finally { await h.cleanup() }
})

test('deep probing spends one prompt and observes the update kinds', async () => {
  const h = await harness({ profile: 'full', scenario: 'default' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'full', deep: true })
    assert.equal(result.deep, true)
    assert.equal(result.probe.updateKinds.includes('agent_message_chunk'), true)
    assert.equal(result.probe.updateKinds.includes('tool_call'), true)
    assert.equal(result.probe.updateKinds.includes('usage_update'), true)
    assert.equal(step(result, 'session/prompt').verdict, 'supported')
    assert.equal(step(result, 'session/load').verdict, 'supported')
    assert.equal(step(result, 'session/resume').verdict, 'supported')
  } finally { await h.cleanup() }
})

test('a probe on an existing connection leaves it running', async () => {
  const h = await harness()
  try {
    await h.registry.connect({ target: 'mock' })
    assert.equal(h.registry.list().length, 1)
    const result = await h.prober.probe({ target: 'mock', depth: 'shallow', refresh: true })
    assert.equal(result.cached, false)
    assert.equal(h.registry.list().length, 1)
    assert.equal(result.probe.notes.some(note => note.includes('reused')), true)
  } finally { await h.cleanup() }
})

test('concurrent probes are serialized instead of sharing one connection', async () => {
  const h = await harness()
  try {
    const [first, second] = await Promise.all([
      h.prober.probe({ target: 'mock', depth: 'shallow', refresh: true }),
      h.prober.probe({ target: 'mock', depth: 'shallow', refresh: true }),
    ])
    for (const result of [first, second]) {
      assert.equal(result.cached, false)
      assert.equal(step(result, 'session/list').verdict, 'supported')
      assert.equal(result.probe.notes.some(note => note.includes('reused')), false)
    }
    assert.equal(step(first, 'session/new').verdict, step(second, 'session/new').verdict)
    assert.equal(h.registry.list().length, 0)
  } finally { await h.cleanup() }
})

test('a shallower probe does not erase deeper cached findings', async () => {
  const h = await harness()
  try {
    await h.prober.probe({ target: 'mock', depth: 'shallow', refresh: true })
    const declared = await h.prober.probe({ target: 'mock', depth: 'declare', refresh: true })
    assert.equal(declared.probe.notes.some(note => note.includes('existing findings are deeper')), true)
    const cached = await h.prober.probe({ target: 'mock', depth: 'shallow' })
    assert.equal(cached.cached, true)
    assert.equal(cached.probe.cachedDepth, 'shallow')
  } finally { await h.cleanup() }
})

test('deep probing detects subagent exposure', async () => {
  const h = await harness({ profile: 'full', scenario: 'subagent' })
  try {
    const result = await h.prober.probe({ target: 'mock', depth: 'full', deep: true })
    assert.equal(result.probe.subagentsExposed, true)
    assert.equal(result.probe.updateKinds.includes('subagent_update'), true)
    assert.equal(result.probe.updateKinds.includes('session_message'), true)
  } finally { await h.cleanup() }
})



