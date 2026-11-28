import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptStore } from '../../host/transcript.js'
import { createRegistry } from '../../host/registry.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { MOCK_AGENT } from '../helpers/mock-connection.mjs'

async function harness() {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-targets-'))
  const transcript = createTranscriptStore({ maxEvents: 200, maxEventBytes: 65536 })
  const spawn = createNodeSpawnAdapter()
  const ctx = {
    workingDirectory: { defaultDirectory: workspace, get: () => workspace },
    subprocess: { resolveExecutable: async name => name },
  }
  const config = {
    targets: [{ id: 'mock', command: process.execPath, args: [MOCK_AGENT], title: 'mock', env: { MOCK_PROFILE: 'full', MOCK_CWD: workspace } }],
    defaultTarget: 'mock',
    connectTimeoutMs: 10000,
    requestTimeoutMs: 5000,
    dataDir: join(workspace, 'dsh-acpet-data'),
  }
  const registry = createRegistry({ ctx, config, transcript, spawn })
  return {
    registry, config, workspace,
    cleanup: async () => {
      await registry.disposeAll()
      await new Promise(resolve => setTimeout(resolve, 80))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

test('a title-only edit keeps the live connection', async () => {
  const h = await harness()
  try {
    await h.registry.connect({})
    assert.equal(h.registry.list().length, 1)
    h.config.targets[0].title = 'Renamed'
    const change = h.registry.refreshTargets()
    assert.equal(change.removed.length, 0)
    assert.equal(change.changed.length, 0)
    const closed = await h.registry.applyTargetChange(change)
    assert.deepEqual(closed, [])
    assert.equal(h.registry.list().length, 1)
    assert.equal(h.registry.targetOf('mock').title, 'Renamed')
  } finally { await h.cleanup() }
})

test('a material edit closes the connection and records why', async () => {
  const h = await harness()
  try {
    await h.registry.connect({})
    h.config.targets[0].args = ['--changed']
    const change = h.registry.refreshTargets()
    assert.equal(change.changed.length, 1)
    assert.equal(change.changed[0].id, 'mock')
    const closed = await h.registry.applyTargetChange(change)
    assert.deepEqual(closed, ['mock'])
    assert.equal(h.registry.list().length, 0)
    const diagnostic = h.registry.diagnostics().find(item => item.kind === 'target-config-changed')
    assert.equal(diagnostic.target, 'mock')
    assert.match(diagnostic.reason, /command, args, candidates or env changed/)
  } finally { await h.cleanup() }
})

test('a removed target is closed and the list falls back to host defaults', async () => {
  const h = await harness()
  try {
    await h.registry.connect({})
    h.config.targets = []
    const change = h.registry.refreshTargets()
    assert.deepEqual(change.removed.map(target => target.id), ['mock'])
    assert.deepEqual(h.registry.targets.map(target => target.id), ['omp', 'opencode'])
    const closed = await h.registry.applyTargetChange(change)
    assert.deepEqual(closed, ['mock'])
    assert.equal(h.registry.list().length, 0)
  } finally { await h.cleanup() }
})

test('a stale default target falls back and is diagnosed', async () => {
  const h = await harness()
  try {
    h.config.defaultTarget = 'gone'
    h.registry.refreshTargets()
    assert.equal(h.registry.defaultTargetId(), 'mock')
    assert.equal(h.registry.diagnostics().some(item => item.kind === 'default-target-missing'), true)
  } finally { await h.cleanup() }
})

test('changing a target with no live connection just records the change', async () => {
  const h = await harness()
  try {
    h.config.targets[0].command = process.execPath + '-alt'
    const change = h.registry.refreshTargets()
    const closed = await h.registry.applyTargetChange(change)
    assert.deepEqual(closed, [])
    assert.equal(h.registry.list().length, 0)
  } finally { await h.cleanup() }
})
